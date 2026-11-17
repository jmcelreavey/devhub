import { activeTaskProfile } from "../../domains/tasks/profile-request";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { isTaskOwnershipBlocked } from "../../../../../packages/shared/tasks/types.ts";
import { readModelTiers, type ModelTierSettings } from "./model-tiers";
import { AgentDispatchError, dispatchAgentRun, validateAgentCwd } from "../agent-runs/dispatch";
import { isActiveAgentRunState } from "../agent-runs/run-files";
import { cancelAgentRun, listCapacityRuns, readAgentRun } from "../agent-runs/store";
import { enterTaskBranch, inspectTaskCheckout, leaveTaskBranch, taskBranchName, taskCheckoutBorrowBlock } from "../agent-runs/task-branch";
import { execExternal } from "../exec-external";
import { worktreeFingerprint } from "../workflows/fingerprint";
import { gitFetchOriginBranch, resolveDefaultRemoteBranch, runGitRepoAsync } from "../git/repo-local";
import { withRepoGitMutation } from "../git/mutation-queue";
import { removeWorktreeAt } from "../repos/worktree-cleanup";
import { parseWorktreeList } from "../../../../../packages/shared/ui-lib/repos/worktree-parsers";
import { cancelManagedRun } from "../paseo/lifecycle";
import { getNotesDir } from "../notes/dir";
import { jevFailingGoals, qaBugCount, qaFailureCategory, qaMadeModelDecision } from "../../../../../packages/shared/ui-lib/qa/jev-summary";
import { artifactPath, listRuns, listScenarios } from "../qa/store";
import { activeQaJobCount, buildTaskQaScenario, cancelQaRun, attachVerification, prepareTaskQaRun, qaErrorDetails, qaRunsWithRecovery, taskQaRequestId, type TaskQaInput, type TaskQaPreparation } from "../qa/service";
import { activeHeavyJobCount } from "./heavy-jobs";
import { resolveLocalGithubRepos, type ResolvedLocalRepo } from "../repos/resolution";
import { buildAutoPlanPrompt } from "../../domains/tasks/auto-prompts";
import { readTaskNoteMarkdown, resolveTaskNotePath } from "../../domains/tasks/implement-ready-gather";
import { selectTaskImplementationRepo } from "../../../../../packages/shared/ui-lib/tasks/implement-repo";
import { ensureTasksMigrated, getTasks, setTaskCompletion, updateTask } from "../../domains/tasks/storage";
import { updateTaskNoteSections } from "../../domains/tasks/task-note-sections";
import { getStorage } from "../storage-server";
import { readTaskNoteWithMigration } from "../../../../../packages/shared/task-note/sections.ts";
import { resolveReopenTask } from "../../domains/tasks/reopen-task";
import { stopTaskAgentRun } from "./stop-task-work";
import { getTaskAgentRuns, isActiveTaskAgentRunStatus } from "../../domains/tasks/task-agent-runs";
import type { Task } from "../../../../../packages/shared/tasks/types";
import { canRestartFinishedAuto, type OrchestrationSummary } from "../../../../../packages/shared/ui-lib/storyboard/orchestration";
import { batchChildSummary } from "../orchestration-batches/summary";
import { currentOrchestrationAuthorisation, deleteOrchestration, listOrchestrations, mutateOrchestration, newOrchestration, readOrchestration, withOrchestrationMutationLock, withOrchestrationWorkLock } from "./orchestration-store";
import type { OrchestrateAskBackInput, OrchestrateRerunInput, OrchestrateResetInput, OrchestratePlanDecisionInput, OrchestrateAnswerRepoInput, OrchestrateModeInput, OrchestrateRetryInput, OrchestrateStartInput, OrchestrateUiInput } from "./schema";
import { columnForPhase, safeNoteStatus, decideAutoPlan, advanceAuto, newAutoState, retryAuto, retryTierAttempt, askBackAuto, rerunVerification, setUiOverride, HEAVY_JOB_LIMIT, type AutoDeps } from "./auto-mode";
import { detectUiChange, planPaths } from "./ui-detect";
import { LARGE_DIFF, parseNumstat, pickAutoTier, type DiffStats } from "../../../../../packages/shared/ui-lib/storyboard/auto-tiers";
import { StoryboardError } from "./errors";
import { updateWorkflow } from "../workflows/store";
import { ensurePreview, leaseManagedPreviewForTask, listPreviews, stopPreview } from "./preview";
import type { AutoState, OrchestrationCheckoutChoice, OrchestrationQuestion, OrchestrationRecord } from "../../../../../packages/shared/ui-lib/storyboard/types";
import { applyLaunchCheckout, autoLaunchPrompt, autoTierDispatch, type AutoLaunchOptions } from "../../../../../packages/shared/ui-lib/storyboard/launch-options";

/**
 * Orchestrator: Start on auto writes the orchestration record and dispatches
 * the first plan run through the normal agent dispatch, linked to the task.
 * From there auto mode (auto-mode.ts) advances the task on its own: plan,
 * before video, implement, optional PR, review + Jev QA, fix loop, ready.
 *
 * The user's click is the opt-in; nothing here runs without it. When DevHub
 * can't tell which checkout to use, it asks one question instead of guessing.
 */

export interface OrchestratorDeps {
  dispatch: typeof dispatchAgentRun;
  resolveRepos: () => Promise<ResolvedLocalRepo[]>;
  findTask: (taskId: string, taskDate: string) => Promise<Task | null>;
  /** Resolve active-profile tasks even when they have never been on Auto. */
  resolveTask?: (taskId: string) => Promise<Task>;
  /** Is the checkout dirty, and how many other active runs already work in it? */
  inspectCheckout?: (cwd: string, ownRunIds: readonly string[]) => Promise<CheckoutSignals>;
  /** Cancel one run cleanly (managed runs through their runtime). */
  cancelRun?: (runId: string) => Promise<string>;
  /** Add a repo link to the task, replacing only the link `previousRepoName` named. */
  linkRepo?: (taskId: string, taskDate: string, repoName: string, previousRepoName?: string) => Promise<void>;
  /** Throws when a picked folder can't host a run (same rules as dispatch). */
  validateCwd?: (cwd: string) => unknown;
  /** The task note's own body (its plan, before an agent has written one), for the risk heuristic's size check. */
  readPlanNote?: (task: Task, taskDate: string) => string | null;
  /** Prepare the same Jev run used by /qa after implementation finishes. */
  prepareTaskQa?: (input: TaskQaInput, notesDir: string) => TaskQaPreparation;
  /** Active agents plus Jev runs; auto mode never starts a third heavy job. */
  activeHeavyJobs?: () => number;
  /** Jev uses one workspace lease, so a second QA run waits even below the global heavy-job cap. */
  activeQaJobs?: () => number;
  /** Auto mode's own seams (tests). Anything missing uses the real implementation. */
  auto?: Partial<AutoDeps>;
}

export interface CheckoutSignals {
  dirty: boolean;
  activeRuns: number;
  /** Why the shared checkout can't be borrowed (foreign edits, not on main), or null if it can. */
  borrowBlocked?: string | null;
}

async function defaultInspectCheckout(cwd: string, ownRunIds: readonly string[], taskBranch?: string): Promise<CheckoutSignals> {
  let dirty = false;
  let borrowBlocked: string | null = null;
  try {
    const inspected = await inspectTaskCheckout(cwd);
    dirty = inspected.foreign.length > 0;
    borrowBlocked = taskCheckoutBorrowBlock(inspected, taskBranch);
  } catch (error) {
    // Not a git checkout (or git stalled): a worktree can't be made either, so the checkout it is.
    console.warn("[storyboard-orchestrate] git status failed; treating the checkout as clean", error instanceof Error ? error.message : error);
  }
  const wanted = path.resolve(cwd);
  // This task's own runs don't count: after Manual, the cancelled run can still be winding down.
  const activeRuns = listCapacityRuns().filter((run) => !ownRunIds.includes(run.spec.id) && run.spec.cwd && path.resolve(run.spec.cwd) === wanted).length;
  return { dirty, activeRuns, borrowBlocked };
}

/** Never lets a note-read failure block dispatch: worst case, size falls back to the title. */
function defaultReadPlanNote(task: Task, taskDate: string): string | null {
  try {
    return readTaskNoteMarkdown(resolveTaskNotePath(task, taskDate));
  } catch (error) {
    console.warn("[storyboard-orchestrate] couldn't read the task note; sizing on the title instead", error instanceof Error ? error.message : error);
    return null;
  }
}

async function defaultCancelRun(runId: string): Promise<string> {
  const run = readAgentRun(runId);
  if (!run || !isActiveAgentRunState(run.status.state)) return "already-finished";
  if (run.spec.runtime === "generation") return "not-cancellable";
  const result = run.spec.runtime === "aionui" || run.spec.runtime === "paseo" ? await cancelManagedRun(run) : cancelAgentRun(run);
  return result.outcome;
}

/** Keep every link except the one the repo question was about (or a duplicate of the new one). */
export function replaceRepoLink(links: Task["links"], repoName: string, previousRepoName?: string): NonNullable<Task["links"]> {
  const kept = (links ?? []).filter((link) => !(link.kind === "repo" && (link.id === previousRepoName || link.id === repoName)));
  return [...kept, { kind: "repo", id: repoName, label: repoName.split("/").at(-1) ?? repoName }];
}

async function defaultLinkRepo(taskId: string, taskDate: string, repoName: string, previousRepoName?: string): Promise<void> {
  await ensureTasksMigrated();
  const task = getTasks(taskDate).find((item) => item.id === taskId);
  if (!task) throw new StoryboardError("That task could not be found on that day.", 404);
  await updateTask(taskId, { links: replaceRepoLink(task.links, repoName, previousRepoName) }, taskDate);
}

// "auth\\w*" used to catch "author"/"authored"; the suffix list below only matches the security sense.
const RISKY_WORDS = /\b(refactor\w*|migrat\w*|rewrite|overhaul|schema|auth(?:entication|orisation|orization)?|security|drop|upgrade|rename|monorepo|breaking)\b/i;
// "delete" alone flagged "Delete the old button"; only count it near something destructive.
const DELETE_WITH_CONTEXT = /\bdelete\b(?:(?!\.).){0,40}?\b(?:data|database|db|table|branch|files?|records?)\b|\b(?:data|database|db|table|branch|files?|records?)\b(?:(?!\.).){0,40}?\bdelete\b/i;
/** Only a task with no note yet is sized on its own text: a long title is a long description. */
const LARGE_TEXT = 280;
/** Real scope: this many files named in the plan, or planned steps, isolates the work. */
export const LARGE_PLAN = { files: 8, steps: 12 };

/** Fenced code blocks and stack-trace-shaped lines say nothing about scope. */
function planBodySignal(noteBody: string | null | undefined): string {
  if (!noteBody) return "";
  return noteBody
    .replace(/```[\s\S]*?```/g, "")
    .replace(/^\s*at\s+\S+.*$/gm, "")
    .replace(/^.*Traceback \(most recent call last\):?.*$/gim, "");
}

const STEP_SECTION = /^#{1,6}\s+(?:plan|steps|waypoints)\b/i;
const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?\S/;

/** Files the plan names and the list items under its Plan / Steps / Waypoints headings. */
export function planScope(noteBody: string | null | undefined): { files: number; steps: number } {
  const body = planBodySignal(noteBody);
  let sectionDepth: number | null = null;
  let steps = 0;
  for (const line of body.split("\n")) {
    const heading = line.match(/^(#{1,6})\s/);
    if (heading) {
      if (sectionDepth === null || heading[1].length <= sectionDepth) sectionDepth = STEP_SECTION.test(line) ? heading[1].length : null;
    } else if (sectionDepth !== null && LIST_ITEM.test(line)) steps += 1;
  }
  return { files: planPaths(body).length, steps };
}

/**
 * A reason the task looks large or risky enough to isolate, or null. Heuristic
 * and explainable on purpose. "Large" comes from scope, never from how long
 * the note is: the diff once Build has one, else the files and steps the plan
 * names. Only a task with no note falls back to the length of its title.
 */
export function taskRiskReason(task: Pick<Task, "text">, noteBody?: string | null, diff?: DiffStats | null): string | null {
  const word = task.text.match(RISKY_WORDS)?.[0] ?? (DELETE_WITH_CONTEXT.test(task.text) ? "delete" : null);
  if (word) return `task looks risky ("${word.toLowerCase()}")`;
  if (diff && diff.files > 0) {
    return diff.files >= LARGE_DIFF.files || diff.lines >= LARGE_DIFF.lines ? `task looks large (${diff.files} files, ${diff.lines} lines changed)` : null;
  }
  if (noteBody?.trim()) {
    const scope = planScope(noteBody);
    if (scope.files >= LARGE_PLAN.files) return `task looks large (${scope.files} files in the plan)`;
    if (scope.steps >= LARGE_PLAN.steps) return `task looks large (${scope.steps} planned steps)`;
    return null;
  }
  return task.text.length > LARGE_TEXT ? "task looks large (long description)" : null;
}

/**
 * Shared checkout by default: the repo's own checkout with one writer at a time (auto mode queues while another
 * run works here, since its files are unknown). Work that ends in a PR takes the checkout on its own branch from
 * latest main and hands it back on main (agent-runs/task-branch.ts). If that checkout is already dirty or not on
 * main, an isolated worktree is used instead of waiting. Uncommitted changes are someone's work in progress and
 * are never cleaned, stashed or reset.
 */
export function chooseCheckoutMode(signals: CheckoutSignals, risk: string | null): { mode: "checkout" | "worktree"; reason: string } {
  if (signals.borrowBlocked) {
    const notes = [`isolated worktree because the main checkout isn't available (${signals.borrowBlocked})`];
    if (risk) notes.push(risk);
    return { mode: "worktree", reason: notes.join("; ") };
  }
  const notes: string[] = [];
  if (signals.dirty) notes.push("uncommitted changes are left as they are");
  if (signals.activeRuns > 0) notes.push(`Build waits for ${signals.activeRuns} other run${signals.activeRuns === 1 ? "" : "s"} here`);
  if (risk) notes.push(risk);
  return { mode: "checkout", reason: ["shared checkout", ...notes].join("; ") };
}

/** Other agent runs writing in this exact checkout. Worktree runs have their own cwd and don't count. */

export function checkoutWriters(cwd: string, ownRunIds: readonly string[]): number {
  const wanted = path.resolve(cwd);
  return listCapacityRuns().filter((run) => !ownRunIds.includes(run.spec.id) && !run.spec.worktree && run.spec.cwd && path.resolve(run.spec.cwd) === wanted).length;
}

/**
 * Bring the shared checkout to latest main without touching anyone's work: fast-forward only, and only when it
 * is already on the default branch. Never stashes, resets, rebases or switches; a refusal leaves it as it is.
 */
export async function refreshSharedCheckout(cwd: string): Promise<string> {
  const remoteRef = await resolveDefaultRemoteBranch(cwd);
  if (!remoteRef) return "no remote default branch, used as it is";
  const branch = remoteRef.replace(/^origin\//, "");
  const head = (await runGitRepoAsync(cwd, ["symbolic-ref", "--quiet", "--short", "HEAD"])).stdout.trim();
  if (head !== branch) return `on ${head || "a detached HEAD"}, not ${branch}; left there`;
  try { await gitFetchOriginBranch(cwd, branch); } catch { return `couldn't fetch ${branch}; used as it is`; }
  const merged = await runGitRepoAsync(cwd, ["merge", "--ff-only", "--no-overwrite-ignore", remoteRef]);
  return merged.status === 0 ? `on latest ${branch}` : `${branch} couldn't fast-forward (local commits or edits in the way); used as it is`;
}

const defaultDeps: OrchestratorDeps = {
  resolveTask: resolveReopenTask,
  dispatch: dispatchAgentRun,
  resolveRepos: resolveLocalGithubRepos,
  findTask: async (taskId, taskDate) => {
    await ensureTasksMigrated();
    return getTasks(taskDate).find((task) => task.id === taskId) ?? null;
  },
};

export const REPO_QUESTION_ID = "repo";

export interface StartResult {
  orchestration: OrchestrationRecord;
  /** False when the task was already on auto; nothing new was started. */
  created: boolean;
  replayed: boolean;
  /** Run started by this call, if any. */
  runId: string | null;
  dispatchError: string | null;
}

async function resolveCheckout(input: OrchestrateStartInput, task: Task, deps: OrchestratorDeps): Promise<{ repoName?: string; cwd?: string }> {
  const repoName = input.repoName ?? task.links?.find((link) => link.kind === "repo")?.id;
  if (input.cwd) return { repoName, cwd: input.cwd };
  if (task.teamPickup) return { repoName, cwd: task.teamPickup.cwd };
  if (!repoName) return {};
  const local = selectTaskImplementationRepo(repoName, await deps.resolveRepos());
  return { repoName, ...(local ? { cwd: local.repo.path } : {}) };
}

function repoQuestion(repoName: string | undefined, now: string): OrchestrationQuestion {
  return {
    id: REPO_QUESTION_ID,
    stepId: "plan",
    kind: "repo",
    prompt: repoName ? `Which checkout is ${repoName}? It isn't cloned where DevHub can find it.` : "Which repo should this task run in?",
    state: "open",
    askedAt: now,
  };
}

/** A start that never got a run (no repo, or dispatch failed) can be retried by starting again. */
function canRetryStart(record: OrchestrationRecord): boolean {
  return record.runIds.length === 0 && (record.status === "paused" || record.status === "needs-you");
}

/**
 * Starts in flight in this process, by dispatcher, task and request: a concurrent
 * replay joins the first instead of dispatching again. Another process's replay
 * still goes through the record's lock and the dispatch request ID.
 */
const startsInFlight = new WeakMap<OrchestratorDeps, Map<string, Promise<StartResult>>>();

export async function startOrchestration(
  input: OrchestrateStartInput,
  context: { origin: string },
  deps: OrchestratorDeps = defaultDeps,
  notesDir = getNotesDir(),
  authorised?: () => boolean,
): Promise<StartResult> {
  // Both copies of a double-sent start would see "starting" with no run yet and both dispatch,
  // leaving a second plan agent running beside the one auto mode settles on.
  const key = `${notesDir}\0${input.taskId}\0${input.idempotencyKey}`;
  const starts = startsInFlight.get(deps) ?? new Map<string, Promise<StartResult>>();
  startsInFlight.set(deps, starts);
  const inFlight = starts.get(key);
  if (inFlight) return inFlight.then((result) => ({ ...result, replayed: true }));
  const start = withOrchestrationWorkLock(input.taskId, notesDir, () => startOrchestrationOnce(input, context, deps, notesDir, authorised)).finally(() => starts.delete(key));
  starts.set(key, start);
  return start;
}

async function startOrchestrationOnce(
  input: OrchestrateStartInput,
  context: { origin: string },
  deps: OrchestratorDeps,
  notesDir: string,
  authorised?: () => boolean,
): Promise<StartResult> {
  if (input.pushToMain && input.createPr) throw new StoryboardError("Pick one: open a PR or push straight to main.", 400);
  const task = await deps.findTask(input.taskId, input.taskDate);
  if (!task) throw new StoryboardError("That task could not be found on that day.", 404);
  if (authorised && !authorised()) throw new StoryboardError("The task profile or service authorisation changed.", 409);
  if (task.done || task.abandonedAt) throw new StoryboardError("That task is closed. Reopen it before starting it on auto.", 409);
  if (isTaskOwnershipBlocked(task)) throw new StoryboardError("This task's ownership is pending or handed off and is read-only.", 409);
  // Start on auto for a task parked on Manual is the same ask as flipping it back to Auto. Doing nothing left the button looking dead.
  const parked = readOrchestration(input.taskId, notesDir);
  const skipPlan = input.skipPlan ?? ((input.pauseAfterPlan ?? parked?.auto?.pauseAfterPlan) === false);
  if (parked?.auto && parked.status === "paused-manual") {
    if (authorised) throw new StoryboardError("That task was switched to Manual.", 409);
    const resumed = await setOrchestrationMode({ action: "mode", taskId: input.taskId, mode: "auto", idempotencyKey: input.idempotencyKey }, context, deps, notesDir);
    return { orchestration: resumed.orchestration, created: false, replayed: false, runId: resumed.runId, dispatchError: resumed.dispatchError };
  }
  const checkout = await resolveCheckout(input, task, deps);
  if (authorised && !authorised()) throw new StoryboardError("The task profile or service authorisation changed.", 409);
  const now = new Date().toISOString();

  // Phase A: claim the start under the lock. A second click (or another tab) sees the claim and does nothing.
  let claimed = false;
  let startedNewCycle = false;
  const first = await mutateOrchestration(input.taskId, input.idempotencyKey, (current) => {
    if (authorised && !authorised()) throw new StoryboardError("The task profile or service authorisation changed.", 409);
    if (current && !canRetryStart(current) && !canRestartFinishedAuto(current.status)) return null;
    const restarting = !!current && canRestartFinishedAuto(current.status);
    const record = current ?? newOrchestration({ taskId: task.id, taskDate: input.taskDate }, now);
    if (restarting) {
      const previousRuns = record.auto?.runs ?? [];
      record.auto = { ...newAutoState(context.origin, input.pauseAfterPlan ?? record.auto?.pauseAfterPlan, input.createPr ?? record.auto?.createPr ?? false), runs: previousRuns };
      record.terminal = null;
      startedNewCycle = true;
    } else {
      record.auto = record.auto ?? newAutoState(context.origin, input.pauseAfterPlan, input.createPr);
    }
    if (input.pauseAfterPlan !== undefined) record.auto.pauseAfterPlan = input.pauseAfterPlan;
    if (input.createPr !== undefined) record.auto.createPr = input.createPr;
    // A new cycle never inherits a direct push: it is a per-launch choice.
    if (input.pushToMain !== undefined || startedNewCycle) record.auto.pushToMain = input.pushToMain === true;
    if (record.auto.pushToMain) record.auto.createPr = false;
    if (input.outputFormat !== undefined || input.stepOverrides !== undefined || input.instructions !== undefined || input.worktree !== undefined || input.skipPlan !== undefined || skipPlan || startedNewCycle) {
      record.launchOptions = { ...record.launchOptions,
        ...(input.outputFormat !== undefined || startedNewCycle ? { outputFormat: input.outputFormat ?? "notes" } : {}),
        ...(input.stepOverrides !== undefined ? { stepOverrides: input.stepOverrides } : {}),
        ...(input.instructions !== undefined ? { instructions: input.instructions } : {}),
        ...(input.worktree !== undefined ? { worktree: input.worktree } : {}),
        skipPlan,
      };
    }
    if (input.tiers !== undefined) record.tiers = input.tiers;
    if (!checkout.cwd) {
      if (current) return null; // Still nothing to run in; the open question stands.
      record.status = "needs-you";
      record.questions = [repoQuestion(checkout.repoName, now)];
      if (checkout.repoName) record.repo = { name: checkout.repoName };
      return record;
    }
    claimed = true;
    record.status = "starting";
    record.executionStep = skipPlan ? "implement" : "plan";
    if (skipPlan && record.auto) { record.auto.phase = "baseline"; record.auto.attempt = 0; }
    record.repo = { ...(checkout.repoName ? { name: checkout.repoName } : {}), cwd: checkout.cwd };
    record.tiers = record.tiers ?? readModelTiers(notesDir);
    delete record.lastError;
    record.questions = record.questions.map((question) => question.kind === "repo" && question.state === "open"
      ? { ...question, state: "answered", answeredAt: now, answer: checkout.repoName ?? checkout.cwd }
      : question);
    return record;
  }, notesDir);

  // A replay of the same request after a lost response re-sends the same dispatch;
  // the request ID makes dispatch return the run it already started.
  if (skipPlan && first.record.auto?.phase !== "plan") {
    if (claimed) {
      const executes = await advanceAuto(input.taskId, autoDeps(deps, notesDir), notesDir);
      for (const execute of executes) void execute().catch(() => console.error("[storyboard-auto] QA execution failed", { taskId: input.taskId }));
    }
    return { orchestration: readOrchestration(input.taskId, notesDir) ?? first.record, created: first.created, replayed: first.replayed, runId: null, dispatchError: null };
  }
  const shouldDispatch = first.record.status === "starting" && (claimed || first.replayed) && (first.record.runIds.length === 0 || startedNewCycle);
  if (!shouldDispatch) {
    return { orchestration: first.record, created: first.created, replayed: first.replayed, runId: null, dispatchError: null };
  }

  const cwd = first.record.repo?.cwd ?? checkout.cwd!;
  if (authorised && !authorised()) throw new StoryboardError("The task profile or service authorisation changed.", 409);
  const { runId, dispatchError, choice } = await dispatchPlanRun(task, input.taskDate, cwd, first.record.repo?.name, first.record.runIds, `storyboard-orchestrate-${first.record.auto?.cycleId ? `${first.record.auto.cycleId}-` : ""}${input.idempotencyKey}`, context, deps, first.record.tiers, first.record.auto?.pauseAfterPlan, first.record.launchOptions, first.record.auto?.createPr);

  // Phase B: record the outcome. A failed dispatch pauses; Start on auto again retries.
  const second = await recordDispatch(input.taskId, runId, choice, (current) => {
    // A concurrent replay of this start already settled it (often with a run); don't strand that run behind "paused".
    if (current.status !== "starting" || (current.runIds.length > 0 && !startedNewCycle)) return null;
    current.status = "paused";
    current.lastError = dispatchError ?? "The plan run did not start.";
    return current;
  }, deps, notesDir);
  // The "before" video is recorded once the plan is settled (auto mode's baseline phase), not at the click.
  return { orchestration: second, created: first.created, replayed: first.replayed, runId, dispatchError };
}

async function dispatchPlanRun(
  task: Task, taskDate: string, cwd: string, repoName: string | undefined, ownRunIds: readonly string[], requestId: string,
  context: { origin: string }, deps: OrchestratorDeps, tiers?: ModelTierSettings, pauseAfterPlan?: boolean,
  launchOptions?: AutoLaunchOptions, createPr?: boolean,
): Promise<{ runId: string | null; dispatchError: string | null; choice: OrchestrationCheckoutChoice }> {
  const planChoice = autoTierDispatch(tiers, "plan", undefined, launchOptions);
  const signals = await (deps.inspectCheckout ?? defaultInspectCheckout)(cwd, ownRunIds, taskBranchName(task));
  const noteBody = (deps.readPlanNote ?? defaultReadPlanNote)(task, taskDate);
  const choice = applyLaunchCheckout({ ...chooseCheckoutMode({ ...signals, borrowBlocked: signals.borrowBlocked ?? null }, taskRiskReason(task, noteBody)), decidedAt: new Date().toISOString() }, launchOptions);
  const isolated = choice.mode === "worktree";
  let runId: string | null = null;
  let dispatchError: string | null = null;
  try {
    const run = await deps.dispatch({
      requestId,
      // Empty = the user's preferred Paseo provider, same as the Plan dialog's default.
      provider: planChoice?.provider ?? "",
      ...(planChoice?.model ? { model: planChoice.model } : {}),
      ...(planChoice.effort ? { effort: planChoice.effort } : {}),
      // A worktree run must not be pointed back at the checkout it was isolated from.
      prompt: autoLaunchPrompt(buildAutoPlanPrompt({ createPr, pauseAfterPlan, origin: context.origin, taskId: task.id, date: taskDate, ...(isolated ? { isolated } : { cwd }), repoName, jiraKey: task.jiraKey }), launchOptions, { origin: context.origin, taskId: task.id, date: taskDate, profile: activeTaskProfile() }),
      cwd,
      title: `Plan ${task.text}`,
      worktree: isolated,
      depth: 0,
      activity: { source: "interactive", action: "plan", taskId: task.id, taskDate, ...(repoName ? { repoName } : {}) },
    }, { defer: true });
    runId = run.spec.id;
  } catch (error) {
    if (!(error instanceof AgentDispatchError)) console.error("[storyboard-orchestrate] plan dispatch failed", error);
    dispatchError = error instanceof Error ? error.message : String(error);
  }
  return { runId, dispatchError, choice };
}

/**
 * Phase B for a start or a resume: record the run under the lock. If the user
 * switched to Manual while the dispatch was in flight, Manual wins: the run is
 * recorded (so it stays visible) and stopped, instead of working unseen.
 * `onFailure` decides what a dispatch with no run does to the record.
 */
async function recordDispatch(
  taskId: string, runId: string | null, choice: OrchestrationCheckoutChoice | undefined,
  onFailure: (current: OrchestrationRecord) => OrchestrationRecord | null,
  deps: OrchestratorDeps, notesDir: string,
): Promise<OrchestrationRecord> {
  let stopRun = false;
  const result = await mutateOrchestration(taskId, null, (current) => {
    if (!current) return null;
    if (choice) current.checkout = choice;
    if (!runId) return onFailure(current);
    if (!current.runIds.includes(runId)) current.runIds.push(runId);
    if (current.auto && !current.auto.runs.some((entry) => entry.runId === runId)) {
      current.auto.runs.push({ runId, phase: current.auto.phase, round: current.auto.round, attempt: current.auto.attempt, at: new Date().toISOString() });
    }
    if (current.status === "paused-manual") {
      stopRun = true;
      return current;
    }
    current.status = "running";
    delete current.lastError;
    return current;
  }, notesDir);
  if (!stopRun || !runId) return result.record;
  const stopped = await cancelQuietly(runId, deps);
  if (!("error" in stopped)) return result.record;
  return noteCancelFailure(taskId, stopped.error, notesDir);
}

async function cancelQuietly(runId: string, deps: OrchestratorDeps): Promise<{ outcome: string } | { error: string }> {
  try {
    return { outcome: await (deps.cancelRun ?? defaultCancelRun)(runId) };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

async function noteCancelFailure(taskId: string, error: string, notesDir: string): Promise<OrchestrationRecord> {
  const result = await mutateOrchestration(taskId, null, (current) => {
    if (!current || current.status !== "paused-manual") return null;
    current.lastError = `Switched to Manual, but the run did not stop: ${error}`;
    return current;
  }, notesDir);
  return result.record;
}

/** The folder's canonical `org/repo` name, or null when it isn't a repo DevHub recognises. */
async function resolveRepoNameForCwd(cwd: string, deps: OrchestratorDeps): Promise<string | null> {
  const wanted = path.resolve(cwd);
  const resolved = await deps.resolveRepos();
  return resolved.find((entry) => path.resolve(entry.repo.path) === wanted)?.fullName ?? null;
}

/**
 * Missing-repo answer: link the picked repo to the task, then resume auto
 * (start again) in the same call. The client sends only the folder — the
 * server resolves and verifies its canonical name instead of trusting
 * whatever name the picker displayed (a bare folder name, not `org/repo`).
 */
export async function answerRepoQuestion(
  input: OrchestrateAnswerRepoInput,
  context: { origin: string },
  deps: OrchestratorDeps = defaultDeps,
  notesDir = getNotesDir(),
  guard?: RepoQuestionGuard,
): Promise<StartResult> {
  return withOrchestrationWorkLock(input.taskId, notesDir, () => answerRepoQuestionOnce(input, context, deps, notesDir, guard));
}

interface RepoQuestionGuard {
  question: { id: string; text: string };
  authorised: () => boolean;
  linkRepo?: OrchestratorDeps["linkRepo"];
}

async function answerRepoQuestionOnce(input: OrchestrateAnswerRepoInput, context: { origin: string }, deps: OrchestratorDeps, notesDir: string, guard?: RepoQuestionGuard): Promise<StartResult> {
  const prepare = async () => {
    const record = readOrchestration(input.taskId, notesDir);
    if (!record) throw new StoryboardError("That task is not on auto.", 404);
    const retried = record.idempotency.some((entry) => entry.key === input.idempotencyKey);
    let repoName = record.repo?.name;
    if (guard && retried) {
      const matches = record.questions.filter((question) => question.id === guard.question.id);
      if (matches.length !== 1 || matches[0].kind !== "repo" || matches[0].state !== "answered" || matches[0].prompt !== guard.question.text || path.resolve(record.repo?.cwd ?? "") !== path.resolve(input.cwd) || !guard.authorised()) throw new StoryboardError("That question or answer changed. Refresh before continuing.", 409);
    }
    // Check before touching the task: a stale picker must not rewrite the repo link of a task that has moved on.
    if (!retried) {
      const waiting = canRetryStart(record) && record.questions.some((question) => question.kind === "repo" && question.state === "open");
      if (!waiting) throw new StoryboardError("That task is no longer waiting for a repo.", 409);
      if (guard) {
        const matches = record.questions.filter((question) => question.id === guard.question.id);
        if (matches.length !== 1 || matches[0].kind !== "repo" || matches[0].state !== "open" || matches[0].prompt !== guard.question.text || !guard.authorised()) throw new StoryboardError("That question changed. Refresh before answering.", 409);
      }
      try {
        (deps.validateCwd ?? validateAgentCwd)(input.cwd);
      } catch (error) {
        throw new StoryboardError(error instanceof Error ? error.message : "That folder can't be used.", 400);
      }
      const resolved = await resolveRepoNameForCwd(input.cwd, deps);
      if (!resolved) throw new StoryboardError("That folder isn't a repo DevHub recognises. Pick one from the list.", 400);
      repoName = resolved;
      if (guard && !guard.authorised()) throw new StoryboardError("The task profile or service authorisation changed.", 409);
      // Replace only the link this question was about; a multi-repo task keeps its other links.
      await (guard?.linkRepo ?? deps.linkRepo ?? defaultLinkRepo)(input.taskId, record.taskDate, repoName, record.repo?.name);
    }
    return { taskDate: record.taskDate, repoName };
  };
  const prepared = guard ? await withOrchestrationMutationLock(input.taskId, notesDir, prepare) : await prepare();
  if (guard && !guard.authorised()) throw new StoryboardError("The task profile or service authorisation changed.", 409);
  return startOrchestration({ action: "start", taskId: input.taskId, taskDate: prepared.taskDate, idempotencyKey: input.idempotencyKey, cwd: input.cwd, repoName: prepared.repoName }, context, deps, notesDir, guard?.authorised);
}

export interface ModeResult {
  orchestration: OrchestrationRecord;
  runId: string | null;
  cancelled: string | null;
  dispatchError: string | null;
}

/**
 * Auto/Manual switch. User-initiated, one click. Manual parks the record at
 * `paused-manual` and cancels the active run; Auto dispatches a fresh run for
 * the current step (Phase 1: plan) and goes back to running. A resume that
 * can't dispatch stays Manual with the error, so the switch is the retry.
 */
export async function setOrchestrationMode(
  input: OrchestrateModeInput,
  context: { origin: string },
  deps: OrchestratorDeps = defaultDeps,
  notesDir = getNotesDir(),
): Promise<ModeResult> {
  return input.mode === "auto"
    ? withOrchestrationWorkLock(input.taskId, notesDir, () => setOrchestrationModeOnce(input, context, deps, notesDir))
    : setOrchestrationModeOnce(input, context, deps, notesDir);
}

async function setOrchestrationModeOnce(input: OrchestrateModeInput, context: { origin: string }, deps: OrchestratorDeps, notesDir: string): Promise<ModeResult> {
  const existing = readOrchestration(input.taskId, notesDir);
  if (!existing) throw new StoryboardError("That task is not on auto.", 404);
  if (existing.status === "pr-created" || existing.status === "stopped") throw new StoryboardError("That task has finished on auto; there is nothing to switch.", 409);

  if (input.mode === "manual") {
    // Flip first, under the lock, then cancel the newest run the record knows about.
    // A dispatch that lands after the flip sees Manual and stops its own run (recordDispatch).
    let switched = false;
    const result = await mutateOrchestration(input.taskId, input.idempotencyKey, (current) => {
      if (!current || current.status === "paused-manual" || current.status === "pr-created" || current.status === "stopped") return null;
      switched = true;
      current.status = "paused-manual";
      delete current.lastError;
      return current;
    }, notesDir);
    const latest = result.record.runIds.at(-1);
    // A replay cancels again: cancelling is idempotent, and the first attempt may have died before it got there.
    if ((!switched && !result.replayed) || !latest) return { orchestration: result.record, runId: null, cancelled: null, dispatchError: null };
    const stopped = await cancelQuietly(latest, deps);
    if (!("error" in stopped)) return { orchestration: result.record, runId: null, cancelled: stopped.outcome, dispatchError: null };
    return { orchestration: await noteCancelFailure(input.taskId, stopped.error, notesDir), runId: null, cancelled: `failed: ${stopped.error}`, dispatchError: null };
  }

  // Auto mode records resume their current phase on a fresh attempt; the state machine dispatches it.
  // Same contract as before: a resume that can't run stays Manual with the reason, so Auto again is the retry.
  if (existing.auto) {
    const stayManual = async (reason: string, key: string | null) => (await mutateOrchestration(input.taskId, key, (current) => {
      if (!current || current.status !== "paused-manual") return null;
      current.lastError = `Couldn't resume auto: ${reason}`;
      return current;
    }, notesDir)).record;
    const task = existing.status === "paused-manual" ? await deps.findTask(input.taskId, existing.taskDate) : null;
    const blocked = existing.status !== "paused-manual" ? null : !task ? "That task could not be found." : task.done || task.abandonedAt ? "That task is closed. Reopen it before resuming auto." : isTaskOwnershipBlocked(task) ? "This task is read-only while ownership is pending or handed off." : null;
    if (blocked) return { orchestration: await stayManual(blocked, input.idempotencyKey), runId: null, cancelled: null, dispatchError: blocked };
    const resumed = await mutateOrchestration(input.taskId, input.idempotencyKey, (current) => {
      if (!current?.auto || current.status !== "paused-manual") return null;
      if (!current.repo?.cwd) {
        current.status = current.questions.some((question) => question.state === "open") ? "needs-you" : "paused";
        return current;
      }
      if (current.auto.phase === "ready") { current.status = "ready-for-review"; return current; }
      if (current.auto.waiting?.kind === "plan-approval") { current.status = "needs-you"; return current; }
      current.status = "starting";
      current.auto.tierAttempt = retryTierAttempt(current.auto, deps.auto?.runError ?? ((runId) => readAgentRun(runId)?.status.error));
      current.auto.attempt += 1;
      if (input.guidance) current.auto.recoveryGuidance = { text: input.guidance, phase: current.auto.phase, attempt: current.auto.attempt };
      if (current.auto.phase === "verify") current.auto.verify = {};
      delete current.auto.waiting;
      delete current.lastError;
      return current;
    }, notesDir);
    if (resumed.record.status !== "starting") return { orchestration: resumed.record, runId: null, cancelled: null, dispatchError: null };
    const executes = await advanceAuto(input.taskId, autoDeps(deps, notesDir), notesDir);
    for (const execute of executes) void execute();
    let after = readOrchestration(input.taskId, notesDir) ?? resumed.record;
    const failure = after.auto?.waiting?.kind === "failure" ? after.auto.waiting.reason.replace(/^Couldn't start [^:]+: /, "") : null;
    if (failure) {
      after = (await mutateOrchestration(input.taskId, null, (current) => {
        if (!current?.auto) return null;
        delete current.auto.waiting;
        current.status = "paused-manual";
        current.lastError = `Couldn't resume auto: ${failure}`;
        return current;
      }, notesDir)).record;
    }
    const newest = after.runIds.at(-1);
    return { orchestration: after, runId: newest && newest !== resumed.record.runIds.at(-1) ? newest : null, cancelled: null, dispatchError: failure };
  }

  // Auto: claim the resume under the lock so a double click dispatches once.
  let claimed = false;
  const first = await mutateOrchestration(input.taskId, input.idempotencyKey, (current) => {
    if (!current || current.status !== "paused-manual") return null;
    if (!current.repo?.cwd) {
      current.status = current.questions.some((question) => question.state === "open") ? "needs-you" : "paused";
      return current;
    }
    claimed = true;
    current.status = "starting";
    delete current.lastError;
    return current;
  }, notesDir);
  const shouldDispatch = first.record.status === "starting" && (claimed || first.replayed);
  if (!shouldDispatch) return { orchestration: first.record, runId: null, cancelled: null, dispatchError: null };

  const task = await deps.findTask(input.taskId, first.record.taskDate);
  let runId: string | null = null;
  let dispatchError: string | null = !task ? "That task could not be found." : task.done || task.abandonedAt ? "That task is closed. Reopen it before resuming auto." : null;
  let choice: OrchestrationCheckoutChoice | undefined;
  if (task && !dispatchError) {
    ({ runId, dispatchError, choice } = await dispatchPlanRun(task, first.record.taskDate, first.record.repo!.cwd!, first.record.repo?.name, first.record.runIds, `storyboard-resume-${input.idempotencyKey}`, context, deps, first.record.tiers, first.record.auto?.pauseAfterPlan, first.record.launchOptions, first.record.auto?.createPr));
  }
  const second = await recordDispatch(input.taskId, runId, choice, (current) => {
    if (current.status !== "starting") return null;
    // Back to Manual with the reason: switching to Auto again is the retry.
    current.status = "paused-manual";
    current.lastError = `Couldn't resume auto: ${dispatchError ?? "the plan run did not start."}`;
    return current;
  }, deps, notesDir);
  return { orchestration: second, runId, cancelled: null, dispatchError };
}

export function getOrchestration(taskId: string, notesDir = getNotesDir()): OrchestrationRecord {
  const record = readOrchestration(taskId, notesDir);
  if (!record) throw new StoryboardError("That task is not on auto.", 404);
  return record;
}

function latestRunStatus(record: OrchestrationRecord, notesDir: string) {
  const latest = record.runIds.at(-1);
  if (!latest) return undefined;
  return getTaskAgentRuns(record.taskId, notesDir).runs.find((run) => run.runId === latest)?.status;
}

export function orchestrationSummary(record: OrchestrationRecord, notesDir = getNotesDir()): OrchestrationSummary {
  return batchChildSummary(record, latestRunStatus(record, notesDir), notesDir);
}

export interface OrchestrationReconcileResult {
  orchestration: OrchestrationRecord;
  execute?: () => Promise<void>;
}

const QA_PREPARING = "Preparing automatic QA.";
const QA_QUEUED_CAPACITY = "QA queued: two heavy jobs are already running.";
const QA_QUEUED_WORKSPACE = "QA queued: another QA run owns the workspace.";
const QA_QUEUED_PREVIEW = "QA queued: waiting for the managed preview to start.";
const LEGACY_QA_QUEUED_WORKSPACE = "QA queued: another Jev QA run owns the workspace.";

function latestTaskRun(record: OrchestrationRecord, notesDir: string) {
  const latest = record.runIds.at(-1);
  if (!latest) return undefined;
  return getTaskAgentRuns(record.taskId, notesDir).runs.find((run) => run.runId === latest);
}

async function setQaOutcome(taskId: string, status: OrchestrationRecord["status"], reason: string | null, notesDir: string): Promise<OrchestrationRecord> {
  const result = await mutateOrchestration(taskId, null, (current) => {
    if (!current || current.executionStep !== "verify" || current.status === "paused-manual" || current.terminal) return null;
    current.status = status;
    if (reason) current.lastError = reason;
    else delete current.lastError;
    return current;
  }, notesDir);
  return result.record;
}

/** Poll-time transition from a completed implementation into the existing /qa service. */
export async function reconcileOrchestration(
  taskId: string,
  deps: OrchestratorDeps = defaultDeps,
  notesDir = getNotesDir(),
): Promise<OrchestrationReconcileResult> {
  return withOrchestrationWorkLock(taskId, notesDir, () => reconcileOrchestrationOnce(taskId, deps, notesDir));
}

async function reconcileOrchestrationOnce(taskId: string, deps: OrchestratorDeps, notesDir: string): Promise<OrchestrationReconcileResult> {
  const initial = readOrchestration(taskId, notesDir);
  if (initial && isTaskOwnershipBlocked(await deps.findTask(taskId, initial.taskDate))) return { orchestration: initial };
  if (!initial || initial.terminal || initial.status === "paused-manual" || initial.status === "stopped") {
    if (!initial) throw new StoryboardError("That task is not on auto.", 404);
    return { orchestration: initial };
  }
  if (initial.auto) {
    const baseDeps = autoDeps(deps, notesDir);
    const childDeps = initial.batchId ? await (await import("../orchestration-batches/child-adapter")).batchChildDeps(initial, baseDeps, notesDir) : baseDeps;
    const executes = await advanceAuto(taskId, childDeps, notesDir);
    const orchestration = readOrchestration(taskId, notesDir) ?? initial;
    if (!executes.length) return { orchestration };
    return { orchestration, execute: async () => { for (const execute of executes) await execute(); } };
  }
  const sourceRun = latestTaskRun(initial, notesDir);
  const implementationFinished = initial.executionStep === "implement" && initial.status === "running"
    && sourceRun?.status === "done" && (!sourceRun.role || sourceRun.role === "implement");
  const queued = initial.executionStep === "verify" && initial.status === "starting"
    && [QA_QUEUED_CAPACITY, QA_QUEUED_WORKSPACE, QA_QUEUED_PREVIEW, LEGACY_QA_QUEUED_WORKSPACE].includes(initial.lastError ?? "");
  if (!implementationFinished && !queued) return { orchestration: initial };
  if (!sourceRun) return { orchestration: initial };

  let claimed = false;
  const claim = await mutateOrchestration(taskId, null, (current) => {
    if (!current || current.terminal || current.status === "paused-manual" || current.status === "stopped") return null;
    const canClaimFinished = current.executionStep === "implement" && current.status === "running" && current.runIds.at(-1) === sourceRun.runId;
    const canClaimQueued = current.executionStep === "verify" && current.status === "starting"
      && [QA_QUEUED_CAPACITY, QA_QUEUED_WORKSPACE, QA_QUEUED_PREVIEW, LEGACY_QA_QUEUED_WORKSPACE].includes(current.lastError ?? "");
    if (!canClaimFinished && !canClaimQueued) return null;
    claimed = true;
    current.executionStep = "verify";
    current.status = "starting";
    current.lastError = QA_PREPARING;
    return current;
  }, notesDir);
  if (!claimed) return { orchestration: claim.record };

  const task = await deps.findTask(taskId, claim.record.taskDate);
  if (!task || task.done) {
    const reason = task ? "QA skipped: the task was closed before verification could start." : "QA skipped: the task could not be found.";
    return { orchestration: await setQaOutcome(taskId, "paused", reason, notesDir) };
  }
  const qaJobs = (deps.activeQaJobs ?? activeQaJobCount)();
  const heavyJobs = (deps.activeHeavyJobs ?? activeHeavyJobCount)();
  if (heavyJobs >= 2) return { orchestration: await setQaOutcome(taskId, "starting", QA_QUEUED_CAPACITY, notesDir) };
  if (qaJobs >= 1) return { orchestration: await setQaOutcome(taskId, "starting", QA_QUEUED_WORKSPACE, notesDir) };

  let prepared: TaskQaPreparation;
  try {
    const noteMarkdown = (deps.readPlanNote ?? defaultReadPlanNote)(task, claim.record.taskDate);
    const scenario = buildTaskQaScenario({ task, noteMarkdown, targetUrl: "http://127.0.0.1/" }, listScenarios(notesDir));
    if ("reason" in scenario) return { orchestration: await setQaOutcome(taskId, "paused", scenario.reason, notesDir) };
    const cwd = sourceRun.cwd ?? readAgentRun(sourceRun.runId)?.spec.cwd;
    if (!cwd) return { orchestration: await setQaOutcome(taskId, "paused", "QA skipped: the implementation checkout is unavailable. Restore it before retrying QA.", notesDir) };
    const preview = await autoDeps(deps, notesDir).resolvePreview({ record: claim.record, task, markdown: noteMarkdown, cwd });
    const latestTask = preview.state === "starting" || !preview.url ? task : await deps.findTask(taskId, claim.record.taskDate);
    const current = readOrchestration(taskId, notesDir);
    if (!current || current.auto || current.terminal || current.status !== "starting" || current.executionStep !== "verify" || current.lastError !== QA_PREPARING || current.runIds.at(-1) !== sourceRun.runId) {
      return { orchestration: current ?? claim.record };
    }
    if (preview.state === "starting") return { orchestration: await setQaOutcome(taskId, "starting", QA_QUEUED_PREVIEW, notesDir) };
    if (!preview.url) return { orchestration: await setQaOutcome(taskId, "paused", `QA skipped: ${preview.reason}`, notesDir) };
    if (!latestTask || latestTask.done) {
      stopPreview(taskId);
      const reason = latestTask ? "QA skipped: the task was closed before verification could start." : "QA skipped: the task could not be found.";
      return { orchestration: await setQaOutcome(taskId, "paused", reason, notesDir) };
    }
    if (isTaskOwnershipBlocked(latestTask)) {
      stopPreview(taskId);
      return { orchestration: await setQaOutcome(taskId, "paused", "QA skipped: the task is read-only.", notesDir) };
    }
    const latestNote = (deps.readPlanNote ?? defaultReadPlanNote)(latestTask, claim.record.taskDate);
    prepared = await (deps.prepareTaskQa ?? prepareTaskQaRun)({
      task: latestTask, noteMarkdown: latestNote, targetUrl: preview.url, sourceRunId: sourceRun.runId,
    }, notesDir);
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (/QA run is already active|QA runner already owns this workspace|shared heavy-job pool|Batch worker\/check capacity/i.test(message)) {
      return { orchestration: await setQaOutcome(taskId, "starting", QA_QUEUED_WORKSPACE, notesDir) };
    }
    stopPreview(taskId);
    const { summary, ...diagnostic } = qaErrorDetails(error);
    const diagnosticId = randomUUID();
    console.error("[qa] preparation failed", { diagnosticId, stage: "verification", ...diagnostic });
    const reason = `QA couldn't start during verification: ${summary}. Check the QA scenario and notes access, then re-run QA. If it persists, report diagnostic ${diagnosticId}.`;
    return { orchestration: await setQaOutcome(taskId, "paused", reason, notesDir) };
  }
  if (prepared.skipped) {
    stopPreview(taskId);
    return { orchestration: await setQaOutcome(taskId, "paused", prepared.reason, notesDir) };
  }
  if (!prepared.execute && prepared.run.receipt) {
    try { await attachVerification(taskId, prepared.run.receipt, notesDir); } finally { stopPreview(taskId); }
    return { orchestration: readOrchestration(taskId, notesDir) ?? claim.record };
  }
  const orchestration = await setQaOutcome(taskId, "running", null, notesDir);
  if (!prepared.execute) return { orchestration };
  const execute = prepared.execute;
  return { orchestration, execute: async () => { try { await execute(); } finally { stopPreview(taskId); } } };
}

export async function reconcileOrchestrations(
  deps: OrchestratorDeps = defaultDeps,
  notesDir = getNotesDir(),
): Promise<Array<() => Promise<void>>> {
  const { records } = listOrchestrations(notesDir);
  const results = await Promise.all(records.map(async (record) => {
    try {
      return await reconcileOrchestration(record.taskId, deps, notesDir);
    } catch (error) {
      // A reset may remove one record while another task has already reserved QA.
      console.error(`[storyboard-auto] could not reconcile ${record.taskId}`, error);
      return null;
    }
  }));
  return results.flatMap((result) => result?.execute ? [result.execute] : []);
}

export function listOrchestrationSummaries(notesDir = getNotesDir()): { orchestrations: OrchestrationSummary[]; errors: string[] } {
  const { records, errors } = listOrchestrations(notesDir);
  return { orchestrations: records.map((record) => orchestrationSummary(record, notesDir)), errors };
}

/** Changed files and lines since the implementation's base (commits plus working tree); null when git can't say. */
async function diffStats(work: NonNullable<AutoState["work"]>): Promise<DiffStats | null> {
  try {
    const { stdout } = await execExternal("git", ["diff", "--numstat", work.baseSha ?? "HEAD"], { cwd: work.worktree?.path ?? work.cwd, timeoutMs: 5000, label: "git:diff-numstat" });
    return parseNumstat(stdout);
  } catch {
    return null;
  }
}

/** Files the implementation changed since its base, including new untracked ones; null when git can't say. */
async function changedFiles(work: NonNullable<AutoState["work"]>): Promise<string[] | null> {
  const cwd = work.worktree?.path ?? work.cwd;
  try {
    const [diff, untracked] = await Promise.all([
      execExternal("git", ["diff", "--name-only", work.baseSha ?? "HEAD"], { cwd, timeoutMs: 5000, label: "git:diff-names" }),
      execExternal("git", ["ls-files", "--others", "--exclude-standard"], { cwd, timeoutMs: 5000, label: "git:untracked" }),
    ]);
    return [...new Set(`${diff.stdout}\n${untracked.stdout}`.split("\n").map((line) => line.trim()).filter(Boolean))];
  } catch {
    return null;
  }
}

/**
 * Changes the PR step couldn't publish. Tracked edits always count. Untracked files count only while nothing is
 * committed since the base, so a stray screenshot next to committed work doesn't hold up the PR.
 */
async function uncommittedFiles(work: NonNullable<AutoState["work"]>): Promise<string[] | null> {
  const cwd = work.worktree?.path ?? work.cwd;
  try {
    const [status, head] = await Promise.all([
      execExternal("git", ["status", "--porcelain=v1", "--untracked-files=all"], { cwd, timeoutMs: 5000, label: "git:status-uncommitted" }),
      execExternal("git", ["rev-parse", "HEAD"], { cwd, timeoutMs: 5000, label: "git:head" }),
    ]);
    const entries = status.stdout.split("\n").filter((line) => line.length > 3);
    const tracked = entries.filter((line) => !line.startsWith("??")).map((line) => line.slice(3));
    if (tracked.length) return tracked;
    const nothingCommitted = Boolean(work.baseSha) && head.stdout.trim() === work.baseSha;
    return nothingCommitted ? entries.map((line) => line.slice(3)) : [];
  } catch {
    return null;
  }
}

/**
 * A moved default branch is rebased locally, then handed back for fresh verification before any push.
 * Hold the repository lease throughout so other dashboard Git operations cannot interleave with recovery.
 */
export async function publishWorkToDefaultBranch(work: NonNullable<AutoState["work"]>, task: Pick<Task, "text">): ReturnType<NonNullable<AutoDeps["publishToDefault"]>> {
  const cwd = work.worktree?.path ?? work.cwd;
  return withRepoGitMutation(cwd, async () => {
    const git = (args: string[]) => runGitRepoAsync(cwd, args);
    const failed = (step: string, result: { stderr: string; stdout: string }) => `${step}: ${(result.stderr || result.stdout).trim().slice(0, 600) || "git failed"}`;
    const gitDir = await git(["rev-parse", "--absolute-git-dir"]);
    if (gitDir.status !== 0) return failed("Couldn't read the checkout", gitDir);
    const operation = ["rebase-merge", "rebase-apply", "MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD"].find((name) => fs.existsSync(path.join(gitDir.stdout.trim(), name)));
    if (operation) return "Another Git operation is in progress. Finish it before publishing; nothing was changed.";
    const files = await changedFiles(work);
    if (files === null) return "Couldn't read what this task changed, so nothing was pushed.";
    const remoteRef = await resolveDefaultRemoteBranch(cwd);
    if (!remoteRef) return "This repo has no remote default branch to push to.";
    const branch = remoteRef.replace(/^origin\//, "");

    if (files.length) {
      const added = await git(["add", "-A", "--", ...files]);
      if (added.status !== 0) return failed("Couldn't stage the task's files", added);
    }
    const staged = await git(["diff", "--cached", "--quiet"]);
    if (staged.status === 1) {
      const subject = task.text.replace(/\s+/g, " ").trim();
      const committed = await git(["commit", "-m", `feat: ${subject.charAt(0).toLowerCase()}${subject.slice(1)}`.slice(0, 120)]);
      if (committed.status !== 0) return failed("Couldn't commit the task's files", committed);
    } else if (staged.status !== 0) return failed("Couldn't read the staged changes", staged);
    const clean = await git(["status", "--porcelain"]);
    if (clean.status !== 0) return failed("Couldn't check the working tree", clean);
    if (clean.stdout.trim()) return "The checkout changed during publication. Local work is preserved; nothing was pushed.";

    let previousPush: Awaited<ReturnType<typeof git>> | undefined;
    let previousTip: string | undefined;
    for (let attempt = 0; attempt < 2; attempt++) {
      try { await gitFetchOriginBranch(cwd, branch); }
      catch (error) { return `Couldn't fetch ${branch}: ${error instanceof Error ? error.message : String(error)}`; }
      const remoteHead = await git(["rev-parse", "--verify", remoteRef]);
      if (remoteHead.status !== 0) return failed(`Couldn't read ${remoteRef}`, remoteHead);
      const tip = remoteHead.stdout.trim();
      if (previousPush && tip === previousTip) return failed(`Couldn't push to ${branch}`, previousPush);
      const ancestor = await git(["merge-base", "--is-ancestor", tip, "HEAD"]);
      if (ancestor.status !== 0 && ancestor.status !== 1) return failed(`Couldn't compare with ${remoteRef}`, ancestor);
      if (ancestor.status === 1) {
        if (!work.baseSha) return `${branch} moved, but this task has no recorded base for a safe rebase. Local work is preserved; nothing was pushed.`;
        const base = await git(["merge-base", "--is-ancestor", work.baseSha, tip]);
        if (base.status !== 0) return `The remote history changed or the task base is unavailable. Local work is preserved; nothing was pushed.`;
        const rebased = await git(["-c", "rebase.autoStash=false", "-c", "rebase.updateRefs=false", "-c", "rerere.enabled=false", "rebase", "--no-fork-point", tip]);
        if (rebased.status !== 0) {
          const aborted = await git(["rebase", "--abort"]);
          if (aborted.status !== 0 && ["rebase-merge", "rebase-apply"].some((name) => fs.existsSync(path.join(gitDir.stdout.trim(), name)))) return failed("Rebase failed and couldn't be aborted; resolve it in the checkout", aborted);
          return failed("Couldn't rebase onto the updated default branch (possible conflicts). The local commit is preserved; nothing was pushed", rebased);
        }
        return { rebasedOnto: tip };
      }
      // A crash after rebase but before saving the new base must still invalidate the old checks.
      const head = await git(["rev-parse", "HEAD"]);
      if (head.status !== 0) return failed("Couldn't read the task commit", head);
      if (work.baseSha && work.baseSha !== tip && head.stdout.trim() !== tip) return { rebasedOnto: tip };
      const pushed = await git(["push", "origin", `HEAD:refs/heads/${branch}`]);
      if (pushed.status === 0) return null;
      previousPush = pushed;
      previousTip = tip;
    }
    return failed(`Couldn't push to ${branch}`, previousPush!);
  });
}

function readNoteView(task: Task, taskDate: string): ReturnType<AutoDeps["noteView"]> {
  const notePath = resolveTaskNotePath(task, taskDate);
  try {
    const file = getStorage().read(notePath);
    const view = file && Array.isArray(file.content) ? readTaskNoteWithMigration(file.content) : null;
    return { view, markdown: readTaskNoteMarkdown(notePath), notePath };
  } catch (error) {
    console.warn("[storyboard-auto] couldn't read the task note", error instanceof Error ? error.message : error);
    return { view: null, markdown: null, notePath };
  }
}

/** The real implementations behind auto mode, with any test overrides from `deps`. */
export function autoDeps(deps: OrchestratorDeps, notesDir: string): AutoDeps {
  const heavy = deps.activeHeavyJobs ?? activeHeavyJobCount;
  return {
    dispatch: (input, options) => {
      const canStart = currentOrchestrationAuthorisation();
      // Service authority lasts only while its request socket remains open.
      return deps.dispatch(input, canStart ? { ...options, defer: false, canStart } : options);
    },
    findTask: deps.findTask,
    noteView: readNoteView,
    runStatus: (taskId, runId) => getTaskAgentRuns(taskId, notesDir).runs.find((run) => run.runId === runId)?.status,
    runError: (runId) => readAgentRun(runId)?.status.error,
    taskRuns: (taskId) => getTaskAgentRuns(taskId, notesDir).runs.map((run) => ({ runId: run.runId, role: run.role, status: run.status, startedAt: run.startedAt })),
    runWork: (runId) => {
      const spec = readAgentRun(runId)?.spec;
      if (!spec?.cwd) return null;
      return { cwd: spec.cwd, ...(spec.worktree ? { worktree: spec.worktree } : {}), ...(spec.baseSha ? { baseSha: spec.baseSha } : {}) };
    },
    prepareTaskQa: deps.prepareTaskQa ?? prepareTaskQaRun,
    qaResult: async (qaRunId) => {
      const run = (await qaRunsWithRecovery(notesDir)).find((item) => item.id === qaRunId);
      if (!run) return null;
      return { finished: run.state === "finished", status: run.receipt?.status ?? null, failureCategory: run.receipt ? qaFailureCategory(run.receipt) : undefined, hasVideo: run.receipt?.artifacts.some((artifact) => artifact.kind === "video" && artifactPath(run.id, artifact.file, notesDir) !== null), madeModelDecision: run.receipt ? qaMadeModelDecision(run.receipt) : undefined, bugs: qaBugCount(run), failing: jevFailingGoals(run) };
    },
    activeHeavyJobs: heavy,
    activeQaJobs: deps.activeQaJobs ?? activeQaJobCount,
    setNoteStatus: async (task, taskDate, status) => {
      await updateTaskNoteSections({ taskId: task.id, date: taskDate }, { op: "set_status", status });
      if (status !== "done") return;
      await updateWorkflow(task.id, undefined, (state) => {
        if (state.status === "complete") return;
        state.status = "complete";
        return "Task completed without a PR";
      }, notesDir);
      if (!await setTaskCompletion(task.id, true, taskDate)) throw new Error("The task no longer exists.");
    },
    chooseCheckout: async (task, taskDate, cwd, ownRunIds) => {
      const signals = await (deps.inspectCheckout ?? defaultInspectCheckout)(cwd, ownRunIds, taskBranchName(task));
      const noteBody = (deps.readPlanNote ?? defaultReadPlanNote)(task, taskDate);
      const borrowBlocked = signals.borrowBlocked ?? null;
      return { ...chooseCheckoutMode({ ...signals, borrowBlocked }, taskRiskReason(task, noteBody)), decidedAt: new Date().toISOString() };
    },
    checkoutWriters,
    refreshCheckout: refreshSharedCheckout,
    enterBranch: async (record, task) => {
      if (!record.repo?.cwd) throw new Error("No checkout to run in.");
      return enterTaskBranch(record.repo.cwd, taskBranchName(task));
    },
    leaveBranch: async (record, task) => record.repo?.cwd ? leaveTaskBranch(record.repo.cwd, taskBranchName(task)) : null,
    cancelRun: (runId) => cancelQuietly(runId, deps),
    detectUi: async ({ markdown, work }) => detectUiChange({ changedFiles: work ? await changedFiles(work) : null, planPaths: planPaths(markdown) }),
    pickTier: async ({ record, phase, work }) => {
      const settings = record.tiers ?? readModelTiers(notesDir);
      const diff = work && (phase === "verify" || phase === "fix") ? await diffStats(work) : null;
      const picked = pickAutoTier({ settings, phase, attempt: record.auto?.tierAttempt ?? record.auto?.attempt ?? 0, round: record.auto?.round ?? 0, diff, findings: record.auto?.findings?.length });
      // No reason means the step's saved tier: leave it to the normal per-step choice.
      return picked.reason ? picked : {};
    },
    resolvePreview: async ({ record, cwd }) => ensurePreview({ taskId: record.taskId, repoName: record.repo?.name, cwd }),
    stopPreview: (taskId) => stopPreview(taskId),
    cleanupWork: async (taskId) => {
      const { cleanupFinishedAutoWork } = await import("./cleanup-work");
      try { await cleanupFinishedAutoWork(taskId, notesDir); }
      catch (error) { console.warn("[storyboard-cleanup] kept the worktree (flagged on the task); the startup sweep and worktree_cleanup retry", error); }
    },
    transitionJira: async (key, stage) => {
      const { applyJiraStageTransition } = await import("../jira/stage-transition");
      await applyJiraStageTransition(key, stage);
    },
    workChanged: async (work) => { const files = await changedFiles(work); return files ? files.length > 0 : null; },
    uncommittedFiles,
    workFingerprint: async (work) => {
      try { return await worktreeFingerprint(work.worktree?.path ?? work.cwd); } catch { return null; }
    },
    runConversation: (runId) => readAgentRun(runId)?.status.conversationId,
    publishToDefault: (work, task) => publishWorkToDefaultBranch(work, task),
    restoreWork: async (work) => {
      const treePath = work.worktree?.path ?? work.cwd;
      if (fs.existsSync(treePath)) return "present";
      const { worktree } = work;
      if (!worktree?.branch) return "gone";
      // The folder was cleaned up but the branch (and its commits) survive: check it out again at the same path.
      const branch = await runGitRepoAsync(worktree.repoRoot, ["show-ref", "--verify", "--quiet", `refs/heads/${worktree.branch}`]);
      if (branch.status === 1) return "gone";
      if (branch.status !== 0) throw new StoryboardError(branch.stderr.trim() || "Could not check the saved branch.", 409);
      const pruned = await runGitRepoAsync(worktree.repoRoot, ["worktree", "prune"]);
      if (pruned.status !== 0) throw new StoryboardError(pruned.stderr.trim() || "Could not prune the missing checkout.", 409);
      const added = await runGitRepoAsync(worktree.repoRoot, ["worktree", "add", "--", worktree.path, worktree.branch]);
      if (added.status !== 0) throw new StoryboardError(added.stderr.trim() || "Could not restore the saved checkout.", 409);
      return "restored";
    },
    ...deps.auto,
  };
}

/** The card's "UI change" toggle. `ui: null` goes back to what DevHub detects. */
export async function setOrchestrationUi(input: OrchestrateUiInput, notesDir = getNotesDir()): Promise<OrchestrationRecord> {
  const record = readOrchestration(input.taskId, notesDir);
  if (!record) throw new StoryboardError("That task is not on auto.", 404);
  if (!record.auto) throw new StoryboardError("This task was started before auto mode. Retry it on auto first.", 409);
  return setUiOverride(input.taskId, input.ui, notesDir);
}

/** Needs you → Retry (also the upgrade path for a task started before auto mode). */
export async function retryOrchestration(
  input: OrchestrateRetryInput,
  context: { origin: string },
  deps: OrchestratorDeps = defaultDeps,
  notesDir = getNotesDir(),
): Promise<OrchestrationReconcileResult> {
  if (!readOrchestration(input.taskId, notesDir)) throw new StoryboardError("That task is not on auto.", 404);
  await retryAuto(input.taskId, input.idempotencyKey, context.origin, notesDir, (record) => latestRunStatus(record, notesDir) === "done", input.guidance, (runId) => readAgentRun(runId)?.status.error);
  return reconcileOrchestration(input.taskId, deps, notesDir);
}

export async function decideOrchestrationPlan(input: OrchestratePlanDecisionInput, deps: OrchestratorDeps = defaultDeps, notesDir = getNotesDir()): Promise<OrchestrationReconcileResult> {
  const record = getOrchestration(input.taskId, notesDir);
  const task = await deps.findTask(input.taskId, record.taskDate);
  if (!task) throw new StoryboardError("That task is not in the active profile.", 404);
  if (task.done || task.abandonedAt) throw new StoryboardError("That task is closed. Reopen it before continuing.", 409);
  const auto = autoDeps(deps, notesDir);
  if (input.decision === "approve") {
    const view = auto.noteView(task, record.taskDate).view;
    if (!view) throw new StoryboardError("The plan note is unavailable. Restore it or request a revision before approving.", 409);
    if (view.questions.some((question) => !question.resolved)) throw new StoryboardError("Answer the open questions before continuing.", 409);
  }
  const decided = await decideAutoPlan(input, auto, notesDir);
  if (decided.status === "starting" && decided.auto) safeNoteStatus(auto, task, record.taskDate, columnForPhase(decided.auto.phase, decided.auto.createPr));
  return reconcileOrchestration(input.taskId, deps, notesDir);
}

export interface ResetResult {
  stoppedRuns: number;
  removedCheckouts: string[];
  keptCheckouts: string[];
  /** Things Reset cannot undo from here, such as a pushed branch or an open PR. */
  leftBehind: string[];
}

/**
 * Put a task back to To do: stop its runs, forget auto mode and set its note to To do.
 * The task, its note and its run history stay. With `discardWork` the agent checkouts and their
 * local `devhub/agent/*` branches go too; anything pushed or opened elsewhere is reported, not touched.
 */
export async function resetTaskToTodo(input: OrchestrateResetInput, deps: OrchestratorDeps = defaultDeps, notesDir = getNotesDir()): Promise<ResetResult> {
  return withOrchestrationWorkLock(input.taskId, notesDir, () => withOrchestrationMutationLock(input.taskId, notesDir, () => resetTaskToTodoOnce(input, deps, notesDir)));
}

async function resetTaskToTodoOnce(input: OrchestrateResetInput, deps: OrchestratorDeps, notesDir: string): Promise<ResetResult> {
  const record = readOrchestration(input.taskId, notesDir);
  const task = deps.resolveTask
    ? await deps.resolveTask(input.taskId)
    : await deps.findTask(input.taskId, record?.taskDate ?? new Date().toLocaleDateString("en-CA"));
  if (!task) throw new StoryboardError("That task is not in the active profile.", 404);
  if (isTaskOwnershipBlocked(task)) throw new StoryboardError("This task's ownership is pending or handed off and is read-only.", 409);
  if (task.done || task.abandonedAt) throw new StoryboardError("Reopen the task before resetting it.", 409);
  if (record) await mutateOrchestration(input.taskId, null, (current) => current ? { ...current, status: "paused-manual" } : null, notesDir);
  const taskRuns = getTaskAgentRuns(input.taskId, notesDir).runs;
  const runIds = [...new Set([...(record?.runIds ?? []), ...taskRuns.map((run) => run.runId)])];
  const result: ResetResult = { stoppedRuns: 0, removedCheckouts: [], keptCheckouts: [], leftBehind: [] };
  for (const runId of runIds) {
    if (deps.cancelRun) {
      const outcome = await cancelQuietly(runId, deps);
      if ("error" in outcome) throw new StoryboardError(`Could not reset: ${outcome.error}`, 409);
      if (outcome.outcome === "not-cancellable") throw new StoryboardError("A run is still active. Stop it before resetting.", 409);
      if (outcome.outcome !== "already-finished") result.stoppedRuns++;
    } else {
      const saved = readAgentRun(runId);
      const active = saved ? isActiveAgentRunState(saved.status.state) : taskRuns.some((run) => run.runId === runId && isActiveTaskAgentRunStatus(run.status));
      if (active) { await stopTaskAgentRun(runId); result.stoppedRuns++; }
    }
  }
  for (const qa of await qaRunsWithRecovery(notesDir)) {
    if (qa.taskId === input.taskId && qa.state === "running" && !cancelQaRun(qa.id)) {
      throw new StoryboardError("QA is still running in another DevHub process. Stop it before resetting.", 409);
    }
  }
  autoDeps(deps, notesDir).stopPreview(input.taskId);
  // Collect checkouts before the record goes: auto's pinned worktree plus every run's own.
  const trees = new Map<string, { repoRoot: string; branch?: string }>();
  const pinned = record?.auto?.work?.worktree;
  if (pinned) trees.set(pinned.path, { repoRoot: pinned.repoRoot, ...(pinned.branch ? { branch: pinned.branch } : {}) });
  for (const runId of runIds) {
    const worktree = readAgentRun(runId)?.spec.worktree;
    if (worktree) trees.set(worktree.path, { repoRoot: worktree.repoRoot, ...(worktree.branch ? { branch: worktree.branch } : {}) });
  }
  // A failed note write leaves the parked record available for another reset.
  await autoDeps(deps, notesDir).setNoteStatus(task, record?.taskDate ?? task.startDate, "todo");
  if (!input.discardWork) {
    result.keptCheckouts.push(...trees.keys());
    await deleteOrchestration(input.taskId, notesDir);
    return result;
  }
  for (const [treePath, { repoRoot, branch }] of trees) {
    const busy = listCapacityRuns().some((run) => {
      const cwd = run.spec.worktree?.path ?? run.spec.cwd;
      return cwd && (path.resolve(cwd) === path.resolve(treePath) || path.resolve(cwd).startsWith(path.resolve(treePath) + path.sep));
    });
    if (busy) { result.keptCheckouts.push(treePath); continue; }
    const listed = await runGitRepoAsync(repoRoot, ["worktree", "list", "--porcelain"]);
    const currentTree = listed.status === 0 ? parseWorktreeList(listed.stdout).find((tree) => path.resolve(tree.path) === path.resolve(treePath)) : null;
    // A saved path can be reused for someone else's branch after cleanup.
    if (!currentTree || currentTree.locked || currentTree.branch !== branch) { result.keptCheckouts.push(treePath); continue; }
    const removed = await removeWorktreeAt(repoRoot, treePath, true);
    if (!removed.ok) { result.keptCheckouts.push(treePath); continue; }
    result.removedCheckouts.push(treePath);
    // Only DevHub's own agent branches; a branch named by hand is the user's to delete.
    if (branch?.startsWith("devhub/agent/")) {
      const deleted = await runGitRepoAsync(repoRoot, ["branch", "-D", "--", branch]);
      if (deleted.status !== 0) result.keptCheckouts.push(`branch ${branch}`);
      else if ((await runGitRepoAsync(repoRoot, ["ls-remote", "--heads", "origin", branch])).stdout.trim()) result.leftBehind.push(`${branch} is still pushed to origin; delete it there and close any PR.`);
    }
  }
  await deleteOrchestration(input.taskId, notesDir);
  return result;
}

function prePrQaSource(record: OrchestrationRecord, key: string): string {
  return `before-pr:${record.auto?.cycleId ?? record.createdAt}:${key}`;
}

async function runPrePrQa(input: OrchestrateRerunInput, deps: OrchestratorDeps, notesDir: string): Promise<OrchestrationReconcileResult> {
  return withOrchestrationWorkLock(input.taskId, notesDir, async () => {
    const record = getOrchestration(input.taskId, notesDir);
    const auto = record.auto;
    const sourceRunId = prePrQaSource(record, input.idempotencyKey);
    if (listRuns(notesDir).some((run) => run.taskId === input.taskId && run.requestId === taskQaRequestId(input.taskId, sourceRunId))) return { orchestration: record };
    if (!auto?.work || auto.phase !== "draft-pr" || record.terminal || !["needs-you", "paused"].includes(record.status)) {
      throw new StoryboardError("QA before a PR needs an idle task with a pinned implementation checkout.", 409);
    }
    const runtime = autoDeps(deps, notesDir);
    const work = auto.work;
    const stillCurrent = async () => {
      const current = readOrchestration(input.taskId, notesDir);
      const currentAuto = current?.auto;
      if (!current || !currentAuto || current.terminal || current.status !== record.status || current.createdAt !== record.createdAt || currentAuto.phase !== "draft-pr" || currentAuto.cycleId !== auto.cycleId || currentAuto.feedbackKey !== auto.feedbackKey || currentAuto.round !== auto.round || currentAuto.attempt !== auto.attempt || JSON.stringify(currentAuto.work) !== JSON.stringify(work) || current.repo?.name !== record.repo?.name) return false;
      const task = await deps.findTask(input.taskId, current.taskDate);
      return Boolean(task && !task.done && !task.abandonedAt && !isTaskOwnershipBlocked(task) && !runtime.taskRuns?.(input.taskId).some((run) => isActiveTaskAgentRunStatus(run.status)));
    };
    if (!await stillCurrent()) throw new StoryboardError("The task or its checkout is no longer idle. Refresh before running QA.", 409);
    if (runtime.activeQaJobs() >= 1 || runtime.activeHeavyJobs() >= HEAVY_JOB_LIMIT) throw new StoryboardError("QA capacity is busy. Wait for the active work to finish.", 409);
    const task = await deps.findTask(input.taskId, record.taskDate);
    if (!task) throw new StoryboardError("That task is not in the active profile.", 404);
    const note = runtime.noteView(task, record.taskDate);
    const detected = await runtime.detectUi({ task, markdown: note.markdown, work });
    if (!(auto.ui?.override ?? detected.detected)) throw new StoryboardError("QA needs a task marked as a UI change.", 409);
    const scenario = buildTaskQaScenario({ task, noteMarkdown: note.markdown, targetUrl: "http://127.0.0.1/" }, listScenarios(notesDir));
    if ("reason" in scenario) throw new StoryboardError(scenario.reason, 409);
    const hadPreview = listPreviews().some((preview) => preview.taskId === input.taskId && preview.ready);
    const target = await runtime.resolvePreview({ record, task, markdown: note.markdown, cwd: work.worktree?.path ?? work.cwd });
    if (!target.url) throw new StoryboardError(`QA skipped: ${target.reason}`, 409);
    const releasePreview = leaseManagedPreviewForTask(input.taskId, target.url);
    if (!releasePreview) {
      if (!hadPreview && listPreviews().some((preview) => preview.taskId === input.taskId && preview.url === target.url)) stopPreview(input.taskId);
      throw new StoryboardError("QA needs a running DevHub-managed preview for this task.", 409);
    }
    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      if (!hadPreview && listPreviews().some((preview) => preview.taskId === input.taskId && preview.url === target.url)) stopPreview(input.taskId);
      releasePreview();
    };
    let prepared: TaskQaPreparation | undefined;
    try {
      const result = await withOrchestrationMutationLock(input.taskId, notesDir, async () => {
        if (!await stillCurrent()) throw new StoryboardError("The task or its checkout changed before QA started.", 409);
        const latestTask = await deps.findTask(input.taskId, record.taskDate);
        if (!latestTask) throw new StoryboardError("That task is not in the active profile.", 404);
        prepared = await runtime.prepareTaskQa({ task: latestTask, noteMarkdown: runtime.noteView(latestTask, record.taskDate).markdown, targetUrl: target.url!, sourceRunId, shouldContinue: stillCurrent }, notesDir);
        if (prepared.skipped) throw new StoryboardError(prepared.reason, 409);
        if (!prepared.execute) return { orchestration: getOrchestration(input.taskId, notesDir) };
        const mutation = await mutateOrchestration(input.taskId, null, (current) => {
          if (!current?.auto) return null;
          current.auto.preview = { state: "started", url: target.url!, reason: target.reason };
          return current;
        }, notesDir);
        const execute = prepared.execute;
        return { orchestration: mutation.record, execute: async () => { try { await execute(); } finally { cleanup(); } } };
      });
      if (!result.execute) cleanup();
      return result;
    } catch (error) {
      if (prepared && !prepared.skipped && prepared.execute) {
        cancelQaRun(prepared.run.id);
        try { await prepared.execute(); } catch (cleanupError) { cleanup(); throw new AggregateError([error, cleanupError], "QA could not start or clean up its reservation.", { cause: cleanupError }); }
      }
      cleanup();
      throw error;
    }
  });
}

/** Re-run the review or Jev QA, then let auto mode pick the new attempt up straight away. */
export async function rerunOrchestrationStep(input: OrchestrateRerunInput, deps: OrchestratorDeps = defaultDeps, notesDir = getNotesDir()): Promise<OrchestrationReconcileResult> {
  const record = getOrchestration(input.taskId, notesDir);
  const task = await deps.findTask(input.taskId, record.taskDate);
  if (!task) throw new StoryboardError("That task is not in the active profile.", 404);
  if (task.done || task.abandonedAt) throw new StoryboardError("Reopen the task before re-running verification.", 409);
  if (isTaskOwnershipBlocked(task)) throw new StoryboardError("This task's ownership is pending or handed off and is read-only.", 409);
  if (input.step === "qa" && record.auto) {
    const requestId = taskQaRequestId(input.taskId, prePrQaSource(record, input.idempotencyKey));
    if (listRuns(notesDir).some((run) => run.taskId === input.taskId && run.requestId === requestId)) return { orchestration: record };
    if (record.auto.phase === "draft-pr") return runPrePrQa(input, deps, notesDir);
  }
  // A closed-out batch member has no claim left to run under; reopening it only strands the task on "On auto".
  if (record.batchId && (await import("../orchestration-batches/child-adapter")).batchClosedOutChild(record)) {
    throw new StoryboardError("The batch that ran this task has finished, so its review and QA can't re-run. Start a new run to verify it again.", 409);
  }
  await rerunVerification(input.taskId, input.step, input.idempotencyKey, notesDir);
  return reconcileOrchestration(input.taskId, deps, notesDir);
}

/** Reply to an open question with a question: log it in the note, then run the step again with it as guidance. */
export async function askBackOrchestration(input: OrchestrateAskBackInput, deps: OrchestratorDeps = defaultDeps, notesDir = getNotesDir()): Promise<OrchestrationReconcileResult> {
  const record = await askBackAuto(input.taskId, input.text, input.idempotencyKey, notesDir);
  try {
    await updateTaskNoteSections({ taskId: input.taskId, date: record.taskDate }, { op: "append_log", message: `the user asked back: ${input.text.slice(0, 500)}` });
  } catch (error) {
    // The run still gets his words; the log line is a convenience.
    console.warn("[storyboard] couldn't log the ask-back", error instanceof Error ? error.message : error);
  }
  return reconcileOrchestration(input.taskId, deps, notesDir);
}
