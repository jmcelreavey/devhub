import { TASK_STATUS_UPDATE_INSTRUCTION } from "../../../../../packages/shared/task-note/status-update.ts";
/**
 * Resume a DevHub task's agent work: prefer follow-up on the latest linked run
 * (POST /api/agent/runs/<id> semantics), else dispatch a new run quoting handoff.
 */
import { AgentDispatchError,dispatchAgentRun } from "../../lib/agent-runs/dispatch";
import { readRunEvents } from "../../lib/agent-runs/run-files";
import { readAgentRun,toAgentRunSummary,type AgentRun,type AgentRunSummary } from "../../lib/agent-runs/store";
import { defaultPaseoProvider, listPaseoProviders } from "../../lib/paseo/providers";
import { resolveLocalGithubRepos } from "../../lib/repos/resolution";
import { selectTaskImplementationRepo } from "../../../../../packages/shared/ui-lib/tasks/implement-repo";
import { collectLinkedPrs } from "../../../../../packages/shared/ui-lib/github/pr-review-state";
import { parseGithubPrUrl } from "../../../../../packages/shared/ui-lib/entity-links/parse-pr";
import { reconcileTaskAgentRunSidecar } from "./reconcile-task-agent-sidecar";
import { getTasks, ensureTasksMigrated } from "./storage";
import {
buildTaskAgentResumePrompt,
canResumeTaskAgentRun,
formatAgentActivityTrailForResume,
willResumeFollowUpSession,
} from "../../../../../packages/shared/ui-lib/tasks/task-agent-resume";
import {
getTaskAgentHandoff,
isActiveTaskAgentRunStatus,
type TaskAgentRunRecord,
} from "./task-agent-runs";
import { handleTaskPrAttention } from "./task-pr-watch";
import type { Task } from "../../../../../packages/shared/tasks/types";

import { buildFeedbackPrompt } from "./feedback-prompt";

export class TaskAgentResumeError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "TaskAgentResumeError";
  }
}

export interface ResumeTaskAgentInput {
  worktree?: import("../../lib/agent-runs/run-files").AgentRunWorktree;
  feedbackBrief?: string;
  /** Explicit recovery keeps the failed run’s role and original instructions. */
  retryRunId?: string;
  guidance?: string;
  resolvePrUrl?: string;
  resolveMergeConflicts?: boolean;
  fixPipeline?: boolean;
  taskId: string;
  date: string;
  origin: string;
  /** UI or agent_dispatch provider id. */
  provider?: string;
  model?: string;
  effort?: string;
  /** Wins over plan/prior-run cwd when set. */
  cwd?: string;
  repoName?: string;
}

export interface ResumeTaskAgentResult {
  mode: "followup" | "new";
  run: AgentRunSummary;
  priorRunId: string | null;
  handoffChars: number;
}

async function pickInstalledProvider(preferred?: string): Promise<string> {
  const providers = await listPaseoProviders();
  const id = preferred && preferred !== "default" ? (preferred === "chatgpt" ? "codex" : preferred) : defaultPaseoProvider(providers);
  if (!id || !providers.some((p) => p.id === id && p.ready)) throw new TaskAgentResumeError("The selected agent isn't ready in Paseo. Check Agents → Connection.", 400);
  return id;
}

/** Where a fresh run works: explicit cwd, else the prior run's, else the task's linked repo. */
async function resolveImplementCwd(
  explicit: string | undefined,
  priorAgentCwd: string | undefined,
  task: Task,
): Promise<{ cwd: string; repoName?: string }> {
  const direct = explicit?.trim() || task.teamPickup?.cwd || priorAgentCwd?.trim();
  if (direct) return { cwd: direct };
  const repoId = (task.links ?? []).find((l) => l.kind === "repo")?.id;
  if (!repoId) {
    throw new TaskAgentResumeError(
      "Cannot start a new agent run: no cwd from the prior run and no linked repo on the task.",
      400,
    );
  }
  const localRepos = await resolveLocalGithubRepos().catch(() => []);
  const localRepo = selectTaskImplementationRepo(repoId.toLowerCase(), localRepos);
  if (!localRepo?.repo.path) {
    throw new TaskAgentResumeError(`Linked repo ${repoId} is not available as a local checkout.`, 400);
  }
  return { cwd: localRepo.repo.path, repoName: repoId };
}

async function linkRun(taskId: string, run: AgentRun, prior: TaskAgentRunRecord | null): Promise<void> {
  // The agent was sent back for the PR finding — don't raise it again.
  if (prior?.attention) await handleTaskPrAttention(taskId, prior.runId);
  // Dispatch links the task before submission so completion cannot race the sidecar.
  void run;
}

/**
 * Headless resume for MCP / API callers (no human at a terminal prompt). The UI
 * resumes interactively, but both use the same rules: a run that is still
 * active is refused, and the prior CLI session is continued exactly when
 * `willResumeFollowUpSession` says so — otherwise a new run quotes the handoff.
 */
export async function resumeTaskAgent(input: ResumeTaskAgentInput): Promise<ResumeTaskAgentResult> {
  if (input.fixPipeline && !input.resolvePrUrl) throw new TaskAgentResumeError("Fix pipeline needs a linked GitHub PR URL.", 400);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date)) {
    throw new TaskAgentResumeError("date must be YYYY-MM-DD", 400);
  }
  await ensureTasksMigrated();
  const task = getTasks(input.date).find((t) => t.id === input.taskId);
  if (!task) throw new TaskAgentResumeError(`Task ${input.taskId} not found on ${input.date}`, 404);

  await reconcileTaskAgentRunSidecar(input.taskId);
  const view = getTaskAgentHandoff(input.taskId);
  const latest = view.latestRun;
  if (latest && isActiveTaskAgentRunStatus(latest.status)) {
    throw new TaskAgentResumeError(
      `Run ${latest.runId} is still ${latest.status} — wait for it or cancel it first.`,
      409,
    );
  }
  const requestedPr = input.resolvePrUrl ? parseGithubPrUrl(input.resolvePrUrl) : null;
  if (input.resolvePrUrl && !requestedPr) throw new TaskAgentResumeError("Resolve needs a GitHub PR URL.", 400);
  const linkedPr = requestedPr && collectLinkedPrs({ links: task.links, prUrl: latest?.prUrl }).find((pr) => pr.repo.toLowerCase() === requestedPr.repo.toLowerCase() && pr.number === requestedPr.number);
  if (requestedPr && !linkedPr) throw new TaskAgentResumeError("This PR is not linked to the task. Refresh before resolving feedback.", 400);
  const runPr = latest?.prUrl ? parseGithubPrUrl(latest.prUrl) : null;
  if (requestedPr && runPr && (runPr.repo.toLowerCase() !== requestedPr.repo.toLowerCase() || runPr.number !== requestedPr.number)) {
    throw new TaskAgentResumeError("The latest agent run belongs to a different PR. Check the task before resolving feedback.", 409);
  }
  const prior = latest ? readAgentRun(latest.runId) : null;
  if (input.retryRunId && (latest?.runId !== input.retryRunId || !prior)) throw new TaskAgentResumeError("The failed run changed or its instructions are unavailable. Refresh before retrying.", 409);
  const resolvingMergeConflicts = Boolean(input.resolveMergeConflicts || (input.retryRunId && prior?.spec.activity?.action === "resolve-pr-conflicts"));
  const fixingPipeline = Boolean(input.fixPipeline || (input.retryRunId && prior?.spec.activity?.action === "fix-pr-pipeline"));
  const resolvingPr = Boolean(linkedPr || resolvingMergeConflicts || fixingPipeline || (input.retryRunId && prior?.spec.activity?.action === "resolve-pr-feedback"));
  const priorSessionId = prior?.status.sessionId ?? latest?.sessionId ?? null;
  const provider = await pickInstalledProvider(input.provider ?? latest?.provider ?? prior?.spec.provider);
  const result = (mode: ResumeTaskAgentResult["mode"], run: AgentRun): ResumeTaskAgentResult => ({
    mode,
    run: toAgentRunSummary(run),
    priorRunId: latest?.runId ?? null,
    handoffChars: view.handoff.length,
  });

  // Resolve gets a new chat because the prior QA or failed Resolve thread may still have a native writer.
  const followUp =
    !resolvingPr &&
    (!input.cwd || input.cwd === prior?.spec.cwd) &&
    prior !== null &&
    canResumeTaskAgentRun(latest?.status, priorSessionId) &&
    willResumeFollowUpSession({
      priorDispatchProvider: prior.spec.provider,
      selectedUiProvider: provider,
      priorSessionId,
      priorSupportsResume: prior.spec.runtime === "paseo",
    });

  const cwd = input.cwd ? { cwd: input.cwd } : followUp ? { cwd: prior.spec.cwd } : await resolveImplementCwd(input.cwd, prior?.spec.cwd, task);
  const activityTrail = prior
    ? formatAgentActivityTrailForResume(readRunEvents(prior.dir, 0, 500).events)
    : "";
  const resumePrompt = buildTaskAgentResumePrompt({
    origin: input.origin,
    taskId: input.taskId,
    date: input.date,
    handoff: view.handoff,
    priorRunId: latest?.runId,
    cwd: cwd.cwd,
    repoName: input.repoName ?? cwd.repoName,
    jiraKey: task.jiraKey,
    activityTrail: activityTrail || undefined,
    ...(linkedPr ? { resolvePrUrl: linkedPr.href } : {}),
    resolveMergeConflicts: resolvingMergeConflicts,
    fixPipeline: fixingPipeline,
    ...(latest?.attention ? { attention: { ...latest.attention, prUrl: latest.prUrl } } : {}),
  });
  const prompt = input.feedbackBrief ? buildFeedbackPrompt({ taskId: input.taskId, brief: input.feedbackBrief, branch: input.worktree?.branch, statusInstruction: TASK_STATUS_UPDATE_INSTRUCTION }) : `${input.retryRunId && prior ? `${TASK_STATUS_UPDATE_INSTRUCTION}\n\n${prior.spec.prompt}` : resumePrompt}${input.guidance ? `\n\nUser guidance for this retry:\n${input.guidance}` : ""}`;
  const worktree = input.worktree ?? (resolvingPr ? prior?.spec.worktree : undefined);
  const common = {
    provider,
    prompt,
    cwd: cwd.cwd,
    title: `${resolvingMergeConflicts ? "Resolve conflicts" : fixingPipeline ? "Fix pipeline" : resolvingPr ? "Resolve PR" : "Resume"} ${input.taskId.slice(0, 8)}`,
    depth: 0,
    worktree: false,
    ...(worktree ? { inherit: { worktree, baseSha: prior?.spec.baseSha } } : {}),
    parentRunId: latest?.runId,
    activity: { source: "interactive" as const, action: resolvingMergeConflicts ? "resolve-pr-conflicts" : fixingPipeline ? "fix-pr-pipeline" : resolvingPr ? "resolve-pr-feedback" : input.retryRunId ? latest?.role ?? "implement" : "resume", taskId: input.taskId, taskDate: input.date },
  };

  if (followUp) {
    try {
      const next = await dispatchAgentRun({
        ...common,
        model: input.model ?? prior.spec.model,
        effort: input.effort ?? prior.spec.reasoningEffort,
        resumeSessionId: priorSessionId ?? undefined,
        inherit: { baseSha: prior.spec.baseSha, worktree: prior.spec.worktree },
      });
      await linkRun(input.taskId, next, latest);
      return result(next.status?.conversationId === priorSessionId ? "followup" : "new", next);
    } catch (err) {
      if (err instanceof AgentDispatchError) throw new TaskAgentResumeError(err.message, err.status);
      throw err;
    }
  }

  try {
    const next = await dispatchAgentRun({ ...common, model: input.model ?? (input.retryRunId ? prior?.spec.model : undefined), ...(input.effort ? { effort: input.effort } : {}) });
    await linkRun(input.taskId, next, latest);
    return result("new", next);
  } catch (err) {
    if (err instanceof AgentDispatchError) throw new TaskAgentResumeError(err.message, err.status);
    throw err;
  }
}
