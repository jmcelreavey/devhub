import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { groupTaskUsage, taskUsageLedger, usageLedgerBetween, withLedgerEstimates } from "./usage-ledger";
import { paseoPluginReadInput, type PaseoLedger } from "../../../../../packages/shared/paseo-plugins";
import { taskScopeForDirectory } from "../agent-runs/run-files";

it("combines a task's stages across workspaces without merging unrelated chats or counting a conversation twice", () => {
  const summary = { turns: 1, input: 100, cached: 200, cacheWrite: 0, output: 50, effectiveCostUsd: null, estimatedTurns: 0, unpricedTurns: 1, unmeasuredTurns: 0, incompleteTurns: 0, partialCostTurns: 0 };
  const agent = (agentId: string, title: string | null) => ({ agentId, title, provider: "codex", model: "gpt-6.1-sol", active: false, summary });
  const plan = agent("plan", "Plan · Task");
  const review = agent("review", null);
  const ledger: PaseoLedger = { totals: { ...summary, turns: 4 }, groups: [
    { workspaceId: "one", workspaceName: "Plan", agents: [plan, agent("chat", "Conversation title")] },
    { workspaceId: "two", workspaceName: "Review", agents: [review, plan, agent("other", "Conversation title")] },
  ] };
  const task = { id: "task", title: "Task title", profile: "personal" };
  const result = groupTaskUsage(ledger, new Map([["plan", task], ["review", task]]));
  expect(result.entries.map(entry => [entry.title, entry.agents.map(row => row.agentId)])).toEqual([
    ["Task title", ["plan", "review"]], ["Conversation title", ["chat"]], ["Conversation title", ["other"]],
  ]);
  expect(result.entries[0]).toMatchObject({ taskId: "task", taskProfile: "personal" });
  expect(ledger.groups[0].agents[0].summary.effectiveCostUsd).toBeNull();
  expect(result.totals).toEqual(ledger.totals);
});

it("prices the model on each turn, keeps unknown usage partial and preserves reported charges", async () => {
  const summary = { turns: 3, input: 300, cached: 600, output: 150, effectiveCostUsd: null, estimatedTurns: 0, unpricedTurns: 3, unmeasuredTurns: 0, incompleteTurns: 1, partialCostTurns: 0 };
  const agent = { agentId: "chat", title: "Chat", provider: "codex", model: "gpt-6.1-sol", active: false, summary };
  const ledger: PaseoLedger = { totals: summary, groups: [{ workspaceId: null, workspaceName: null, agents: [agent, { ...agent, agentId: "reported", summary: { ...summary, effectiveCostUsd: 2 } }] }] };
  const row = { provider: "codex", tokenScope: "turn", input: 100, cached: 200, cacheWrite: 0, output: 50, effectiveCostUsd: null, costSource: null, partialCost: false, incompleteUsage: false };
  const result = await withLedgerEstimates(ledger, async id => {
    expect(id).toBe("chat");
    return { records: [{ ...row, model: "gpt-6.1-sol" }, { ...row, model: "gpt-6-sol" }, { ...row, model: "unknown" }] };
  });
  expect(result.groups[0].agents[0].summary).toMatchObject({ effectiveCostUsd: 0.00146, estimatedTurns: 2, unpricedTurns: 1 });
  expect(result.groups[0].agents[1].summary.effectiveCostUsd).toBe(2);
  expect(ledger.groups[0].agents[0].summary.effectiveCostUsd).toBeNull();
});

it("subtracts the end boundary without assigning later activity or unknown measurements to an earlier day", async () => {
  const summary = { turns: 250, input: 1000, cached: null, output: 200, effectiveCostUsd: null, estimatedTurns: 0, unpricedTurns: 250, unmeasuredTurns: 0, incompleteTurns: 0, partialCostTurns: 0 };
  const agent = { agentId: "chat", title: "Chat", provider: "codex", model: "gpt-6.1-sol", active: true, summary };
  const ledger: PaseoLedger = { totals: summary, groups: [{ workspaceId: null, workspaceName: null, agents: [agent, { ...agent, agentId: "later" }] }] };
  const after: PaseoLedger = { totals: summary, groups: [{ workspaceId: null, workspaceName: null, agents: [{ ...agent, summary: { ...summary, turns: 2, input: 500, output: 200, unpricedTurns: 2 } }, { ...agent, agentId: "later" }] }] };
  const period = usageLedgerBetween(ledger, after, false);
  expect(period.groups[0].agents).toHaveLength(1);
  expect(period.groups[0].agents[0]).toMatchObject({ active: false, summary: { turns: 248, input: 500, cached: null, output: null } });
  expect(period.totals).toMatchObject({ turns: 248, input: 500, output: null });
  const since = "2026-11-13T00:00:00Z", until = "2026-11-14T00:00:00Z";
  const row = { provider: "codex", model: "gpt-6.1-sol", tokenScope: "turn", input: 100, cached: 200, cacheWrite: 0, output: 50, effectiveCostUsd: 1, costSource: "reported", partialCost: false, incompleteUsage: false };
  const priced = await withLedgerEstimates(period, async () => ({ records: [
    { ...row, endedAt: "2026-11-12T23:59:59Z" }, { ...row, endedAt: since },
    { ...row, endedAt: "2026-11-13T23:59:59Z" }, { ...row, endedAt: until },
  ] }), { since, until });
  // The plugin's latest 200 rows can price only part of an older conversation.
  expect(priced.totals).toMatchObject({ turns: 248, effectiveCostUsd: 2, unpricedTurns: 246 });
  expect(ledger.groups[0].agents[0].active).toBe(true);
  expect(ledger.groups[0].agents[0].summary.input).toBe(1000);
});

it("validates usage boundaries and keeps in-progress conversations only in a period containing now", () => {
  const summary = { turns: 0, input: null, cached: null, output: null, effectiveCostUsd: null, estimatedTurns: 0, unpricedTurns: 0, unmeasuredTurns: 0, incompleteTurns: 0, partialCostTurns: 0 };
  const ledger: PaseoLedger = { totals: summary, groups: [{ workspaceId: null, workspaceName: null, agents: [{ agentId: "active", title: "Chat", provider: "codex", model: null, active: true, summary }] }] };
  expect(usageLedgerBetween(ledger, undefined, false).groups).toEqual([]);
  expect(usageLedgerBetween(ledger, undefined, true).groups[0].agents[0].active).toBe(true);
  const since = "2026-11-14T00:00:00Z", until = "2026-11-15T00:00:00Z";
  expect(paseoPluginReadInput.safeParse({ view: "usage", since, until }).success).toBe(true);
  expect(paseoPluginReadInput.safeParse({ view: "usage", since: until, until: since }).success).toBe(false);
  expect(paseoPluginReadInput.safeParse({ view: "usage", until }).success).toBe(false);
  expect(paseoPluginReadInput.safeParse({ view: "usage", since: "not a date" }).success).toBe(false);
});

it("links QA without a task sidecar to its owning profile when another profile has the same task id", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "usage-task-links-"));
  const tasks = path.join(root, "tasks");
  const runs = path.join(root, "runs");
  const taskId = "11111111-1111-4111-8111-111111111111";
  const createdAt = new Date().toISOString();
  vi.stubEnv("TASKS_DIR", tasks);
  vi.stubEnv("NOTES_DIR", path.join(root, "notes"));
  vi.stubEnv("DEVHUB_AGENT_RUNS_DIR", runs);
  vi.stubEnv("DEVHUB_STORAGE_SQLITE", "0");
  try {
    for (const profile of ["work", "personal"]) {
      const items = path.join(tasks, profile, "items");
      fs.mkdirSync(items, { recursive: true });
      fs.writeFileSync(path.join(items, `${taskId}.json`), JSON.stringify({ id: taskId, text: `${profile} task`, createdAt, startDate: createdAt.slice(0, 10), rank: "1", done: false }));
    }
    const dir = path.join(runs, "run-abcdef12-12345678");
    fs.mkdirSync(dir, { recursive: true });
    const taskScope = taskScopeForDirectory("personal", path.join(tasks, "personal"), taskId, createdAt);
    expect(taskScope).toBeDefined();
    fs.writeFileSync(path.join(dir, "spec.json"), JSON.stringify({ activity: { taskId, taskScope, action: "qa" } }));
    fs.writeFileSync(path.join(dir, "status.json"), JSON.stringify({ conversationId: "qa" }));
    const summary = { turns: 1, input: null, cached: null, output: null, effectiveCostUsd: null, estimatedTurns: 0, unpricedTurns: 1, unmeasuredTurns: 1, incompleteTurns: 1, partialCostTurns: 0 };
    const result = taskUsageLedger({ totals: summary, groups: [{ workspaceId: null, workspaceName: "QA", agents: [{ agentId: "qa", title: "QA", provider: "codex", model: null, active: false, summary }] }] });
    expect(result.entries[0]).toMatchObject({ taskId, title: "personal task", taskProfile: "personal" });
  } finally {
    vi.unstubAllEnvs();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
