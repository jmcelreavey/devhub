import { activeTaskProfile } from "../../domains/tasks/profile-request";
import { randomUUID } from "node:crypto";
import { AGENT_ADMISSION_BUSY } from "../agent-runs/claims";
import { CLEAN_CHECKOUT_WAIT, type EnterTaskBranch } from "../agent-runs/task-branch";
import { unresolvedTaskQuestions } from "../../domains/tasks/implement-ready";
import path from "node:path";
import { AgentDispatchError, type AgentDispatchInput } from "../agent-runs/dispatch";
import { PluginBusyError } from "../plugins/lock";
import { feedbackPushRules } from "../../domains/tasks/feedback-prompt";
import { isTaskOwnershipBlocked } from "../../../../../packages/shared/tasks/types.ts";
import { taskQaSources } from "../../../../../packages/shared/task-note/qa-scenario.ts";
import type { AgentRun } from "../agent-runs/store";
import { qaErrorDetails, type TaskQaInput, type TaskQaPreparation } from "../qa/service";
import { buildAutoDraftPrPrompt, buildAutoFixPrompt, buildAutoImplementPrompt, buildAutoNativeQaPrompt, buildAutoPlanPrompt } from "../../domains/tasks/auto-prompts";
import { buildImplementReviewPrompt } from "../../domains/tasks/implement-review-prompt";
import type { TaskAgentRunStatus } from "../../../../../packages/shared/tasks/agent-runs";
import type { Task } from "../../../../../packages/shared/tasks/types";
import type { TaskNoteStatus } from "../../../../../packages/shared/task-note/meta.ts";
import type { TaskNoteView } from "../../../../../packages/shared/task-note/sections.ts";
import type { ModelTier } from "../../../../../packages/shared/ui-lib/storyboard/model-tiers-shared";
import { applyLaunchCheckout, autoLaunchPrompt, autoStepChoice, autoTierDispatch } from "../../../../../packages/shared/ui-lib/storyboard/launch-options";
import { isCheckoutContention, tierStepForPhase } from "../../../../../packages/shared/ui-lib/storyboard/auto-tiers";
import { StoryboardError } from "./errors";
import { columnForPhase, stepForPhase } from "../../../../../packages/shared/ui-lib/storyboard/auto-phase";
import { AUTO_PHASE_LABEL } from "../../../../../packages/shared/ui-lib/storyboard/orchestration";
import { assertOrchestrationAuthorised, mutateOrchestration, readOrchestration, withOrchestrationMutationLock, withOrchestrationWorkLock } from "./orchestration-store";
import type { AutoPhase, AutoRun, AutoState, AutoWaiting, OrchestrationCheckoutChoice, OrchestrationRecord } from "../../../../../packages/shared/ui-lib/storyboard/types";
import type { UiDetection } from "./ui-detect";

/**
 * Auto mode (M1): once the user starts a task on auto it advances on its own:
 *
 *   plan → (no open questions) before-video → implement → optional PR
 *        → review (the reviewer fixes what it finds) → Jev QA
 *        → fix QA failures (at most `maxRounds`) → Ready for review
 *
 * The review runs on the review model and repairs its own findings in the same
 * run; nothing it finds goes back to the implementer. Findings it can't fix stop
 * at Needs you. It also stops at Needs you on open questions, a failed run, or QA
 * bugs left after the last fix round, and carries on when the questions are
 * answered (the next poll sees them resolved) or the user presses Retry.
 *
 * The state machine lives in the orchestration record (`record.auto`), and
 * every transition is a compare-and-set under the record's lock, so a second
 * poller, a double click or an app restart never skips or repeats a step.
 * Dispatch request IDs are derived from phase, round and attempt, so a
 * dispatch whose result was lost (crash between dispatch and write) returns
 * the same run on the next tick instead of starting a second one.
 */

export const AUTO_MAX_ROUNDS = 2;
export const HEAVY_JOB_LIMIT = 2;
// Saved texts of capacity refusals. A full pool is a wait for a slot, never a decision for the owner.
const capacityMessages = () => ["The shared heavy-job pool is full", "capacity is full", "QA capacity is busy", "already active at the configured capacity", AGENT_ADMISSION_BUSY, "Plugin settings are busy", "The board is busy with another change"];
export const isCapacityMessage = (text: string | undefined) => !!text && capacityMessages().some((message) => text.includes(message));
/** A refused start that only needs a free slot. Queue it and let the next tick retry. */
export function isCapacityWait(error: unknown): boolean {
  if (error instanceof AgentDispatchError && error.code === "capacity") return true;
  if (error instanceof PluginBusyError) return true;
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  return isCapacityMessage(message) || /capacity|already running|too many/i.test(message);
}

export { AUTO_PHASE_LABEL, columnForPhase, stepForPhase };

/** Agent phases have a run of their own; baseline and verify are driven from here. */
const AGENT_PHASES: AutoPhase[] = ["plan", "implement", "draft-pr", "fix"];

export function newAutoState(origin: string, pauseAfterPlan?: boolean, createPr = false): AutoState {
  return { cycleId: randomUUID(), createPr, ...(pauseAfterPlan !== undefined ? { pauseAfterPlan } : {}), phase: "plan", round: 0, maxRounds: AUTO_MAX_ROUNDS, attempt: 0, origin, runs: [] };
}

export interface AutoQaResult {
  finished: boolean;
  status: "passed" | "failed" | "blocked" | "cancelled" | null;
  failureCategory?: string;
  hasVideo?: boolean;
  madeModelDecision?: boolean;
  bugs: number;
  /** Failed goals and runner errors, for the fix prompt. */
  failing: string[];
}

export interface AutoTierPick {
  tier?: ModelTier;
  reason?: string;
}

export interface RebasedPublication {
  rebasedOnto: string;
}

export interface AutoDeps {
  /** Batch policy gates wrap the same child engine; single-task records retain their stored ordering. */
  beforeStep?: (record: OrchestrationRecord) => Promise<boolean>;
  beforeReview?: (record: OrchestrationRecord) => Promise<boolean>;
  reviewResult?: (record: OrchestrationRecord, runId: string) => Promise<string[]>;
  finishVerification?: (record: OrchestrationRecord) => Promise<"ready" | "publication" | "wait">;
  dispatch: (input: AgentDispatchInput, options?: { defer?: boolean }) => Promise<AgentRun>;
  findTask: (taskId: string, taskDate: string) => Promise<Task | null>;
  noteView: (task: Task, taskDate: string) => { view: TaskNoteView | null; markdown: string | null; notePath: string };
  runStatus: (taskId: string, runId: string) => TaskAgentRunStatus | undefined;
  runError?: (runId: string) => string | undefined;
  /** The task's agent runs, so a run the user started or resumed outside auto mode (Paseo, a follow-up) can be adopted. */
  taskRuns?: (taskId: string) => Array<{ runId: string; role?: string; status: TaskAgentRunStatus; startedAt: string }>;
  /** Where a finished run did its work (its worktree, or the checkout). */
  runWork: (runId: string) => AutoState["work"] | null;
  prepareTaskQa: (input: TaskQaInput, notesDir: string) => TaskQaPreparation | Promise<TaskQaPreparation>;
  qaResult: (qaRunId: string) => Promise<AutoQaResult | null>;
  activeHeavyJobs: () => number;
  activeQaJobs: () => number;
  setNoteStatus: (task: Task, taskDate: string, status: TaskNoteStatus) => void | Promise<void>;
  /** Checkout vs worktree for the implementation run. */
  chooseCheckout: (task: Task, taskDate: string, cwd: string, ownRunIds: readonly string[], buildForPr?: boolean) => Promise<OrchestrationCheckoutChoice>;
  /** Other runs writing in this shared checkout; Build waits while there are any. */
  checkoutWriters?: (cwd: string, ownRunIds: readonly string[]) => number;
  /** Fast-forward the shared checkout to latest main without touching local work; says what happened. */
  refreshCheckout?: (cwd: string) => Promise<string>;
  /** Put the shared checkout on this task's branch, or say why it has to wait (not clean, not on main). */
  enterBranch?: (record: OrchestrationRecord, task: Task) => Promise<EnterTaskBranch>;
  /** Hand the shared checkout back on main, leaving the branch for its PR. Returns why it couldn't, or null. */
  leaveBranch?: (record: OrchestrationRecord, task: Task) => Promise<string | null>;
  /** Cancel a run that landed after the user switched to Manual. */
  cancelRun: (runId: string) => Promise<unknown>;
  /** Is this a UI change? (item: UI detection) */
  detectUi: (input: { task: Task; markdown: string | null; work?: AutoState["work"] }) => Promise<UiDetection>;
  /** The tier a phase runs on, and why when it differs from the step's saved tier. */
  pickTier: (input: { record: OrchestrationRecord; phase: AutoPhase; work?: AutoState["work"] }) => Promise<AutoTierPick>;
  /** A URL for Jev, starting the repo's preview when its config allows; null skips Jev with the reason. */
  resolvePreview: (input: { record: OrchestrationRecord; task: Task; markdown: string | null; cwd?: string }) => Promise<PreviewTarget>;
  stopPreview: (taskId: string) => void;
  /** Release disposable checkout/builds only after PR review and QA finish. */
  cleanupWork?: (taskId: string) => Promise<void>;
  /** Move a standalone task's Jira ticket when Auto reaches a workflow stage. Batches keep their own path. */
  transitionJira?: (key: string, stage: "kickoff" | "publication") => Promise<void>;
  /** Did the implementation change any files (commits or working tree) since its base? Null when git can't say. A report-only task changes none. */
  workChanged?: (work: NonNullable<AutoState["work"]>) => Promise<boolean | null>;
  /** Files changed but not committed in the work. Null when git can't say. */
  uncommittedFiles?: (work: NonNullable<AutoState["work"]>) => Promise<string[] | null>;
  /** Content fingerprint of the work (HEAD, diffs and untracked files). Null when git can't say. */
  workFingerprint?: (work: NonNullable<AutoState["work"]>) => Promise<string | null>;
  /** The Paseo chat a finished run used, so the step's next run can continue it. */
  runConversation?: (runId: string) => string | undefined;
  /** Null means published; a new base requires fresh review/QA; a string explains a failure. */
  publishToDefault?: (work: NonNullable<AutoState["work"]>, task: Task) => Promise<string | RebasedPublication | null>;
  /** The pinned checkout may have been cleaned up since. Put it back from its branch when it can be. */
  restoreWork?: (work: NonNullable<AutoState["work"]>) => Promise<"present" | "restored" | "gone">;
}

const LIVE_STATUSES: TaskAgentRunStatus[] = ["queued", "running"];
const QUEUED_REASON = "Queued: two heavy jobs (agents or QA) are already running.";
const PASEO_RETRY_REASON = "Couldn't reach Paseo just now. Trying again.";
const PASEO_RETRY_MS = 3 * 60_000;
const NO_CODE_CHANGED = "No code changed";
const CHECKOUT_QUEUED_REASON = "Queued: another agent is working in this checkout. Build starts when it finishes.";
const QA_QUEUED_REASON = "Queued: another QA run owns the browser.";

function isAdvancing(record: OrchestrationRecord | null): record is OrchestrationRecord & { auto: AutoState } {
  return Boolean(record?.auto) && !record!.terminal && !["paused-manual", "stopped", "ready-for-review", "pr-created"].includes(record!.status);
}

function currentRun(auto: AutoState): AutoRun | undefined {
  return auto.runs.filter((run) => run.feedbackKey === auto.feedbackKey && run.phase === auto.phase && run.round === auto.round && run.attempt === auto.attempt).at(-1);
}

export function retryTierAttempt(auto: AutoState, runError?: (runId: string) => string | undefined): number {
  const waiting = auto.waiting;
  const lastRun = currentRun(auto);
  const checkoutContention = (waiting?.kind === "failure" || waiting?.kind === "queued")
    && (isCheckoutContention(waiting.reason) || (lastRun ? isCheckoutContention(runError?.(lastRun.runId)) : false));
  return (auto.tierAttempt ?? auto.attempt) + (checkoutContention ? 0 : 1);
}

/** What tells this run from the same step's earlier ones in Paseo's list: its retry or fix round. */
function runLabel(auto: AutoState): string | undefined {
  if (auto.phase === "fix") return `fix round ${auto.round}${auto.attempt ? `, retry ${auto.attempt}` : ""}`;
  if (auto.phase === "draft-pr") return auto.attempt ? `opening PR, retry ${auto.attempt}` : "opening PR";
  return auto.attempt ? `retry ${auto.attempt}` : undefined;
}

function requestIdFor(taskId: string, auto: AutoState): string {
  return `storyboard-auto-${taskId}${auto.cycleId ? `-${auto.cycleId}` : ""}-${auto.phase}-r${auto.round}-a${auto.attempt}${auto.feedbackKey ? `-f${auto.feedbackKey}` : ""}`;
}

function openQuestions(view: TaskNoteView | null): number {
  return view ? unresolvedTaskQuestions(view.questions).length : 0;
}

function openBugs(view: TaskNoteView | null): Array<{ title: string; details?: string }> {
  return view?.bugs.filter((bug) => bug.status === "open") ?? [];
}

type Guard = (record: OrchestrationRecord & { auto: AutoState }) => boolean;

/** Compare-and-set: `guard` re-checks the state this decision was made on, under the lock. */
async function transition(
  taskId: string,
  guard: Guard,
  change: (record: OrchestrationRecord & { auto: AutoState }) => void,
  notesDir: string,
): Promise<boolean> {
  let applied = false;
  await mutateOrchestration(taskId, null, (current) => {
    if (!isAdvancing(current) || !guard(current)) return null;
    change(current);
    applied = true;
    return current;
  }, notesDir);
  return applied;
}

function samePhase(auto: AutoState): Guard {
  return (record) => record.auto.cycleId === auto.cycleId && record.auto.feedbackKey === auto.feedbackKey && record.auto.phase === auto.phase && record.auto.round === auto.round && record.auto.attempt === auto.attempt;
}

function wait(record: OrchestrationRecord & { auto: AutoState }, waiting: Omit<AutoWaiting, "at">): void {
  record.auto.waiting = { ...waiting, at: new Date().toISOString() };
  if (waiting.kind === "queued") {
    record.status = "starting";
    record.lastError = waiting.reason;
  } else {
    record.status = "needs-you";
    if (waiting.kind === "plan-approval") delete record.lastError;
    else record.lastError = waiting.reason;
  }
}

function enter(record: OrchestrationRecord & { auto: AutoState }, phase: AutoPhase, patch: Partial<AutoState> = {}, madeModelDecision?: boolean): void {
  if (phase !== record.auto.phase || (patch.round !== undefined && patch.round !== record.auto.round) || patch.attempt === 0) delete record.auto.tierAttempt;
  else if (record.auto.tierAttempt !== undefined && patch.attempt !== undefined && patch.tierAttempt === undefined) record.auto.tierAttempt += Math.max(0, patch.attempt - record.auto.attempt);
  // Only the transition that asks to continue a chat keeps it; any other move starts the next run fresh.
  if (patch.resumeRunId === undefined) delete record.auto.resumeRunId;
  Object.assign(record.auto, patch);
  record.auto.phase = phase;
  delete record.auto.waiting;
  record.executionStep = stepForPhase(phase);
  if (phase === "ready") {
    record.status = "ready-for-review";
    const verify = record.auto.verify;
    if (verify?.qaSkipped === NO_CODE_CHANGED && !verify.reviewDone) {
      record.lastError = "Auto mode finished. No code changed, so there is no PR, review or QA. The result is in the task note.";
      return;
    }
    const qa = verify?.qaSkipped ? `QA didn't run (${verify.qaSkipped.replace(/\.$/, "")})` : verify?.qaDone && verify.qaRunId ? verify.qaKind === "native" ? (verify.qaBugs ? `Native QA found ${verify.qaBugs} issue${verify.qaBugs === 1 ? "" : "s"}` : "Native QA passed") : madeModelDecision === false ? "Assertion-only QA passed; no model decision" : madeModelDecision === true ? "Model-assisted QA passed" : "QA passed; see the receipt" : "QA not recorded";
    // Say what actually happened: "passed" for a skipped QA, or a review nobody can see, sent people looking for evidence that wasn't there.
    record.lastError = `Auto mode finished. ${verify?.reviewDone ? "Review done" : "No review recorded"}; ${qa}. Check the work before you rely on it.`;
  } else {
    record.status = "starting";
    delete record.lastError;
  }
}

/**
 * The same step again on the same tier: an answered question or a missing commit is not a failure, so it neither
 * escalates the model nor starts over. The next run continues the chat of the run that stopped.
 */
function continueStep(auto: AutoState, phase: AutoPhase): Partial<AutoState> {
  const last = currentRun(auto);
  return { attempt: auto.attempt + 1, tierAttempt: auto.tierAttempt ?? auto.attempt, ...(last && last.phase === phase ? { resumeRunId: last.runId } : {}) };
}

const UNCOMMITTED_LINE = "The implement step ended with uncommitted changes, so the PR step has nothing to open.";

const CONTINUE_LINE = "This continues your earlier run of this step. Carry on from where you stopped without redoing finished work; the task note has any answers the user gave since. If this chat doesn't have that earlier work, do the step below from the start.";

export async function safeNoteStatus(deps: AutoDeps, task: Task, taskDate: string, status: TaskNoteStatus): Promise<void> {
  try {
    assertOrchestrationAuthorised();
    await deps.setNoteStatus(task, taskDate, status);
  } catch (error) {
    console.warn("[storyboard-auto] couldn't set the note status", error instanceof Error ? error.message : error);
  }
}

interface StepContext {
  record: OrchestrationRecord & { auto: AutoState };
  task: Task;
  deps: AutoDeps;
  notesDir: string;
  executes: Array<() => Promise<void>>;
}

/**
 * Park the task at `waiting`. Everything but a queue slot needs the user, so the card
 * also moves to Needs you in its note, as it does for the stops that already did
 * (questions, a failed run, the fix-round cap). Without that a failed start sat in
 * the column of the step before it, under a red bar.
 */
async function stop(ctx: StepContext, guard: Guard, waiting: Omit<AutoWaiting, "at">, also?: (record: OrchestrationRecord & { auto: AutoState }) => void): Promise<boolean> {
  const applied = await transition(ctx.record.taskId, guard, (current) => { also?.(current); wait(current, waiting); }, ctx.notesDir);
  if (applied && waiting.kind !== "queued") {
    await safeNoteStatus(ctx.deps, ctx.task, ctx.record.taskDate, "needs-you");
    await handBackCheckout(ctx);
    // A failed task gives back an opt-in worktree once its work is pushed; Resume restores it from the branch.
    if (waiting.kind === "failure" && ctx.deps.cleanupWork) ctx.executes.push(() => ctx.deps.cleanupWork!(ctx.record.taskId));
  }
  return applied;
}

/** PR and batch work borrows the repo's own checkout on a task branch, unless it already has a worktree. */
function borrowsCheckout(record: OrchestrationRecord & { auto: AutoState }): boolean {
  // Batch members used to stamp launchOptions.worktree and checkout.mode=worktree by default.
  // That saved flag is not an explicit pick; only an already-created worktree keeps isolation.
  return !record.auto.work?.worktree && (record.batchId ? true : record.checkout?.mode !== "worktree") && (!!record.batchId || record.auto.createPr !== false);
}

/** Batches ignore a saved worktree:true; that was the old default, not an owner opt-in. */
function checkoutLaunchOptions(record: OrchestrationRecord) {
  const options = record.launchOptions;
  if (!record.batchId || options?.worktree !== true) return options;
  const { worktree: _ignored, ...rest } = options;
  return rest;
}

/**
 * One writer per checkout. Queue behind another run there, or behind a checkout that isn't clean on main
 * (a capacity wait, never Needs you); otherwise put it on this task's branch. Returns the branch base to
 * dispatch from, or the step result when it has to wait.
 */
async function borrowCheckout(ctx: StepContext, cwd: string): Promise<{ baseSha: string } | { done: boolean } | { isolate: string }> {
  const { record, task, deps, notesDir } = ctx;
  const auto = record.auto;
  const queue = async (reason: string) => ({ done: auto.waiting?.kind === "queued" && auto.waiting.reason === reason ? false : await transition(record.taskId, samePhase(auto), (current) => wait(current, { kind: "queued", reason }), notesDir) });
  if (deps.checkoutWriters?.(cwd, record.runIds)) return queue(CHECKOUT_QUEUED_REASON);
  if (!deps.enterBranch) return { baseSha: "" };
  let entered: EnterTaskBranch;
  try { entered = await deps.enterBranch(record, task); }
  catch (error) {
    // A short-lived lock or full pool is a queue wait, not Needs you.
    if (isCapacityWait(error)) return queue(error instanceof Error ? error.message : String(error));
    return { done: await stop(ctx, samePhase(auto), { kind: "failure", reason: `Couldn't put the checkout on this task's branch: ${error instanceof Error ? error.message : String(error)}`.slice(0, 1000) }) };
  }
  if (entered.ok) return { baseSha: entered.baseSha };
  // Dirty, off-main, or otherwise unusable: isolate instead of waiting on John's checkout.
  if (entered.wait.startsWith(CLEAN_CHECKOUT_WAIT)) return { isolate: entered.wait };
  return queue(entered.wait);
}

/** The task stopped, finished or closed: give the checkout back on main so the next task can start. Never forces. */
async function handBackCheckout(ctx: StepContext): Promise<void> {
  const { record, task, deps, notesDir } = ctx;
  const cwd = record.repo?.cwd;
  if (!cwd || !deps.leaveBranch || !borrowsCheckout(record) || deps.checkoutWriters?.(cwd, [])) return;
  let problem: string | null;
  try { problem = await deps.leaveBranch(record, task); }
  catch (error) { problem = `The checkout stays on this task's branch: ${error instanceof Error ? error.message : String(error)}`; }
  if (!problem) return;
  await mutateOrchestration(record.taskId, null, (current) => {
    if (!current || current.lastError?.includes(problem!)) return null;
    current.lastError = `${current.lastError ? `${current.lastError} ` : ""}${problem}`.slice(0, 2000);
    return current;
  }, notesDir);
}

/** Why a task is no longer work in flight: ticked done, or abandoned (the board hides it too). */
function closedReason(task: Task): string | null {
  if (task.done) return "The task was ticked done, so auto mode stopped.";
  if (task.abandonedAt) return "The task was abandoned, so auto mode stopped.";
  return null;
}

/** Dispatch the agent run for the current phase (plan, implement, draft PR or fix). */
async function dispatchPhase(ctx: StepContext): Promise<boolean> {
  const { record, task, deps, notesDir } = ctx;
  const auto = record.auto;
  if (deps.activeHeavyJobs() >= HEAVY_JOB_LIMIT) {
    if (auto.waiting?.kind === "queued") return false;
    return transition(record.taskId, samePhase(auto), (current) => wait(current, { kind: "queued", reason: QUEUED_REASON }), notesDir);
  }
  const checkoutCwd = record.repo?.cwd;
  if (!checkoutCwd) {
    return stop(ctx, samePhase(auto), { kind: "failure", reason: "No checkout to run in. Answer the repo question first." });
  }
  const prompt = { origin: auto.origin, taskId: task.id, date: record.taskDate, repoName: record.repo?.name, jiraKey: task.jiraKey };
  const work = auto.work;
  const followUp = work ? { cwd: work.worktree ? work.worktree.path : work.cwd, worktree: false, inherit: { ...(work.worktree ? { worktree: work.worktree } : {}), ...(work.baseSha ? { baseSha: work.baseSha } : {}) } } : null;
  let request: Pick<AgentDispatchInput, "prompt" | "cwd" | "title" | "worktree" | "inherit"> & { action: string };
  let choice: OrchestrationCheckoutChoice | undefined;
  switch (auto.phase) {
    case "plan": {
      if (auto.feedbackBrief && followUp) {
        request = { action: "plan", prompt: buildAutoPlanPrompt({ ...prompt, createPr: auto.createPr, pauseAfterPlan: auto.pauseAfterPlan, cwd: followUp.cwd }), ...followUp, title: `Plan feedback for ${task.text}` };
        break;
      }
      // A retried or resumed plan; the first one is dispatched by Start on auto (orchestrator.ts).
      choice = applyLaunchCheckout(await deps.chooseCheckout(task, record.taskDate, checkoutCwd, record.runIds), checkoutLaunchOptions(record));
      const isolated = choice.mode === "worktree";
      request = { action: "plan", prompt: buildAutoPlanPrompt({ ...prompt, createPr: auto.createPr, pauseAfterPlan: auto.pauseAfterPlan, ...(isolated ? { isolated } : { cwd: checkoutCwd }) }), cwd: checkoutCwd, worktree: isolated, title: `Plan ${task.text}` };
      break;
    }
    case "implement": {
      if (auto.feedbackBrief && followUp) {
        request = { action: "implement", prompt: buildAutoFixPrompt({ ...prompt, createPr: auto.createPr !== false, pushToMain: auto.pushToMain, cwd: followUp.cwd, round: auto.round, maxRounds: auto.maxRounds, findings: auto.createPr === false ? [auto.feedbackBrief] : [auto.feedbackBrief, feedbackPushRules(work?.worktree?.branch)], branch: work?.worktree?.branch }), ...followUp, title: `Address feedback for ${task.text}` };
        break;
      }
      // An already-created worktree keeps this task's uncommitted work; don't open a second one or move mid-flight.
      if (work?.worktree && followUp) {
        request = { action: "implement", prompt: buildAutoImplementPrompt({ ...prompt, createPr: auto.createPr !== false, pushToMain: auto.pushToMain, ...(record.launchOptions?.skipPlan ? { skipPlan: true } : {}), cwd: followUp.cwd }), ...followUp, title: `Implement ${task.text}` };
        break;
      }
      // Build decides checkout vs worktree once per run; a retried Build keeps an explicit worktree pick.
      // Batch members used to persist worktree:true as the default — ignore that and re-choose the shared checkout.
      const staleBatchWorktree = !!record.batchId && record.checkout?.mode === "worktree";
      const decided = !staleBatchWorktree && auto.runs.some((entry) => entry.phase === "implement") ? record.checkout : undefined;
      const inspected = decided?.mode === "worktree" ? decided : applyLaunchCheckout(await deps.chooseCheckout(task, record.taskDate, checkoutCwd, record.runIds), checkoutLaunchOptions(record));
      if (decided?.mode === "checkout" && inspected.mode === "worktree") {
        return stop(ctx, samePhase(auto), { kind: "failure", reason: `Build cannot safely reuse its checkout: ${inspected.reason}. Resolve this before retrying, or switch to Manual.` });
      }
      choice = decided ?? inspected;
      if (choice.mode === "checkout" && deps.checkoutWriters?.(checkoutCwd, record.runIds)) {
        // Shared checkout: other writers' files are unknown, so Build runs after them, never beside them.
        if (auto.waiting?.kind === "queued" && auto.waiting.reason === CHECKOUT_QUEUED_REASON) return false;
        return transition(record.taskId, samePhase(auto), (current) => wait(current, { kind: "queued", reason: CHECKOUT_QUEUED_REASON }), notesDir);
      }
      if (choice.mode === "checkout" && !decided && auto.createPr === false && !record.batchId && deps.refreshCheckout) choice = { ...choice, reason: `${choice.reason}; ${await deps.refreshCheckout(checkoutCwd)}` };
      const isolated = choice.mode === "worktree";
      const previous = auto.runs.filter((entry) => entry.phase === "implement").at(-1);
      const previousWork = previous ? deps.runWork(previous.runId) : null;
      request = { action: "implement", ...(choice.mode === "checkout" && previousWork?.baseSha ? { inherit: { baseSha: previousWork.baseSha } } : {}), prompt: buildAutoImplementPrompt({ ...prompt, createPr: auto.createPr !== false, pushToMain: auto.pushToMain, ...(record.launchOptions?.skipPlan ? { skipPlan: true } : {}), ...(isolated ? {} : { cwd: checkoutCwd }) }), cwd: checkoutCwd, worktree: isolated, title: `Implement ${task.text}` };
      break;
    }
    case "draft-pr":
      request = { action: "create-pr", prompt: buildAutoDraftPrPrompt({ ...prompt, cwd: followUp?.cwd ?? checkoutCwd, branch: work?.worktree?.branch }), title: `Open PR ${task.text}`, ...(followUp ?? { cwd: checkoutCwd, worktree: false }) };
      break;
    case "fix":
      request = {
        action: "implement",
        prompt: buildAutoFixPrompt({ ...prompt, createPr: auto.createPr !== false, pushToMain: auto.pushToMain, cwd: followUp?.cwd ?? checkoutCwd, round: auto.round, maxRounds: auto.maxRounds, findings: auto.findings ?? [], branch: work?.worktree?.branch }),
        title: `Fix round ${auto.round} ${task.text}`,
        ...(followUp ?? { cwd: checkoutCwd, worktree: false }),
      };
      break;
    default:
      return false;
  }
  if (!request.worktree && !request.inherit?.worktree && (choice ? choice.mode === "checkout" : true) && borrowsCheckout(record)) {
    const borrowed = await borrowCheckout(ctx, request.cwd);
    if ("done" in borrowed) return borrowed.done;
    if ("isolate" in borrowed) {
      request.worktree = true;
      const isolated = { mode: "worktree" as const, reason: `isolated worktree because the main checkout isn't available (${borrowed.isolate})`, decidedAt: new Date().toISOString() };
      choice = isolated;
      request.inherit = request.inherit ? { ...request.inherit } : undefined;
      if (request.inherit) delete request.inherit.baseSha;
      if (request.inherit && !Object.keys(request.inherit).length) delete request.inherit;
    } else if (borrowed.baseSha && !request.inherit?.baseSha) {
      request.inherit = { ...(request.inherit ?? {}), baseSha: borrowed.baseSha };
    }
  }
  const step = tierStepForPhase(auto.phase);
  const override = autoStepChoice(record.launchOptions, step);
  const tier = override?.provider ? {} : await deps.pickTier({ record, phase: auto.phase, work });
  let run: AgentRun | null = null;
  let error: string | null = null;
  let capacity = false;
  // Continue the chat that stopped for an answer or a commit: it already has the task loaded. Dispatch falls back to
  // a fresh chat with this same full prompt when that chat is gone or on another provider.
  const resumeRunId = auto.resumeRunId && auto.runs.some((entry) => entry.runId === auto.resumeRunId && entry.phase === auto.phase) ? auto.resumeRunId : undefined;
  const resumeSessionId = resumeRunId ? deps.runConversation?.(resumeRunId) : undefined;
  const basePrompt = step === "plan" || step === "implement" ? autoLaunchPrompt(request.prompt, record.launchOptions, { origin: auto.origin, taskId: task.id, date: record.taskDate, profile: activeTaskProfile() }) : request.prompt;
  assertOrchestrationAuthorised();
  try {
    run = await deps.dispatch({
      requestId: requestIdFor(record.taskId, auto),
      provider: "",
      prompt: withRecoveryGuidance(resumeSessionId ? `${CONTINUE_LINE}\n\n${basePrompt}` : basePrompt, auto),
      ...(resumeSessionId ? { parentRunId: resumeRunId, resumeSessionId } : {}),
      cwd: request.cwd,
      title: request.title,
      worktree: request.worktree,
      ...(request.inherit ? { inherit: request.inherit } : {}),
      ...(tier.tier ? { tier: tier.tier } : {}),
      ...(tier.reason ? { tierReason: tier.reason } : {}),
      ...autoTierDispatch(record.tiers, step, tier, record.launchOptions),
      depth: 0,
      activity: { source: "interactive", action: request.action, taskId: task.id, taskDate: record.taskDate, ...(runLabel(auto) ? { label: runLabel(auto) } : {}), ...(record.repo?.name ? { repoName: record.repo.name } : {}) },
    }, { defer: true });
  } catch (caught) {
    if (!(caught instanceof AgentDispatchError)) console.error("[storyboard-auto] dispatch failed", caught);
    error = caught instanceof Error ? caught.message : String(caught);
    capacity = isCapacityWait(caught);
  }
  if (!run) {
    // A connection that dropped for a moment (Paseo busy with a chat the user stepped into) is not a failed step. Try again each
    // tick for a few minutes before calling it one, so the card never says Paseo is down while it is running.
    const unreachable = /Paseo/i.test(error ?? "") && /(set up|isn't running|didn't answer|could not connect|couldn't connect|unavailable)/i.test(error ?? "");
    const retryingSince = auto.waiting?.kind === "queued" && auto.waiting.reason === PASEO_RETRY_REASON ? Date.parse(auto.waiting.at) : Date.now();
    if (unreachable && Date.now() - retryingSince < PASEO_RETRY_MS) {
      const queued = await stop(ctx, samePhase(auto), { kind: "queued", reason: PASEO_RETRY_REASON });
      // Keep the first attempt's time so the clock runs across ticks.
      await transition(record.taskId, samePhase(auto), (current) => { if (current.auto.waiting?.reason === PASEO_RETRY_REASON) current.auto.waiting.at = new Date(retryingSince).toISOString(); }, notesDir);
      return queued;
    }
    return stop(ctx, samePhase(auto), capacity
      ? { kind: "queued", reason: QUEUED_REASON }
      : { kind: "failure", reason: `Couldn't start ${AUTO_PHASE_LABEL[auto.phase]}: ${error ?? "the run did not start."}` });
  }
  const runId = run.spec.id;
  const applied = await transition(record.taskId, (current) => samePhase(auto)(current) || current.auto.feedbackKey === auto.feedbackKey && current.auto.runs.some((entry) => entry.runId === runId), (current) => {
    if (!current.runIds.includes(runId)) current.runIds.push(runId);
    if (!current.auto.runs.some((entry) => entry.runId === runId)) {
      current.auto.runs.push({ runId, phase: auto.phase, round: auto.round, attempt: auto.attempt, ...(auto.feedbackKey ? { feedbackKey: auto.feedbackKey } : {}), ...(tier.tier ? { tier: tier.tier } : {}), ...(tier.reason ? { tierReason: tier.reason } : {}), at: new Date().toISOString() });
    }
    if (choice) current.checkout = choice;
    delete current.auto.waiting;
    delete current.auto.resumeRunId;
    current.status = "running";
    delete current.lastError;
  }, notesDir);
  if (!applied) {
    // the user switched to Manual while the dispatch was in flight: Manual wins, the run stops.
    const latest = readOrchestration(record.taskId, notesDir);
    if (latest?.status === "paused-manual") {
      await mutateOrchestration(record.taskId, null, (current) => {
        if (!current || current.runIds.includes(runId)) return null;
        current.runIds.push(runId);
        return current;
      }, notesDir);
      await deps.cancelRun(runId).catch(() => undefined);
    }
    return false;
  }
  await safeNoteStatus(deps, task, record.taskDate, columnForPhase(auto.phase, auto.createPr));
  return true;
}

/** The current agent phase's run finished: decide where auto mode goes next. */
async function afterRun(ctx: StepContext, run: AutoRun): Promise<boolean> {
  const { record, task, deps, notesDir } = ctx;
  const auto = record.auto;
  const note = deps.noteView(task, record.taskDate);
  const questions = openQuestions(note.view);
  if (questions > 0 && !record.planOnly) {
    // A plan with open questions is normal; the implementer reads the answers. A blocked implement or fix re-runs once they're answered.
    const next: AutoPhase = auto.phase === "plan" ? "baseline" : auto.phase;
    const applied = await transition(record.taskId, samePhase(auto), (current) => wait(current, {
      kind: "questions",
      reason: `${questions} open question${questions === 1 ? "" : "s"} in the note after ${AUTO_PHASE_LABEL[auto.phase]}. Answer ${questions === 1 ? "it" : "them"} and auto mode carries on.`,
      next,
    }), notesDir);
    if (applied) await safeNoteStatus(deps, task, record.taskDate, "needs-you");
    return applied;
  }
  switch (auto.phase) {
    case "plan":
      if (record.planOnly) {
        const work = deps.runWork(run.runId);
        return transition(record.taskId, samePhase(auto), (current) => enter(current, "verify", { attempt: 0, ...(work ? { work } : {}), verify: { qaSkipped: "Plan-only: code and runtime QA are outside this investigation." } }), notesDir);
      }
      if (auto.pauseAfterPlan) return awaitPlanApproval(ctx);
      return transition(record.taskId, samePhase(auto), (current) => enter(current, "baseline", { attempt: 0 }), notesDir);
    case "implement": {
      const work = deps.runWork(run.runId) ?? (record.repo?.cwd ? { cwd: record.repo.cwd } : undefined);
      // An investigation or report changes no files: a PR, a code review and QA would have nothing to look at, so it is done.
      if (!record.batchId && !auto.feedbackBrief && work && await deps.workChanged?.(work) === false) {
        if (openBugs(note.view).length || ["blocked", "needs-you"].includes(note.view?.meta?.status ?? "")) {
          return stop(ctx, samePhase(auto), { kind: "failure", reason: "The implementation left unresolved work in the task note. Resolve it before completing this task." });
        }
        return withOrchestrationMutationLock(record.taskId, notesDir, async () => {
          const latest = readOrchestration(record.taskId, notesDir);
          if (!isAdvancing(latest) || !samePhase(auto)(latest)) return false;
          // Persist completion before stopping the loop so a failed write can be retried on the next tick.
          assertOrchestrationAuthorised();
          await deps.setNoteStatus(task, record.taskDate, "done");
          const finished = await transition(record.taskId, samePhase(auto), (current) => { noteLateBaseline(current, note.markdown); enter(current, "ready", { attempt: 0, work, verify: { qaSkipped: NO_CODE_CHANGED } }); }, notesDir);
          if (finished) deps.stopPreview(record.taskId);
          return finished;
        });
      }
      const verifyWithoutPr = Boolean(auto.feedbackBrief) || auto.createPr === false;
      // The PR step can only publish commits. Implement runs have ended mid-build with everything uncommitted, and the
      // PR step then failed twice on "nothing committed" before a heavy-tier third try.
      const uncommitted = !verifyWithoutPr && !record.batchId && work && deps.uncommittedFiles ? await deps.uncommittedFiles(work) : null;
      if (uncommitted?.length) {
        const files = uncommitted.slice(0, 10).join(", ") + (uncommitted.length > 10 ? `, and ${uncommitted.length - 10} more` : "");
        const askedAlready = auto.recoveryGuidance?.phase === "implement" && auto.recoveryGuidance.attempt === auto.attempt && auto.recoveryGuidance.text.startsWith(UNCOMMITTED_LINE);
        if (askedAlready) return stop(ctx, samePhase(auto), { kind: "failure", reason: `${UNCOMMITTED_LINE} It was asked to commit once already. Commit or discard: ${files}`.slice(0, 1000) });
        return transition(record.taskId, samePhase(auto), (current) => {
          enter(current, "implement", continueStep(current.auto, "implement"));
          current.auto.recoveryGuidance = { text: `${UNCOMMITTED_LINE} Finish the implementation if it isn't finished, run its focused checks, then commit on the task branch, leaving out stray artifacts. Uncommitted: ${files}`.slice(0, 4500), phase: "implement", attempt: current.auto.attempt };
        }, notesDir);
      }
      return transition(record.taskId, samePhase(auto), (current) => { noteLateBaseline(current, note.markdown); enter(current, verifyWithoutPr ? "verify" : "draft-pr", { attempt: 0, ...(verifyWithoutPr ? { verify: {} } : {}), ...(work ? { work } : {}) }); }, notesDir);
    }
    case "draft-pr":
    case "fix":
      return transition(record.taskId, samePhase(auto), (current) => enter(current, "verify", { attempt: 0, verify: {} }), notesDir);
    default:
      return false;
  }
}

export interface PreviewTarget {
  url: string | null;
  /** "starting": DevHub is bringing the repo's preview up; check again next tick. */
  state: "url" | "started" | "starting" | "none";
  reason: string;
}

async function refreshUiDetection(ctx: StepContext, markdown: string | null, requireChangedFiles = false): Promise<{ ui: boolean; reason: string }> {
  const { record, task, deps, notesDir } = ctx;
  const auto = record.auto;
  const detected = await deps.detectUi({ task, markdown, work: auto.work });
  if (requireChangedFiles && detected.source !== "changes") return { ui: true, reason: "Current changed files could not establish whether QA is needed." };
  let target = { ui: true, reason: "UI classification changed while checking." };
  let stopPreview = false;
  await transition(record.taskId, (current) => {
    if (!samePhase(auto)(current)) return false;
    const prior = current.auto.ui;
    target = { ui: prior?.override ?? detected.detected, reason: prior?.override === false ? "Marked not a UI change on the card." : detected.reason };
    stopPreview = !target.ui && !!current.auto.preview;
    return !prior || prior.detected !== detected.detected || prior.reason !== detected.reason || stopPreview;
  }, (current) => {
    current.auto.ui = { detected: detected.detected, reason: detected.reason, ...(current.auto.ui?.override !== undefined ? { override: current.auto.ui.override } : {}) };
    if (!target.ui) delete current.auto.preview;
  }, notesDir);
  if (stopPreview) deps.stopPreview(record.taskId);
  return target;
}

/** Is this a UI change, and can Jev reach it? Cached on the record; the card toggle overrides detection. */
async function uiAndPreview(ctx: StepContext, markdown: string | null): Promise<PreviewTarget & { ui: boolean }> {
  const { record, task, deps, notesDir } = ctx;
  const auto = record.auto;
  const target = await refreshUiDetection(ctx, markdown);
  if (!target.ui) return { ...target, url: null, state: "none" };
  assertOrchestrationAuthorised();
  const preview = await deps.resolvePreview({ record, task, markdown, cwd: auto.work ? (auto.work.worktree?.path ?? auto.work.cwd) : record.repo?.cwd });
  const prior = auto.preview;
  if (!prior || prior.state !== preview.state || prior.url !== (preview.url ?? undefined) || prior.reason !== preview.reason) {
    await transition(record.taskId, () => true, (current) => {
      current.auto.preview = { state: preview.state, ...(preview.url ? { url: preview.url } : {}), reason: preview.reason };
    }, notesDir);
  }
  return { ui: true, ...preview };
}

function skipNonUiQa(ctx: StepContext, reason: string, obsolete = false): Promise<boolean> {
  const auto = ctx.record.auto;
  return transition(ctx.record.taskId, (current) => samePhase(auto)(current)
    && (current.auto.ui?.override ?? current.auto.ui?.detected) === false
    && !!current.auto.verify?.reviewDone && current.auto.verify.reviewRunId === auto.verify?.reviewRunId
    && current.auto.verify.qaRunId === auto.verify?.qaRunId && current.auto.verify.qaKind === auto.verify?.qaKind
    && (!obsolete || current.auto.ui?.override === undefined && !current.auto.verify.qaBugs && !openBugs(ctx.deps.noteView(ctx.task, ctx.record.taskDate).view).length), (current) => {
    const verify = current.auto.verify ?? {};
    delete verify.qaRunId; delete verify.qaKind; delete verify.qaDone; delete verify.qaBugs;
    verify.qaSkipped = `QA skipped: not a UI change (${reason}).`;
    current.auto.verify = verify;
  }, ctx.notesDir);
}

/** An old heuristic may have started unnecessary QA. Keep live workers and actual findings intact. */
async function skipObsoleteQa(ctx: StepContext, markdown: string | null, hasFindings: boolean): Promise<boolean> {
  const ui = ctx.record.auto.ui;
  if (!readOrchestration(ctx.record.taskId, ctx.notesDir)?.auto?.verify?.reviewDone || !ui?.detected || ui.override !== undefined || hasFindings) return false;
  const target = await refreshUiDetection(ctx, markdown, true);
  return !target.ui && await skipNonUiQa(ctx, target.reason, true);
}

/** Start a Jev run (baseline or verify). Returns the run id, a skip reason, or null when it has to wait for a slot. */
async function startQa(ctx: StepContext, baseline: boolean, markdown: string | null, url: string): Promise<{ runId: string } | { skipped: string } | null> {
  const { record, task, deps, notesDir, executes } = ctx;
  if (deps.activeQaJobs() >= 1) {
    if (record.auto.waiting?.kind !== "queued") await transition(record.taskId, samePhase(record.auto), (current) => wait(current, { kind: "queued", reason: QA_QUEUED_REASON }), notesDir);
    return null;
  }
  if (deps.activeHeavyJobs() >= HEAVY_JOB_LIMIT) {
    if (record.auto.waiting?.kind !== "queued") await transition(record.taskId, samePhase(record.auto), (current) => wait(current, { kind: "queued", reason: QUEUED_REASON }), notesDir);
    return null;
  }
  let prepared: TaskQaPreparation;
  try {
    assertOrchestrationAuthorised();
    prepared = await deps.prepareTaskQa({
      task, noteMarkdown: markdown, targetUrl: url,
      sourceRunId: requestIdFor(record.taskId, record.auto),
      ...(baseline ? { baseline: true } : {}),
    }, notesDir);
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (isCapacityWait(error)) {
      if (record.auto.waiting?.kind !== "queued") await transition(record.taskId, samePhase(record.auto), (current) => wait(current, { kind: "queued", reason: QUEUED_REASON }), notesDir);
      return null;
    }
    if (/already active|owns this workspace/i.test(message)) {
      if (record.auto.waiting?.kind !== "queued" || record.auto.waiting.reason !== QA_QUEUED_REASON) await transition(record.taskId, samePhase(record.auto), (current) => wait(current, { kind: "queued", reason: QA_QUEUED_REASON }), notesDir);
      return null;
    }
    const { summary, ...diagnostic } = qaErrorDetails(error);
    const diagnosticId = randomUUID();
    const stage = baseline ? "baseline" : "verification";
    console.error("[qa] preparation failed", { diagnosticId, stage, ...diagnostic });
    return { skipped: `QA couldn't start during ${stage}: ${summary}. Check the QA scenario and notes access, then re-run QA. If it persists, report diagnostic ${diagnosticId}.` };
  }
  if (prepared.skipped) return { skipped: prepared.reason };
  if (prepared.execute) executes.push(prepared.execute);
  return { runId: prepared.run.id };
}


async function startNativeQa(ctx: StepContext, previewReason: string): Promise<boolean> {
  const { record, task, deps, notesDir } = ctx;
  const auto = record.auto;
  if (deps.activeQaJobs() >= 1 || deps.activeHeavyJobs() >= HEAVY_JOB_LIMIT) {
    const reason = deps.activeQaJobs() >= 1 ? QA_QUEUED_REASON : QUEUED_REASON;
    if (auto.waiting?.kind !== "queued" || auto.waiting.reason !== reason) await transition(record.taskId, samePhase(auto), (current) => wait(current, { kind: "queued", reason }), notesDir);
    return false;
  }
  const work = auto.work ?? (record.repo?.cwd ? { cwd: record.repo.cwd } : undefined);
  if (!work) {
    await transition(record.taskId, samePhase(auto), (current) => { current.auto.verify = { ...(current.auto.verify ?? {}), qaSkipped: "No checkout to run native QA." }; }, notesDir);
    return true;
  }
  const cwd = work.worktree?.path ?? work.cwd;
  let isolateWorktree = false;
  if (!work.worktree && borrowsCheckout(record)) {
    const borrowed = await borrowCheckout(ctx, cwd);
    if ("done" in borrowed) return borrowed.done;
    if ("isolate" in borrowed) isolateWorktree = true;
  }
  const override = autoStepChoice(record.launchOptions, "review");
  const tier = override?.provider ? {} : await deps.pickTier({ record, phase: "verify", work });
  let run: AgentRun | null = null;
  let error: string | null = null;
  let capacity = false;
  assertOrchestrationAuthorised();
  try {
    run = await deps.dispatch({
      requestId: `${requestIdFor(record.taskId, auto)}-qa`,
      provider: "",
      prompt: withRecoveryGuidance(buildAutoNativeQaPrompt({
        origin: auto.origin, taskId: task.id, date: record.taskDate, cwd,
        ...(record.repo?.name ? { repoName: record.repo.name } : {}), ...(task.jiraKey ? { jiraKey: task.jiraKey } : {}),
        previewReason,
      }), auto),
      cwd,
      worktree: isolateWorktree,
      inherit: { ...(work.worktree ? { worktree: work.worktree } : {}), ...(work.baseSha ? { baseSha: work.baseSha } : {}) },
      title: `QA ${task.text}`,
      ...(tier.tier ? { tier: tier.tier } : {}),
      ...(tier.reason ? { tierReason: tier.reason } : {}),
      ...autoTierDispatch(record.tiers, "review", tier, record.launchOptions),
      depth: 0,
      activity: { source: "interactive", action: "qa", taskId: task.id, taskDate: record.taskDate, ...(record.repo?.name ? { repoName: record.repo.name } : {}) },
    }, { defer: true });
  } catch (caught) {
    error = caught instanceof Error ? caught.message : String(caught);
    capacity = isCapacityWait(caught);
  }
  if (!run) {
    return stop(ctx, samePhase(auto), capacity
      ? { kind: "queued", reason: QUEUED_REASON }
      : { kind: "failure", reason: `Couldn't start native QA: ${error ?? "the run did not start."}` });
  }
  const runId = run.spec.id;
  const applied = await transition(record.taskId, samePhase(auto), (current) => {
    if (!current.runIds.includes(runId)) current.runIds.push(runId);
    if (!current.auto.runs.some((entry) => entry.runId === runId)) {
      current.auto.runs.push({ runId, phase: "verify", round: auto.round, attempt: auto.attempt, ...(auto.feedbackKey ? { feedbackKey: auto.feedbackKey } : {}), ...(tier.tier ? { tier: tier.tier } : {}), ...(tier.reason ? { tierReason: tier.reason } : {}), at: new Date().toISOString() });
    }
    current.auto.verify = { ...(current.auto.verify ?? {}), qaRunId: runId, qaKind: "native" };
    delete current.auto.waiting;
    current.status = "running";
    delete current.lastError;
  }, notesDir);
  if (!applied && readOrchestration(record.taskId, notesDir)?.status === "paused-manual") {
    await mutateOrchestration(record.taskId, null, (current) => {
      if (!current || current.runIds.includes(runId)) return null;
      current.runIds.push(runId);
      return current;
    }, notesDir);
    await deps.cancelRun(runId);
  }
  return applied;
}

function requiresBaseline(markdown: string | null): boolean {
  return markdown ? taskQaSources(markdown).baselineRequired : false;
}

function noteLateBaseline(record: OrchestrationRecord & { auto: AutoState }, markdown: string | null): void {
  if (!record.auto.baselineQaRunId && !record.auto.baselineIssue && requiresBaseline(markdown)) {
    record.auto.baselineIssue = "Before capture incomplete: Baseline was requested after implementation started. Capture it manually against the base checkout.";
  }
}

async function stepBaseline(ctx: StepContext): Promise<boolean> {
  const { record, task, deps, notesDir } = ctx;
  const auto = record.auto;
  const toImplement = async (issue?: string) => {
    const applied = await transition(record.taskId, samePhase(auto), (current) => {
      if (issue) current.auto.baselineIssue = `Before capture incomplete: ${issue.slice(0, 320)} Capture it manually against the base checkout.`;
      else delete current.auto.baselineIssue;
      enter(current, "implement", { attempt: 0 });
    }, notesDir);
    // The before video ran against the base checkout; verify starts its own preview in the task's checkout.
    if (applied) deps.stopPreview(record.taskId);
    return applied;
  };
  if (auto.baselineQaRunId) {
    const result = await deps.qaResult(auto.baselineQaRunId);
    if (result && !result.finished) return false;
    if (!result) return toImplement("The baseline QA run is missing.");
    if (!result.status) return toImplement("The baseline QA receipt is missing.");
    if (result.status === "blocked" || result.status === "cancelled") return toImplement(`QA ${result.status}: ${result.failureCategory || "The QA runner could not complete."} Check the QA receipt.`);
    if (!result.hasVideo) return toImplement("The QA receipt contains no accessible baseline video.");
    return toImplement();
  }
  const markdown = deps.noteView(task, record.taskDate).markdown;
  if (!requiresBaseline(markdown)) return toImplement();
  const target = await uiAndPreview(ctx, markdown);
  if (target.ui && target.state === "starting") return false;
  if (!target.ui) return toImplement(`Not detected as a UI change: ${target.reason}`);
  if (!target.url) return toImplement(`No preview: ${target.reason} Opt in to a DevHub-managed repo preview.`);
  const started = await startQa(ctx, true, markdown, target.url);
  if (!started) return false;
  if ("skipped" in started) return toImplement(started.skipped);
  return transition(record.taskId, samePhase(auto), (current) => {
    current.auto.baselineQaRunId = started.runId;
    delete current.auto.waiting;
    current.status = "running";
    current.lastError = "Recording the before video.";
  }, notesDir);
}

async function stepVerify(ctx: StepContext): Promise<boolean> {
  const { record, task, deps, notesDir } = ctx;
  const auto = record.auto;
  const verify = auto.verify ?? {};
  const markdown = deps.noteView(task, record.taskDate).markdown;
  if (!auto.baselineQaRunId && !auto.baselineIssue && requiresBaseline(markdown)) {
    return transition(record.taskId, samePhase(auto), (current) => noteLateBaseline(current, markdown), notesDir);
  }

  // 1. Code review run.
  if (!verify.reviewRunId) {
    // Retry after the review left findings: unchanged work would only get the same findings back (one task ran nine
    // ten-minute reviews in a row), so a fix round takes them. Changed work, or Re-run review, gets a fresh review.
    if (auto.findingsFingerprint && auto.findings?.length && !record.batchId && auto.work && deps.workFingerprint) {
      const now = await deps.workFingerprint(auto.work);
      if (now === auto.findingsFingerprint) {
        return transition(record.taskId, samePhase(auto), (current) => {
          const guidance = current.auto.recoveryGuidance;
          delete current.auto.findingsFingerprint;
          enter(current, "fix", { round: current.auto.round + 1, maxRounds: Math.max(current.auto.maxRounds, current.auto.round + 1), attempt: 0 });
          if (guidance?.phase === "verify") current.auto.recoveryGuidance = { ...guidance, phase: "fix", attempt: 0 };
        }, notesDir);
      }
    }
    if (deps.beforeReview && !await deps.beforeReview(record)) return false;
    if (deps.activeHeavyJobs() >= HEAVY_JOB_LIMIT) {
      if (auto.waiting?.kind === "queued") return false;
      return transition(record.taskId, samePhase(auto), (current) => wait(current, { kind: "queued", reason: QUEUED_REASON }), notesDir);
    }
    const work = auto.work ?? (record.repo?.cwd ? { cwd: record.repo.cwd } : undefined);
    if (!work) return stop(ctx, samePhase(auto), { kind: "failure", reason: "No checkout to review." });
    const cwd = work.worktree?.path ?? work.cwd;
    let isolateWorktree = false;
    if (!work.worktree && borrowsCheckout(record)) {
      const borrowed = await borrowCheckout(ctx, cwd);
      if ("done" in borrowed) return borrowed.done;
      if ("isolate" in borrowed) isolateWorktree = true;
    }
    const override = autoStepChoice(record.launchOptions, "review");
    const tier = override?.provider ? {} : await deps.pickTier({ record, phase: "verify", work });
    let run: AgentRun | null = null;
    let error: string | null = null;
    let capacity = false;
    assertOrchestrationAuthorised();
    try {
      run = await deps.dispatch({
        requestId: `${requestIdFor(record.taskId, auto)}-review`,
        provider: "",
        prompt: withRecoveryGuidance(buildImplementReviewPrompt({
          origin: auto.origin, taskId: task.id, date: record.taskDate, taskText: task.text, cwd,
          notePath: `pr-reviews/storyboard-${task.id.slice(0, 8)}-r0`,
          ...(record.repo?.name ? { repoName: record.repo.name } : {}), ...(task.jiraKey ? { jiraKey: task.jiraKey } : {}),
          ...(work.worktree?.branch ? { branch: work.worktree.branch } : {}),
          fix: auto.createPr === false ? "uncommitted" : "commit-push",
        }), auto),
        cwd,
        worktree: isolateWorktree,
        inherit: { ...(work.worktree ? { worktree: work.worktree } : {}), ...(work.baseSha ? { baseSha: work.baseSha } : {}) },
        title: `Review ${task.text}`,
        ...(tier.tier ? { tier: tier.tier } : {}),
        ...(tier.reason ? { tierReason: tier.reason } : {}),
        ...autoTierDispatch(record.tiers, "review", tier, record.launchOptions),
        depth: 0,
        activity: { source: "interactive", action: "review", taskId: task.id, taskDate: record.taskDate, ...(record.repo?.name ? { repoName: record.repo.name } : {}) },
      }, { defer: true });
    } catch (caught) {
      error = caught instanceof Error ? caught.message : String(caught);
      capacity = isCapacityWait(caught);
    }
    if (!run) {
      return stop(ctx, samePhase(auto), capacity
        ? { kind: "queued", reason: QUEUED_REASON }
        : { kind: "failure", reason: `Couldn't start the review: ${error ?? "the run did not start."}` });
    }
    const runId = run.spec.id;
    const applied = await transition(record.taskId, samePhase(auto), (current) => {
      if (!current.runIds.includes(runId)) current.runIds.push(runId);
      if (!current.auto.runs.some((entry) => entry.runId === runId)) {
        current.auto.runs.push({ runId, phase: "verify", round: auto.round, attempt: auto.attempt, ...(auto.feedbackKey ? { feedbackKey: auto.feedbackKey } : {}), ...(tier.tier ? { tier: tier.tier } : {}), ...(tier.reason ? { tierReason: tier.reason } : {}), at: new Date().toISOString() });
      }
      current.auto.verify = { ...(current.auto.verify ?? {}), reviewRunId: runId };
      delete current.auto.findingsFingerprint;
      delete current.auto.waiting;
      current.status = "running";
      delete current.lastError;
    }, notesDir);
    if (applied) await safeNoteStatus(deps, task, record.taskDate, columnForPhase("verify", auto.createPr));
    else if (readOrchestration(record.taskId, notesDir)?.status === "paused-manual") {
      await mutateOrchestration(record.taskId, null, (current) => {
        if (!current || current.runIds.includes(runId)) return null;
        current.runIds.push(runId);
        return current;
      }, notesDir);
      await deps.cancelRun(runId);
    }
    return applied;
  }

  let changed = false;
  if (!verify.reviewDone) {
    const status = deps.runStatus(record.taskId, verify.reviewRunId);
    if (status === "done") {
      const reviewFindings = deps.reviewResult ? await deps.reviewResult(record, verify.reviewRunId) : [];
      for (const bug of openBugs(deps.noteView(task, record.taskDate).view)) {
        const line = `${bug.title}${bug.details ? ` (${bug.details.slice(0, 200)})` : ""}`;
        if (!reviewFindings.includes(line)) reviewFindings.push(line);
      }
      changed = await transition(record.taskId, samePhase(auto), (current) => { current.auto.verify = { ...(current.auto.verify ?? {}), reviewDone: true, ...(reviewFindings.length ? { reviewFindings } : {}) }; }, notesDir);
    } else if (status && !LIVE_STATUSES.includes(status)) {
      const reviewError = deps.runError?.(verify.reviewRunId);
      return stop(ctx, samePhase(auto), { kind: "failure", reason: `The review run ${status}${reviewError ? `: ${reviewError.slice(0, 500)}` : ""}. Retry to run it again.` });
    }
  }

  // 2. QA, once the review (which may edit the code) is done. Web preview uses Jev; otherwise a native QA agent.
  if (!verify.qaRunId && !verify.qaSkipped && (verify.reviewDone || changed)) {
    const markdown = deps.noteView(task, record.taskDate).markdown;
    const target = await uiAndPreview(ctx, markdown);
    if (target.ui && target.state === "starting") return changed;
    if (!target.ui) {
      return await skipNonUiQa(ctx, target.reason) || changed;
    }
    if (!target.url) return await startNativeQa(ctx, target.reason) || changed;
    const started = await startQa(ctx, false, markdown, target.url);
    if (!started) return changed;
    return transition(record.taskId, samePhase(auto), (current) => {
      current.auto.verify = { ...(current.auto.verify ?? {}), ...("runId" in started ? { qaRunId: started.runId, qaKind: "preview" as const } : { qaSkipped: started.skipped }) };
      if (current.auto.waiting?.kind === "queued") delete current.auto.waiting;
      if (current.status === "starting") current.status = "running";
    }, notesDir) || changed;
  }
  let qaBugs = verify.qaBugs ?? 0;
  let qaFailing: string[] = [];
  let madeModelDecision: boolean | undefined;
  if (verify.qaRunId && verify.qaKind === "native") {
    const status = deps.runStatus(record.taskId, verify.qaRunId);
    if (status && !LIVE_STATUSES.includes(status) && await skipObsoleteQa(ctx, markdown, !!verify.qaBugs || openBugs(deps.noteView(task, record.taskDate).view).length > 0)) return true;
    if (status === "done") {
      qaFailing = openBugs(deps.noteView(task, record.taskDate).view).map((bug) => bug.title);
      qaBugs = qaFailing.length;
      if (!verify.qaDone) changed = await transition(record.taskId, samePhase(auto), (current) => { current.auto.verify = { ...(current.auto.verify ?? {}), qaDone: true, qaBugs }; }, notesDir) || changed;
    } else if (status && !LIVE_STATUSES.includes(status)) {
      return stop(ctx, samePhase(auto), { kind: "failure", reason: `The native QA run ${status}. Retry to run it again.` });
    } else {
      return changed;
    }
  } else if (verify.qaRunId) {
    const result = await deps.qaResult(verify.qaRunId);
    if (result && !result.finished) return changed;
    if (result?.finished && await skipObsoleteQa(ctx, markdown, !!verify.qaBugs || result.bugs > 0 || result.status === "failed" || openBugs(deps.noteView(task, record.taskDate).view).length > 0)) return true;
    const failure = !result ? "The QA run is missing." : !result.status ? "The QA receipt is missing." :
      result.status !== "passed" && result.status !== "failed" ? `QA ${result.status}: ${result.failureCategory || "The QA runner could not complete."}` :
      result.status === "failed" && result.bugs === 0 ? `QA failed: ${result.failureCategory || "No findings were recorded."}` : null;
    if (failure) {
      if (!verify.reviewDone && !changed) return false;
      return stop(ctx, samePhase(auto), { kind: "failure", reason: `${failure} Check the QA receipt and re-run QA.`.slice(0, 1000) }, (current) => {
        if (current.auto.verify) delete current.auto.verify.qaDone;
      });
    }
    if (!result) return changed;
    qaBugs = result.bugs;
    qaFailing = result.failing;
    madeModelDecision = result.madeModelDecision;
    if (!verify.qaDone) changed = await transition(record.taskId, samePhase(auto), (current) => { current.auto.verify = { ...(current.auto.verify ?? {}), qaDone: true, qaBugs: result.bugs }; }, notesDir) || changed;
  }
  const fresh = readOrchestration(record.taskId, notesDir);
  const done = fresh?.auto?.verify;
  if (!done?.reviewDone || !(done.qaDone || done.qaSkipped)) return changed;

  // 3. Decide: ready, Needs you for what the reviewer couldn't fix, a QA fix round, or Needs you at the cap.
  const bugs = openBugs(deps.noteView(task, record.taskDate).view);
  const reviewFindings = done.reviewFindings ?? [];
  const unresolved = done.qaKind === "native" ? reviewFindings : [...reviewFindings, ...bugs.map((bug) => `${bug.title}${bug.details ? ` (${bug.details.slice(0, 200)})` : ""}`)];
  if (unresolved.length) {
    // The reviewer already fixed what it could; the user decides what happens to the rest. Retry on unchanged work runs
    // a fix round with these findings (see the top of this step); after the user's own changes it reviews again.
    const fingerprint = done.reviewDone && fresh?.auto?.work && deps.workFingerprint ? await deps.workFingerprint(fresh.auto.work) : null;
    const reason = `The review fixed what it could and left ${unresolved.length} finding${unresolved.length === 1 ? "" : "s"} that need${unresolved.length === 1 ? "s" : ""} you. Retry sends ${unresolved.length === 1 ? "it" : "them"} to a fix round; change the code yourself first and Retry reviews it again. ${unresolved.slice(0, 5).join("; ")}`.slice(0, 1000);
    const applied = await stop(ctx, samePhase(auto), { kind: "failure", reason }, (current) => {
      current.auto.findings = unresolved.slice(0, 40).map((line) => line.slice(0, 500));
      if (fingerprint) current.auto.findingsFingerprint = fingerprint;
      else delete current.auto.findingsFingerprint;
      current.auto.verify = { ...(current.auto.verify ?? {}), reviewDone: false };
      delete current.auto.verify.reviewRunId;
      delete current.auto.verify.reviewFindings;
    });
    if (applied) deps.stopPreview(record.taskId);
    return applied;
  }
  const total = qaBugs;
  if (total === 0) {
    const endpoint = deps.finishVerification ? await deps.finishVerification(fresh!) : "ready";
    if (endpoint === "wait") return changed;
    // Direct push happens only after review and QA pass, and before Ready, so a refused push lands on Needs you.
    // Safe to repeat: already-committed work is not committed again and an up-to-date push is a no-op.
    const work = fresh!.auto?.work;
    const directPush = endpoint === "ready" && auto.pushToMain && !record.batchId;
    if (directPush) {
      if (!work || !deps.publishToDefault) return stop(ctx, samePhase(auto), { kind: "failure", reason: "Direct publication has no checkout or publisher; nothing was pushed." });
      if (!work.worktree && deps.checkoutWriters?.(work.cwd, record.runIds)) {
        if (auto.waiting?.kind === "queued") return false;
        return stop(ctx, samePhase(auto), { kind: "queued", reason: CHECKOUT_QUEUED_REASON });
      }
      assertOrchestrationAuthorised();
      const problem = await deps.publishToDefault(work, task);
      if (typeof problem === "string") return stop(ctx, samePhase(auto), { kind: "failure", reason: problem.slice(0, 1000) });
      if (problem) {
        const rebases = (auto.publicationRebases ?? 0) + 1;
        const invalidate = (current: OrchestrationRecord & { auto: AutoState }) => {
          current.auto.work = { ...work, baseSha: problem.rebasedOnto };
          current.auto.verify = {};
          current.auto.publicationRebases = rebases;
          delete current.auto.preview;
        };
        deps.stopPreview(record.taskId);
        if (rebases > 2) return stop(ctx, samePhase(auto), { kind: "failure", reason: "The default branch keeps moving during verification. Local work is preserved; Retry to verify and publish the updated tree." }, invalidate);
        return transition(record.taskId, samePhase(auto), (current) => {
          invalidate(current);
          enter(current, "verify", { attempt: auto.attempt + 1 });
        }, notesDir);
      }
      const current = readOrchestration(record.taskId, notesDir);
      if (!isAdvancing(current) || !samePhase(auto)(current)) return false;
      // Keep verification retryable if persisting completion fails after a successful push.
      await deps.setNoteStatus(task, record.taskDate, "done");
    }
    const applied = await transition(record.taskId, samePhase(auto), (current) => {
      enter(current, endpoint === "publication" ? "draft-pr" : "ready", {}, current.auto.verify?.qaRunId === verify.qaRunId ? madeModelDecision : undefined);
      if (directPush) current.lastError = "Published to the default branch. Auto mode finished.";
    }, notesDir);
    if (applied) {
      deps.stopPreview(record.taskId);
      if (!directPush) await safeNoteStatus(deps, task, record.taskDate, record.planOnly ? "planning" : endpoint === "publication" ? "in-progress" : "ready-for-review");
      if (auto.createPr !== false && deps.cleanupWork) ctx.executes.push(() => deps.cleanupWork!(record.taskId));
      if (endpoint !== "publication" && !record.batchId && auto.createPr !== false && task.jiraKey && deps.transitionJira) {
        const key = task.jiraKey;
        ctx.executes.push(async () => {
          try { await deps.transitionJira!(key, "publication"); }
          catch (error) {
            const message = `Couldn't move ${key} to Code Review: ${error instanceof Error ? error.message : String(error)}`.slice(0, 1000);
            await mutateOrchestration(record.taskId, null, (current) => {
              if (!current || current.lastError?.includes(message)) return null;
              current.lastError = `${current.lastError ? `${current.lastError} ` : ""}${message}`.slice(0, 2000);
              return current;
            }, notesDir);
          }
        });
      }
      if (endpoint !== "publication") await handBackCheckout(ctx);
    }
    return applied;
  }
  const findings = (done.qaKind === "native" ? bugs.map((bug) => bug.title) : qaFailing).map((goal) => `QA: ${goal}`).slice(0, 40).map((line) => line.slice(0, 500));
  if (auto.round < auto.maxRounds) {
    return transition(record.taskId, samePhase(auto), (current) => enter(current, "fix", { round: current.auto.round + 1, attempt: 0, findings }), notesDir);
  }
  const applied = await transition(record.taskId, samePhase(auto), (current) => {
    current.auto.findings = findings;
    wait(current, { kind: "cap", reason: `${total} QA bug${total === 1 ? "" : "s"} left after ${auto.maxRounds} fix round${auto.maxRounds === 1 ? "" : "s"}. Retry for one more round, or take it from here.` });
  }, notesDir);
  if (applied) {
    deps.stopPreview(record.taskId);
    await safeNoteStatus(deps, task, record.taskDate, "needs-you");
  }
  return applied;
}

const PHASE_ROLE: Partial<Record<AutoPhase, string>> = { plan: "plan", implement: "implement", "draft-pr": "implement", fix: "implement", verify: "review" };

/**
 * Auto mode stopped (a failed run, or questions) and the user carried on in the agent.
 * When the stopped phase's run is live again, or a newer run for the same role appeared, take it
 * over: auto mode goes back to Running and follows it, then continues from its result as normal.
 */
async function adoptExternalRun(ctx: StepContext): Promise<boolean> {
  const { record, deps, notesDir } = ctx;
  const auto = record.auto;
  const role = PHASE_ROLE[auto.phase];
  if (!role || !deps.taskRuns || !["failure", "questions"].includes(auto.waiting?.kind ?? "")) return false;
  const since = Date.parse(auto.waiting!.at);
  const known = new Set(auto.runs.map((run) => run.runId));
  const current = currentRun(auto);
  const live = (status: TaskAgentRunStatus) => LIVE_STATUSES.includes(status);
  const candidate = deps.taskRuns(record.taskId)
    .filter((run) => (run.role ?? "implement") === role && live(run.status) && (!known.has(run.runId) ? Date.parse(run.startedAt) >= since : run.runId === current?.runId))
    .filter((run) => {
      if (run.runId === current?.runId || !auto.work || !["draft-pr", "fix", "verify"].includes(auto.phase)) return true;
      const work = deps.runWork(run.runId);
      return work && path.resolve(work.worktree?.path ?? work.cwd) === path.resolve(auto.work.worktree?.path ?? auto.work.cwd);
    })
    .sort((left, right) => Date.parse(right.startedAt) - Date.parse(left.startedAt))[0];
  if (!candidate) return false;
  return transition(record.taskId, samePhase(auto), (next) => {
    if (!next.runIds.includes(candidate.runId)) next.runIds.push(candidate.runId);
    if (!next.auto.runs.some((run) => run.runId === candidate.runId)) next.auto.runs.push({ runId: candidate.runId, phase: auto.phase, round: auto.round, attempt: auto.attempt, ...(auto.feedbackKey ? { feedbackKey: auto.feedbackKey } : {}), at: new Date().toISOString() });
    if (auto.phase === "verify") next.auto.verify = { ...next.auto.verify, reviewRunId: candidate.runId, reviewDone: false };
    delete next.auto.waiting;
    next.status = "running";
    delete next.lastError;
  }, notesDir);
}

/** One transition at most. True when something changed and the caller should look again. */
async function stepOnce(record: OrchestrationRecord & { auto: AutoState }, deps: AutoDeps, notesDir: string, executes: Array<() => Promise<void>>): Promise<boolean> {
  const auto = record.auto;
  if (auto.phase === "ready") return false;
  const task = await deps.findTask(record.taskId, record.taskDate);
  if (!task) return false;
  if (isTaskOwnershipBlocked(task)) return false;
  const closed = closedReason(task);
  if (closed) {
    // Stop once: `paused` still counts as advancing, so an unconditional write here ran 8 times on every tick, for ever.
    const applied = await transition(record.taskId, (current) => !(current.status === "paused" && current.lastError?.startsWith(closed)), (current) => {
      current.status = "paused";
      current.lastError = closed;
    }, notesDir);
    if (applied) {
      await handBackCheckout({ record, task, deps, notesDir, executes });
      if (deps.cleanupWork) executes.push(() => deps.cleanupWork!(record.taskId));
    }
    return applied;
  }
  const ctx: StepContext = { record, task, deps, notesDir, executes };
  if (deps.beforeStep && !await deps.beforeStep(record)) return false;

  if (record.status === "needs-you") {
    // Older hosts persisted admission contention and a full heavy-job pool as a failure before any run was accepted.
    if (auto.waiting?.kind === "failure" && isCapacityMessage(auto.waiting.reason) && !currentRun(auto)) return transition(record.taskId, samePhase(auto), (current) => enter(current, current.auto.phase), notesDir);
    if (await adoptExternalRun(ctx)) return true;
    if (auto.waiting?.kind !== "questions") return false; // A failure or the cap waits for Retry.
    if (openQuestions(deps.noteView(task, record.taskDate).view) > 0) return false;
    const next = auto.waiting.next ?? auto.phase;
    if (auto.phase === "plan" && next === "baseline" && auto.pauseAfterPlan) return awaitPlanApproval(ctx);
    const bump = next === auto.phase;
    return transition(record.taskId, samePhase(auto), (current) => enter(current, next, bump ? continueStep(current.auto, next) : { attempt: 0 }), notesDir);
  }
  if (record.status === "paused") return false;

  if (auto.work && deps.restoreWork && ["baseline", "implement", "draft-pr", "verify", "fix"].includes(auto.phase)) {
    let restored: "present" | "restored" | "gone";
    try {
      assertOrchestrationAuthorised();
      restored = await deps.restoreWork(auto.work);
    } catch (error) {
      return stop(ctx, samePhase(auto), { kind: "failure", reason: `Couldn't restore this task's checkout: ${error instanceof Error ? error.message : String(error)}`.slice(0, 1000) });
    }
    if (restored === "gone") {
      // Drop the dead pin so the next attempt starts from the repo's own checkout instead of failing on a missing folder.
      return stop(ctx, samePhase(auto), { kind: "failure", reason: "This task's checkout and branch are gone. Retry to rebuild the implementation in a fresh checkout." }, (current) => {
        delete current.auto.work;
        delete current.auto.verify;
        delete current.auto.preview;
        // Verification of the repo checkout cannot replace the implementation that was lost.
        current.auto.phase = "implement";
        current.executionStep = "implement";
        current.auto.attempt = Math.max(0, ...current.auto.runs.filter((run) => run.phase === "implement" && run.round === current.auto.round).map((run) => run.attempt));
      });
    }
  }
  if (auto.phase === "baseline") return stepBaseline(ctx);
  if (auto.phase === "verify") return stepVerify(ctx);
  if (!AGENT_PHASES.includes(auto.phase)) return false;

  const run = currentRun(auto);
  if (!run) return dispatchPhase(ctx);
  const status = deps.runStatus(record.taskId, run.runId);
  if (!status || LIVE_STATUSES.includes(status)) return false;
  if (status === "done") return afterRun(ctx, run);
  // A run that stopped with questions left in the note is waiting on the user, not failed: answering them re-runs the step.
  const asked = openQuestions(deps.noteView(task, record.taskDate).view);
  if (asked > 0) {
    return stop(ctx, samePhase(auto), {
      kind: "questions",
      reason: `${asked} open question${asked === 1 ? "" : "s"} in the note: the ${AUTO_PHASE_LABEL[auto.phase]} run stopped ${status === "paused" ? "waiting on an answer" : `(${status})`}. Answer ${asked === 1 ? "it" : "them"} and auto mode runs the step again.`,
      next: auto.phase,
    });
  }
  const runError = deps.runError?.(run.runId);
  if (isCheckoutContention(runError)) return stop(ctx, samePhase(auto), { kind: "failure", reason: runError! });
  return stop(ctx, samePhase(auto), {
    kind: "failure",
    reason: status === "paused" ? `The ${AUTO_PHASE_LABEL[auto.phase]} run paused. Open it, or Retry to start it again on a higher tier.` : `The ${AUTO_PHASE_LABEL[auto.phase]} run ${status}${runError ? `: ${runError.slice(0, 500)}` : ""}. Retry to run it again on a higher tier.`,
  });
}

/**
 * Advance one task as far as it can go right now. Called by the poller and the
 * Storyboard's orchestration poll. Returns Jev runs to execute after responding.
 */
export async function advanceAuto(taskId: string, deps: AutoDeps, notesDir: string): Promise<Array<() => Promise<void>>> {
  return withOrchestrationWorkLock(taskId, notesDir, () => advanceAutoOnce(taskId, deps, notesDir));
}

async function advanceAutoOnce(taskId: string, deps: AutoDeps, notesDir: string): Promise<Array<() => Promise<void>>> {
  const executes: Array<() => Promise<void>> = [];
  for (let step = 0; step < 8; step++) {
    const record = readOrchestration(taskId, notesDir);
    if (!isAdvancing(record)) break;
    const changed = await stepOnce(record, deps, notesDir, executes);
    if (!changed) break;
  }
  return executes;
}

export interface RetryOutcome {
  record: OrchestrationRecord;
  changed: boolean;
}

/**
 * Retry from Needs you. A failure re-runs the phase (attempt + 1, which
 * escalates its tier); the cap grants one more fix round; answered questions
 * carry on. A record started before auto mode existed is upgraded here, so it
 * only advances when the user asks it to.
 */
export async function retryAuto(taskId: string, idempotencyKey: string, origin: string, notesDir: string, planRunDone: (record: OrchestrationRecord) => boolean, guidance?: string, runError?: (runId: string) => string | undefined): Promise<RetryOutcome> {
  let changed = false;
  let refusal: string | null = null;
  const result = await mutateOrchestration(taskId, idempotencyKey, (current) => {
    if (!current) return null;
    if (current.terminal || current.status === "stopped" || current.status === "ready-for-review") { refusal = "That task has finished on auto."; return null; }
    if (current.status === "paused-manual") { refusal = "The task is on Manual. Switch it back to Auto instead."; return null; }
    if (current.questions.some((question) => question.kind === "repo" && question.state === "open")) { refusal = "Pick the repo first."; return null; }
    if (!current.auto) {
      // Upgrade: a pre-M1 record continues from its finished plan run.
      const plan = current.runIds.at(-1);
      if (!plan) { refusal = "Nothing has run yet. Start on auto again."; return null; }
      current.auto = { ...newAutoState(origin), runs: [{ runId: plan, phase: "plan", round: 0, attempt: 0, at: current.updatedAt }] };
      if (!planRunDone(current)) { current.status = "running"; changed = true; return current; }
      enter(current as OrchestrationRecord & { auto: AutoState }, "baseline");
      changed = true;
      return current;
    }
    const auto = current.auto;
    const record = current as OrchestrationRecord & { auto: AutoState };
    switch (auto.waiting?.kind) {
      case "plan-approval":
        refusal = "Review the plan and choose Approve plan or Revise.";
        return null;
      case "cap":
        enter(record, "fix", { maxRounds: auto.maxRounds + 1, round: auto.round + 1, attempt: 0 });
        break;
      case "questions":
        if (auto.phase === "plan" && auto.pauseAfterPlan) { refusal = "Answer the open questions before reviewing the plan."; return null; }
        enter(record, auto.waiting.next ?? auto.phase, (auto.waiting.next ?? auto.phase) === auto.phase ? continueStep(auto, auto.phase) : { attempt: 0 });
        break;
      case "failure":
      case "queued": {
        delete auto.publicationRebases;
        const tierAttempt = retryTierAttempt(auto, runError);
        const review = auto.phase === "verify" && auto.verify?.reviewDone
          ? { reviewRunId: auto.verify.reviewRunId, reviewDone: true } : {};
        enter(record, auto.phase, { attempt: auto.attempt + 1, tierAttempt, ...(auto.phase === "verify" ? { verify: review } : {}) });
        break;
      }
      default:
        if (current.status === "paused") { enter(record, auto.phase, { attempt: auto.attempt + 1 }); break; }
        refusal = "Auto mode isn't waiting on anything.";
        return null;
    }
    if (guidance) auto.recoveryGuidance = { text: guidance, phase: auto.phase, attempt: auto.attempt };
    changed = true;
    return current;
  }, notesDir);
  if (refusal) throw new StoryboardError(refusal, 409);
  return { record: result.record, changed };
}

/** Re-run the review or Jev QA on the same checkout. A new attempt, so the earlier run is not replayed. */
export async function rerunVerification(taskId: string, step: "qa" | "review", idempotencyKey: string, notesDir: string): Promise<OrchestrationRecord> {
  let refusal: string | null = null;
  const result = await mutateOrchestration(taskId, idempotencyKey, (current) => {
    if (!current?.auto) { refusal = "That task is not on auto."; return null; }
    const record = current as OrchestrationRecord & { auto: AutoState };
    if (record.terminal || record.status === "stopped" || record.status === "paused-manual") { refusal = "Switch the task to Auto first."; return null; }
    if (!["ready", "verify"].includes(record.auto.phase)) { refusal = "Review and QA only re-run once the work has reached verification."; return null; }
    if (record.status === "running" || record.status === "starting") { refusal = "Verification is already running."; return null; }
    const verify = { ...(record.auto.verify ?? {}) };
    if (step === "qa") {
      delete verify.qaRunId; delete verify.qaKind; delete verify.qaDone; delete verify.qaBugs; delete verify.qaSkipped;
      delete record.auto.preview;
    } else {
      delete verify.reviewRunId; delete verify.reviewDone;
    }
    enter(record, "verify", { attempt: record.auto.attempt + 1, verify });
    delete record.auto.findings;
    delete record.auto.findingsFingerprint;
    return record;
  }, notesDir);
  if (refusal) throw new StoryboardError(refusal, 409);
  return result.record;
}

/**
 * The user answered a question with a question. The stopped step runs again with their words as guidance for
 * that attempt, and the open question stays open for the agent to answer in the note.
 */
export async function askBackAuto(taskId: string, text: string, idempotencyKey: string, notesDir: string): Promise<OrchestrationRecord> {
  let refusal: string | null = null;
  const result = await mutateOrchestration(taskId, idempotencyKey, (current) => {
    if (!current?.auto) { refusal = "Asking back needs a task on auto. Write the question in the note instead."; return null; }
    const record = current as OrchestrationRecord & { auto: AutoState };
    if (record.status !== "needs-you" || record.auto.waiting?.kind !== "questions") { refusal = "That task isn't waiting on an answer."; return null; }
    const phase = AGENT_PHASES.includes(record.auto.phase) ? record.auto.phase : "plan";
    enter(record, phase, phase === record.auto.phase ? continueStep(record.auto, phase) : { attempt: record.auto.attempt + 1 });
    record.auto.recoveryGuidance = {
      text: `The user replied to your open question with a question instead of an answer:\n\n${text}\n\nAnswer in the task note (update the open question with your reply, or add_decision if it settles something). Keep the question open if you still need their decision.`,
      phase,
      attempt: record.auto.attempt,
    };
    return record;
  }, notesDir);
  if (refusal) throw new StoryboardError(refusal, 409);
  return result.record;
}

/** Card toggle: force (or clear) "this is a UI change". */
export async function setUiOverride(taskId: string, override: boolean | null, notesDir: string): Promise<OrchestrationRecord> {
  const result = await mutateOrchestration(taskId, null, (current) => {
    if (!current) return null;
    const auto = current.auto ?? null;
    if (!auto) return null;
    const ui = auto.ui ?? { detected: false, reason: "Not checked yet." };
    if (override === null) delete ui.override;
    else ui.override = override;
    auto.ui = ui;
    // A verify that skipped Jev only because of the old answer gets another look.
    if (auto.phase === "verify" && auto.verify?.qaSkipped && override) delete auto.verify.qaSkipped;
    return current;
  }, notesDir);
  return result.record;
}

/** Guidance belongs to one retry, not every later phase. */
export function withRecoveryGuidance(prompt: string, auto: AutoState): string {
  const guidance = auto.recoveryGuidance;
  return guidance && guidance.phase === auto.phase && guidance.attempt === auto.attempt
    ? `${prompt}\n\nUser guidance for this retry:\n${guidance.text}` : prompt;
}

/** Hold before baseline or implementation; answering questions never approves a plan. */
async function awaitPlanApproval(ctx: StepContext): Promise<boolean> {
  const applied = await transition(ctx.record.taskId, samePhase(ctx.record.auto), (current) => {
    wait(current, { kind: "plan-approval", reason: "Plan ready. Approve it to continue on Auto, or request a revision." });
  }, ctx.notesDir);
  if (applied) await safeNoteStatus(ctx.deps, ctx.task, ctx.record.taskDate, "needs-you");
  return applied;
}

/** Compare the exact plan run under the lock so a stale panel cannot approve a revision. */
export async function decideAutoPlan(input: import("./schema").OrchestratePlanDecisionInput, deps: AutoDeps, notesDir: string): Promise<OrchestrationRecord> {
  const result = await mutateOrchestration(input.taskId, input.idempotencyKey, (current) => {
    if (!current?.auto || current.status !== "needs-you" || current.auto.waiting?.kind !== "plan-approval" || current.auto.phase !== "plan" || current.terminal) {
      throw new StoryboardError("This task is no longer waiting for plan approval. Refresh its details.", 409);
    }
    const record = current as OrchestrationRecord & { auto: AutoState };
    const run = currentRun(record.auto);
    if (run?.runId !== input.planRunId || deps.runStatus(current.taskId, input.planRunId) !== "done") throw new StoryboardError("The plan changed. Refresh and review the latest plan.", 409);
    if (input.decision === "approve") {
      enter(record, "baseline", { attempt: 0 });
    } else {
      if (!input.guidance?.trim()) throw new StoryboardError("Describe what the agent should revise.", 400);
      enter(record, "plan", { attempt: record.auto.attempt + 1 });
      record.auto.recoveryGuidance = { text: input.guidance, phase: "plan", attempt: record.auto.attempt };
    }
    return record;
  }, notesDir);
  return result.record;
}
