import type { PaseoLedger, PaseoUsageEntry, PaseoUsageLedger } from "../../../../../packages/shared/paseo-plugins";
import { currentTaskNode, loadTaskIndex } from "../../domains/tasks/task-index";
import { listTaskAgentRuns, listTaskAgentRunTaskIds } from "../../domains/tasks/task-agent-runs";
import { agentRunDir, findAgentRunsByConversation } from "../agent-runs/store";
import { readRunSpec, readRunStatus, taskScopeForDirectory } from "../agent-runs/run-files";
import { CODEX_MODEL_PRICES, responseCostUsd } from "../agent-usage/codex";
import path from "node:path";
import { getTasksDir } from "../notes/dir";
import { listTaskProfiles } from "../../../../../packages/shared/vault/task-profiles";
import { z } from "zod";
import type { AgentTaskScope } from "../../../../../packages/shared/agent-runs/contracts";

interface LedgerTask { id: string; title: string; profile?: string }
interface UsageRange { since?: string; until?: string }
type UsageSummary = PaseoLedger["totals"];

const counters = ["turns", "estimatedTurns", "unpricedTurns", "unmeasuredTurns", "incompleteTurns", "partialCostTurns"] as const;
const measurements = ["input", "cached", "cacheWrite", "output", "effectiveCostUsd"] as const;
const emptySummary = (): UsageSummary => ({ turns: 0, input: null, cached: null, cacheWrite: null, output: null, effectiveCostUsd: null, estimatedTurns: 0, unpricedTurns: 0, unmeasuredTurns: 0, incompleteTurns: 0, partialCostTurns: 0 });

function ledgerTotals(groups: PaseoLedger["groups"]): UsageSummary {
  const total = emptySummary();
  for (const { summary } of groups.flatMap(group => group.agents)) {
    for (const key of counters) total[key] += summary[key];
    for (const key of measurements) {
      if (summary[key] != null) total[key] = (total[key] ?? 0) + summary[key];
    }
  }
  return total;
}

/** The plugin supports `since` only; subtract the end boundary before estimating costs. */
export function usageLedgerBetween(ledger: PaseoLedger, after: PaseoLedger | undefined, includeActive: boolean): PaseoLedger {
  const later = new Map(after?.groups.flatMap(group => group.agents.map(agent => [agent.agentId, agent] as const)));
  const groups = ledger.groups.map(group => ({ ...group, agents: group.agents.flatMap(agent => {
    const end = later.get(agent.agentId)?.summary;
    const summary = { ...agent.summary };
    if (end) {
      for (const key of counters) summary[key] = Math.max(0, summary[key] - end[key]);
      for (const key of measurements) {
        const value = agent.summary[key];
        const difference = value == null ? null : Math.max(0, Number((value - (end[key] ?? 0)).toFixed(6)));
        // A cumulative value on later turns doesn't prove this period recorded zero.
        summary[key] = summary.turns === summary.unmeasuredTurns || difference === 0 && end[key] != null ? null : difference;
      }
    }
    const active = includeActive && agent.active;
    return summary.turns || active ? [{ ...agent, active, summary }] : [];
  }) })).filter(group => group.agents.length > 0);
  return { groups, totals: ledgerTotals(groups) };
}

const turnRowsSchema = z.object({ records: z.array(z.object({
  provider: z.string().nullable(), model: z.string().nullable(), tokenScope: z.string(),
  endedAt: z.iso.datetime().optional(),
  input: z.number().nonnegative().nullable(), cached: z.number().nonnegative().nullable(),
  cacheWrite: z.number().nonnegative().nullish(), output: z.number().nonnegative().nullable(),
  effectiveCostUsd: z.number().nonnegative().nullable(), costSource: z.string().nullable(),
  partialCost: z.boolean(), incompleteUsage: z.boolean(),
})) });

/** Price individual turns: a conversation can switch models between turns. */
export async function withLedgerEstimates(ledger: PaseoLedger, readTurns: (agentId: string) => Promise<unknown>, range: UsageRange = {}): Promise<PaseoLedger> {
  const groups = await Promise.all(ledger.groups.map(async group => ({ ...group,
    agents: await Promise.all(group.agents.map(async agent => {
      const summary = agent.summary;
      if (agent.provider !== "codex" || summary.effectiveCostUsd !== null || !summary.turns || summary.unmeasuredTurns === summary.turns) return agent;
      const { records } = turnRowsSchema.parse(await readTurns(agent.agentId));
      let total: number | null = null, priced = 0, estimated = 0, partial = 0;
      for (const row of records) {
        const endedAt = row.endedAt ? Date.parse(row.endedAt) : NaN;
        if (range.since && !(endedAt >= Date.parse(range.since)) || range.until && !(endedAt < Date.parse(range.until))) continue;
        if (row.tokenScope !== "turn") continue;
        if (row.effectiveCostUsd !== null) {
          total = (total ?? 0) + row.effectiveCostUsd;
          priced++;
          if (row.costSource !== "reported") estimated++;
          if (row.partialCost) partial++;
          continue;
        }
        const price = row.provider === "codex" && row.model ? CODEX_MODEL_PRICES[row.model] : undefined;
        if (!price || row.input === null || row.cached === null || row.output === null) continue;
        const writes = row.cacheWrite ?? 0;
        total = (total ?? 0) + responseCostUsd(price, { input_tokens: row.input + row.cached + writes, cached_input_tokens: row.cached, cache_write_input_tokens: writes, output_tokens: row.output });
        priced++; estimated++;
        if (row.incompleteUsage || row.cacheWrite == null) partial++;
      }
      return { ...agent, summary: { ...summary, effectiveCostUsd: total, estimatedTurns: estimated, partialCostTurns: partial, unpricedTurns: Math.max(0, summary.turns - priced) } };
    })),
  })));
  return { ...ledger, groups, totals: ledgerTotals(groups) };
}

/** Use durable task/run identities: chat titles and workspace names can change. */
export function taskUsageLedger(ledger: PaseoLedger): PaseoUsageLedger {
  const root = getTasksDir();
  // The ledger spans the account, including tasks outside the selected profile.
  const indexes = [undefined, ...listTaskProfiles(root)].map(profile => {
    const directory = profile ? path.join(root, profile) : root;
    return { profile, directory, index: loadTaskIndex(directory) };
  });
  function resolveTask(taskId: string, owner?: AgentTaskScope): LedgerTask | undefined {
    const candidates = indexes.flatMap(scope => {
      const node = currentTaskNode(scope.index, taskId);
      return node ? [{ ...scope, node }] : [];
    });
    const matching = candidates.filter(candidate => {
      if (!owner) return true;
      if (candidate.profile !== owner.profile) return false;
      const scope = taskScopeForDirectory(owner.profile, candidate.directory, candidate.node.task.id, candidate.node.task.createdAt);
      return scope?.directoryIdentity === owner.directoryIdentity && scope.taskCreatedAt === owner.taskCreatedAt;
    });
    if (matching.length !== 1) return undefined;
    const { node, profile } = matching[0];
    return { id: node.task.id, title: node.task.text, profile };
  }
  const tasks = new Map<string, LedgerTask>();
  for (const taskId of listTaskAgentRunTaskIds()) {
    for (const run of listTaskAgentRuns(taskId)) {
      const dir = agentRunDir(run.runId);
      const status = dir ? readRunStatus(dir) : null;
      const owner = dir ? readRunSpec(dir)?.activity?.taskScope : undefined;
      const task = resolveTask(taskId, owner);
      if (!task) continue;
      for (const id of [status?.conversationId, run.sessionId]) {
        if (id) tasks.set(id, task);
      }
    }
  }
  // QA, PR creation and follow-ups can have a task link without a task-run sidecar.
  const unlinked = new Set(ledger.groups.flatMap(group => group.agents.map(agent => agent.agentId)).filter(id => !tasks.has(id)));
  for (const [id, run] of findAgentRunsByConversation(unlinked)) {
    const taskId = run.spec.activity?.taskId;
    const task = taskId ? resolveTask(taskId, run.spec.activity?.taskScope) : undefined;
    if (task) tasks.set(id, task);
  }
  return groupTaskUsage(ledger, tasks);
}

export function groupTaskUsage(ledger: PaseoLedger, tasks: ReadonlyMap<string, LedgerTask>): PaseoUsageLedger {
  const entries = new Map<string, PaseoUsageEntry>();
  const seen = new Set<string>();
  for (const group of ledger.groups) {
    for (const agent of group.agents) {
      if (seen.has(agent.agentId) || (!agent.summary.turns && !agent.active)) continue;
      seen.add(agent.agentId);
      const task = tasks.get(agent.agentId);
      const id = task ? `task:${task.profile ?? "legacy"}:${task.id}` : `conversation:${agent.agentId}`;
      const entry = entries.get(id) ?? {
        id, taskId: task?.id ?? null, taskProfile: task?.profile,
        title: task?.title ?? (group.agents.length === 1 ? group.workspaceName : null) ?? agent.title ?? `Closed conversation · ${agent.agentId.slice(0, 8)}`,
        agents: [],
      };
      entry.agents.push(agent);
      entries.set(id, entry);
    }
  }
  return { ...ledger, entries: [...entries.values()] };
}
