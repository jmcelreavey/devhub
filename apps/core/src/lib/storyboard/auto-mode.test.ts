import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../paseo/client", () => ({ withPaseo: vi.fn(), openPaseoSession: vi.fn(), paseoUrl: vi.fn() }));

import type { AgentRun } from "../agent-runs/store";
import { execExternal } from "../exec-external";
import { CLEAN_CHECKOUT_WAIT } from "../agent-runs/task-branch";
import type { TaskAgentRunStatus } from "../../../../../packages/shared/tasks/agent-runs";
import type { Task } from "../../../../../packages/shared/tasks/types";
import type { TaskNoteView } from "../../../../../packages/shared/task-note/sections.ts";
import { PluginBusyError } from "../plugins/lock";
import { advanceAuto, askBackAuto, isCapacityWait, newAutoState, rerunVerification, retryAuto, setUiOverride, type AutoDeps } from "./auto-mode";
import { autoDeps, setOrchestrationMode, startOrchestration } from "./orchestrator";
import { summariseOrchestration } from "../../../../../packages/shared/ui-lib/storyboard/orchestration";
import { interruptedReceipt } from "../qa/interrupted-receipt";
import { runDir, writeRun } from "../qa/store";
import { deleteOrchestration, mutateOrchestration, newOrchestration, readOrchestration } from "./orchestration-store";
import { PREVIEW_OWNERSHIP_REFUSED, type OrchestrationRecord } from "../../../../../packages/shared/ui-lib/storyboard/types";
import { DEFAULT_MODEL_TIERS } from "../../../../../packages/shared/ui-lib/storyboard/model-tiers-shared";
import { detectUiChange } from "./ui-detect";

const TASK_ID = "aaaaaaaa-1111-2222-3333-444444444444";
let root: string;
let notes: string;

const task: Task = { id: TASK_ID, text: "Fix the sidebar layout", done: false, createdAt: "", startDate: "2026-10-17", rank: "a", links: [{ kind: "repo", id: "org/app", label: "app" }] } as Task;

interface World {
  runs: Map<string, TaskAgentRunStatus>;
  byRequest: Map<string, string>;
  qa: Map<string, { finished: boolean; bugs: number }>;
  questions: Array<{ id: string; text: string; resolved: boolean }>;
  bugs: Array<{ id: string; status: "open" | "fixed" | "wontfix"; title: string }>;
  noteStatuses: string[];
  heavy: number;
  qaJobs: number;
  dispatched: Array<{ requestId?: string; action?: string; tier?: string; tierReason?: string; prompt: string; resumeSessionId?: string }>;
  failDispatch?: string;
  ui: boolean;
  url: string | null;
}

function world(patch: Partial<World> = {}): World {
  return { runs: new Map(), byRequest: new Map(), qa: new Map(), questions: [], bugs: [], noteStatuses: [], heavy: 0, qaJobs: 0, dispatched: [], ui: true, url: "http://localhost:3000", ...patch };
}

function view(w: World): TaskNoteView {
  return { title: task.text, meta: null, hasMeta: false, summary: [], statusText: [], questions: w.questions, decisions: [], userNotes: [], media: [], bugs: w.bugs, poi: [], waypoints: [], log: [], other: {}, freeformCount: 0 } as TaskNoteView;
}

function deps(w: World, patch: Partial<AutoDeps> = {}): AutoDeps {
  let runCounter = 0;
  let qaCounter = 0;
  return {
    dispatch: vi.fn(async (input) => {
      if (w.failDispatch) throw new Error(w.failDispatch);
      w.dispatched.push({ requestId: input.requestId, action: input.activity?.action, tier: input.tier, tierReason: input.tierReason, prompt: input.prompt, resumeSessionId: input.resumeSessionId });
      // Same request ID, same run: what makes a lost write safe to replay.
      const existing = input.requestId ? w.byRequest.get(input.requestId) : undefined;
      const id = existing ?? `run-auto${String(++runCounter).padStart(4, "0")}-0000000a`;
      if (input.requestId) w.byRequest.set(input.requestId, id);
      if (!w.runs.has(id)) w.runs.set(id, "running");
      return { spec: { id } } as unknown as AgentRun;
    }),
    findTask: vi.fn(async () => task),
    noteView: () => ({ view: view(w), markdown: "## Plan\n- app/sidebar.tsx\n\n## Verification\nBaseline capture: required", notePath: `task-notes/2026-10-17-${TASK_ID}` }),
    runStatus: (_taskId, runId) => w.runs.get(runId),
    runWork: () => ({ cwd: "/repo/app" }),
    prepareTaskQa: vi.fn((input) => {
      const id = `qa-${++qaCounter}${input.baseline ? "-baseline" : ""}`;
      w.qa.set(id, { finished: false, bugs: 0 });
      return { skipped: false as const, run: { id } as never, execute: async () => undefined };
    }),
    qaResult: async (id) => {
      const result = w.qa.get(id);
      return result ? { ...result, status: result.finished ? (result.bugs ? "failed" as const : "passed" as const) : null, failing: result.bugs ? ["sidebar overlaps the board failed"] : [] } : null;
    },
    activeHeavyJobs: () => w.heavy,
    activeQaJobs: () => w.qaJobs,
    setNoteStatus: (_task, _date, status) => { w.noteStatuses.push(status); },
    chooseCheckout: async () => ({ mode: "checkout", reason: "clean", decidedAt: new Date().toISOString() }),
    cancelRun: vi.fn(async () => "signalled"),
    detectUi: async () => ({ detected: w.ui, reason: w.ui ? "touches app/sidebar.tsx" : "no UI files" }),
    pickTier: async () => ({}),
    resolvePreview: async () => (w.url ? { url: w.url, state: "url" as const, reason: "Preview URL from the task." } : { url: null, state: "none" as const, reason: "The task has no preview URL." }),
    stopPreview: vi.fn(),
    ...patch,
  };
}

async function seed(patch: (record: OrchestrationRecord) => void = () => undefined): Promise<void> {
  await mutateOrchestration(TASK_ID, null, () => {
    const record = newOrchestration({ taskId: TASK_ID, taskDate: "2026-10-17" });
    record.status = "running";
    record.repo = { name: "org/app", cwd: "/repo/app" };
    record.auto = { ...newAutoState("http://localhost:1337"), runs: [{ runId: "run-plan0001-0000000a", phase: "plan", round: 0, attempt: 0, at: new Date().toISOString() }] };
    record.runIds = ["run-plan0001-0000000a"];
    patch(record);
    return record;
  }, notes);
}

const record = () => readOrchestration(TASK_ID, notes)!;
const finishLatest = (w: World, status: TaskAgentRunStatus = "done") => { const id = record().runIds.at(-1)!; w.runs.set(id, status); return id; };
const finishQa = (w: World, id: string, bugs = 0) => w.qa.set(id, { finished: true, bugs });

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-auto-"));
  notes = path.join(root, "notes");
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe("auto mode", () => {
  it.each(["plan", "implement", "fix", "draft-pr", "verify"] as const)("dispatches %s with its picked tier effort", async (phase) => {
    const state = world({ ui: false });
    await seed((current) => {
      current.auto!.phase = phase;
      if (phase === "plan") current.auto!.attempt = 1;
      current.tiers = { ...DEFAULT_MODEL_TIERS, tiers: { ...DEFAULT_MODEL_TIERS.tiers, heavy: { provider: "claude", model: "opus", effort: "max" } } };
    });
    const dependencies = deps(state, { pickTier: async () => ({ tier: "heavy" }) });
    await advanceAuto(TASK_ID, dependencies, notes);
    expect(dependencies.dispatch).toHaveBeenCalledOnce();
    expect(vi.mocked(dependencies.dispatch).mock.calls[0][0]).toMatchObject({ provider: "claude", model: "opus", effort: "max" });
  });

  it.each(["plan", "implement", "fix", "draft-pr", "verify"] as const)("does not send effort on legacy %s runs", async (phase) => {
    const state = world({ ui: false });
    await seed((current) => { current.auto!.phase = phase; if (phase === "plan") current.auto!.attempt = 1; current.tiers = { tiers: { cheap: { provider: "", model: "" }, mid: { provider: "", model: "" }, heavy: { provider: "", model: "" } }, steps: DEFAULT_MODEL_TIERS.steps }; });
    const dependencies = deps(state);
    await advanceAuto(TASK_ID, dependencies, notes);
    expect(dependencies.dispatch).toHaveBeenCalledOnce();
    expect(vi.mocked(dependencies.dispatch).mock.calls[0][0]).not.toHaveProperty("effort");
  });

  it.each([undefined, "", "low"])("resolves Default versus explicit sheet effort on later runs (%s)", async (effort) => {
    const state = world({ ui: false });
    await seed((current) => {
      current.auto!.phase = "implement";
      current.tiers = { ...DEFAULT_MODEL_TIERS, tiers: { ...DEFAULT_MODEL_TIERS.tiers, mid: { provider: "codex", model: "gpt-6", effort: "high" } } };
      current.launchOptions = { stepOverrides: { implement: { provider: "codex", model: "gpt-6-sol", effort } } };
    });
    const dependencies = deps(state);
    await advanceAuto(TASK_ID, dependencies, notes);
    expect(vi.mocked(dependencies.dispatch).mock.calls[0][0]).toMatchObject({ model: "gpt-6-sol", effort: effort || "high" });
  });

  it.each(["plan", "implement", "fix", "verify"] as const)("applies persisted launch choices to %s, including retries", async (phase) => {
    const state = world({ ui: false });
    const choice = { provider: "codex", model: "gpt-6-sol", effort: "high" };
    const reviewer = { provider: "claude", model: "opus", effort: "max" };
    const launchOptions = { outputFormat: "webpage" as const, instructions: "Keep the CLI stable", worktree: true, stepOverrides: { plan: choice, implement: choice, review: reviewer } };
    await seed((current) => { current.launchOptions = launchOptions; current.auto!.phase = phase; current.auto!.attempt = 1; });
    const dependencies = deps(state);
    await advanceAuto(TASK_ID, dependencies, notes);
    expect(dependencies.dispatch).toHaveBeenCalledOnce();
    const run = vi.mocked(dependencies.dispatch).mock.calls[0][0];
    expect(run).toMatchObject(phase === "verify" ? reviewer : choice);
    if (phase !== "verify") expect(run.prompt).toContain("Additional instructions from the user:\nKeep the CLI stable");
    if (phase === "plan" || phase === "implement") expect(run.worktree).toBe(true);
    expect(run.prompt.includes("/api/tasks/webpage")).toBe(phase !== "verify");
    expect(record().launchOptions).toEqual(launchOptions);
  });

  it("keeps launch instructions and model after plan approval", async () => {
    const { decideAutoPlan } = await import("./auto-mode");
    const state = world({ ui: false });
    const choice = { provider: "codex", model: "gpt-6-sol", effort: "high" };
    await seed((current) => {
      current.launchOptions = { instructions: "Keep compatibility", stepOverrides: { implement: choice } };
      current.auto!.pauseAfterPlan = true;
    });
    const dependencies = deps(state);
    const plan = finishLatest(state);
    await advanceAuto(TASK_ID, dependencies, notes);
    await decideAutoPlan({ taskId: TASK_ID, planRunId: plan, decision: "approve", idempotencyKey: "approve-launch-0001", action: "plan-decision" }, dependencies, notes);
    await advanceAuto(TASK_ID, dependencies, notes);
    expect(vi.mocked(dependencies.dispatch).mock.calls[0][0]).toMatchObject({ ...choice, prompt: expect.stringContaining("Keep compatibility") });
  });
  it.each(["pending", "accepted"] as const)("does not dispatch, run QA or write a handed task (%s)", async (status) => {
    const worldState = world();
    await seed();
    worldState.runs.set("run-plan0001-0000000a", "done");
    const dependencies = deps(worldState, { findTask: vi.fn(async () => ({ ...task, handoff: { handoffId: "h1", toUserId: "U2", toName: "helper", status, expiresAt: Date.now() + 1000 } })) });
    await advanceAuto(TASK_ID, dependencies, notes);
    expect(dependencies.dispatch).not.toHaveBeenCalled();
    expect(dependencies.prepareTaskQa).not.toHaveBeenCalled();
    expect(worldState.noteStatuses).toEqual([]);
  });

  it("reports a baseline requested only after implementation instead of presenting it as captured", async () => {
    const w = world();
    await seed((current) => {
      current.auto!.phase = "implement";
      current.auto!.runs.push({ runId: "run-implement-1", phase: "implement", round: 0, attempt: 0, at: new Date().toISOString() });
      current.runIds.push("run-implement-1");
    });
    w.runs.set("run-implement-1", "done");
    const d = deps(w);
    await advanceAuto(TASK_ID, d, notes);
    expect(record().auto?.baselineIssue).toContain("after implementation started");
    expect(d.prepareTaskQa).not.toHaveBeenCalledWith(expect.objectContaining({ baseline: true }), notes);
  });

  it("verifies an ordinary auto task before publishing", async () => {
    const state = world();
    await seed((current) => {
      current.auto!.phase = "implement";
      current.auto!.runs.push({ runId: "run-implement-1", phase: "implement", round: 0, attempt: 0, at: new Date().toISOString() });
      current.runIds.push("run-implement-1");
    });
    state.runs.set("run-implement-1", "done");
    const dependencies = deps(state, { cleanupWork: vi.fn(async () => undefined) });

    await advanceAuto(TASK_ID, dependencies, notes);
    expect(record().auto).toMatchObject({ phase: "verify", work: { cwd: "/repo/app" }, verify: { reviewRunId: expect.any(String) } });
    expect(state.dispatched.some((run) => run.action === "create-pr")).toBe(false);
    // The reviewer may edit the code, so Jev waits for it.
    expect(dependencies.prepareTaskQa).not.toHaveBeenCalled();

    finishLatest(state);
    await advanceAuto(TASK_ID, dependencies, notes);
    expect(dependencies.prepareTaskQa).toHaveBeenCalled();
    finishQa(state, record().auto!.verify!.qaRunId!);
    expect(await advanceAuto(TASK_ID, dependencies, notes)).toEqual([]);
    expect(record().auto!.phase).toBe("ready");
    expect(dependencies.cleanupWork).not.toHaveBeenCalled();
    expect(state.dispatched.some((run) => run.action === "create-pr")).toBe(false);
  });

  it("walks plan → before video → implement → draft PR → review + Jev → ready", async () => {
    const w = world();
    w.runs.set("run-plan0001-0000000a", "running");
    await seed((current) => { current.auto!.createPr = true; });
    const d = deps(w);

    expect(await advanceAuto(TASK_ID, d, notes)).toEqual([]);
    expect(record().auto!.phase).toBe("plan");

    w.runs.set("run-plan0001-0000000a", "done");
    const baseline = await advanceAuto(TASK_ID, d, notes);
    expect(baseline).toHaveLength(1);
    expect(record().auto).toMatchObject({ phase: "baseline", baselineQaRunId: "qa-1-baseline", ui: { detected: true } });
    expect(d.prepareTaskQa).toHaveBeenCalledWith(expect.objectContaining({ baseline: true, targetUrl: "http://localhost:3000" }), notes);

    finishQa(w, "qa-1-baseline");
    await advanceAuto(TASK_ID, d, notes);
    expect(record()).toMatchObject({ status: "running", executionStep: "implement", auto: { phase: "implement" } });
    expect(w.dispatched.at(-1)).toMatchObject({ action: "implement", requestId: `storyboard-auto-${TASK_ID}-${record().auto!.cycleId}-implement-r0-a0` });
    expect(w.dispatched.at(-1)!.prompt).toContain("DevHub auto mode");

    finishLatest(w);
    await advanceAuto(TASK_ID, d, notes);
    expect(record().auto).toMatchObject({ phase: "draft-pr", work: { cwd: "/repo/app" } });
    expect(w.dispatched.at(-1)).toMatchObject({ action: "create-pr" });
    expect(w.dispatched.at(-1)!.prompt).toContain("ready for review (not a draft)");

    finishLatest(w);
    expect(await advanceAuto(TASK_ID, d, notes)).toEqual([]);
    expect(record().auto).toMatchObject({ phase: "verify", verify: { reviewRunId: expect.any(String) } });
    expect(w.dispatched.at(-1)).toMatchObject({ action: "review" });
    expect(w.dispatched.at(-1)!.prompt).toContain("push to the same branch so the open PR updates");

    finishLatest(w);
    expect(await advanceAuto(TASK_ID, d, notes)).toHaveLength(1);
    expect(record().auto).toMatchObject({ phase: "verify", verify: { reviewDone: true, qaRunId: "qa-2" } }); // Jev still running
    d.cleanupWork = vi.fn(async () => {});
    expect(d.cleanupWork).not.toHaveBeenCalled();
    finishQa(w, "qa-2");
    const cleanup = await advanceAuto(TASK_ID, d, notes);
    expect(cleanup).toHaveLength(1);
    expect(d.cleanupWork).not.toHaveBeenCalled();
    await cleanup[0]();
    expect(d.cleanupWork).toHaveBeenCalledExactlyOnceWith(TASK_ID);
    expect(await advanceAuto(TASK_ID, d, notes)).toEqual([]);
    expect(record()).toMatchObject({ status: "ready-for-review", auto: { phase: "ready" } });
    expect(w.noteStatuses).toEqual(["in-progress", "in-progress", "in-progress", "ready-for-review"]);
    expect(d.stopPreview).toHaveBeenCalled();
  });

  it("completes a direct-push task only after verified work is published", async () => {
    const w = world({ ui: false });
    await seed((current) => {
      current.auto!.pushToMain = true;
      current.auto!.phase = "verify";
      current.auto!.work = { cwd: "/repo/app", baseSha: "old-base" };
      current.auto!.verify = { reviewRunId: "run-review", reviewDone: true, qaRunId: "qa-ready" };
    });
    finishQa(w, "qa-ready");
    const publishToDefault = vi.fn(async () => null);
    const d = deps(w, { publishToDefault });

    await advanceAuto(TASK_ID, d, notes);

    expect(publishToDefault).toHaveBeenCalledOnce();
    expect(w.noteStatuses.at(-1)).toBe("done");
    expect(record().auto).toMatchObject({ phase: "ready" });
    expect(record().auto!.waiting).toBeUndefined();
    expect(record().lastError).not.toContain("Check the work");
    await advanceAuto(TASK_ID, d, notes);
    expect(publishToDefault).toHaveBeenCalledOnce();
  });

  it("restarts verification after publication rebases the task instead of completing stale work", async () => {
    const w = world({ ui: false });
    await seed((current) => {
      current.auto!.pushToMain = true;
      current.auto!.phase = "verify";
      current.auto!.work = { cwd: "/repo/app", baseSha: "old-base" };
      current.auto!.verify = { reviewRunId: "run-old-review", reviewDone: true, qaRunId: "qa-old" };
    });
    finishQa(w, "qa-old");
    const publishToDefault = vi.fn().mockResolvedValueOnce({ rebasedOnto: "new-base" }).mockResolvedValue(null);
    const d = deps(w, { publishToDefault });

    await advanceAuto(TASK_ID, d, notes);

    expect(publishToDefault).toHaveBeenCalledOnce();
    expect(record().auto!.work!.baseSha).toBe("new-base");
    expect(record().auto!.verify?.reviewRunId).not.toBe("run-old-review");
    expect(record().auto!.verify?.qaRunId).toBeUndefined();
    expect(w.dispatched.at(-1)?.action).toBe("review");
    expect(w.noteStatuses).not.toContain("done");
    expect(d.stopPreview).toHaveBeenCalled();
    finishLatest(w);
    await advanceAuto(TASK_ID, d, notes);
    expect(publishToDefault).toHaveBeenCalledTimes(2);
    expect(w.noteStatuses.at(-1)).toBe("done");
  });

  it("retries completion after a successful push if saving Done fails", async () => {
    const w = world({ ui: false });
    await seed((current) => {
      current.auto!.pushToMain = true;
      current.auto!.phase = "verify";
      current.auto!.work = { cwd: "/repo/app", baseSha: "base" };
      current.auto!.verify = { reviewRunId: "run-review", reviewDone: true, qaSkipped: "Not a UI change" };
    });
    const publishToDefault = vi.fn(async () => null);
    const save = vi.fn().mockRejectedValueOnce(new Error("storage unavailable")).mockResolvedValue(undefined);
    const d = deps(w, { publishToDefault, setNoteStatus: save });
    await expect(advanceAuto(TASK_ID, d, notes)).rejects.toThrow("storage unavailable");
    expect(record().auto!.phase).toBe("verify");
    await advanceAuto(TASK_ID, d, notes);
    expect(save).toHaveBeenLastCalledWith(task, "2026-10-17", "done");
    expect(record().auto!.phase).toBe("ready");
  });

  it.each(["conflicts", "moving branch"])("keeps unpublished work open after %s", async (failure) => {
    const w = world({ ui: false });
    await seed((current) => {
      current.auto!.pushToMain = true;
      current.auto!.phase = "verify";
      current.auto!.work = { cwd: "/repo/app", baseSha: "base" };
      current.auto!.publicationRebases = 2;
      current.auto!.verify = { reviewRunId: "run-review", reviewDone: true, qaSkipped: "Not a UI change" };
    });
    const publishToDefault = vi.fn(async () => failure === "conflicts" ? "Conflicts; local work preserved" : { rebasedOnto: "new-base" });
    const d = deps(w, { publishToDefault });
    await advanceAuto(TASK_ID, d, notes);
    expect(record().status).toBe("needs-you");
    expect(w.noteStatuses).not.toContain("done");
    expect(d.dispatch).not.toHaveBeenCalled();
    if (failure === "moving branch") {
      expect(record().auto!.work!.baseSha).toBe("new-base");
      expect(record().auto!.verify).toEqual({});
      await retryAuto(TASK_ID, "retry-publication-0001", "http://localhost:1337", notes, () => true);
      expect(record().auto!.publicationRebases).toBeUndefined();
    }
  });

  it("moves the linked Jira ticket to Code Review when a standalone PR is ready", async () => {
    const w = world();
    await seed((current) => {
      current.auto!.createPr = true;
      current.auto!.phase = "verify";
      current.auto!.verify = { reviewRunId: "run-review01-0000000a", reviewDone: true, qaRunId: "qa-ready" };
    });
    w.runs.set("run-review01-0000000a", "done");
    finishQa(w, "qa-ready");
    const transitionJira = vi.fn(async () => undefined);
    const d = deps(w, {
      findTask: async () => ({ ...task, jiraKey: "PTF-5509" }),
      transitionJira,
      cleanupWork: vi.fn(async () => undefined),
    });
    const executes = await advanceAuto(TASK_ID, d, notes);
    expect(record()).toMatchObject({ status: "ready-for-review", auto: { phase: "ready" } });
    expect(transitionJira).not.toHaveBeenCalled();
    await Promise.all(executes.map((fn) => fn()));
    expect(transitionJira).toHaveBeenCalledExactlyOnceWith("PTF-5509", "publication");
  });

  it("leaves Jira to the batch publication path", async () => {
    const w = world();
    await seed((current) => {
      current.batchId = "41e2744e-fe2d-42f6-953d-c8716b330585";
      current.auto!.createPr = true;
      current.auto!.phase = "verify";
      current.auto!.verify = { reviewRunId: "run-review01-0000000a", reviewDone: true, qaRunId: "qa-ready" };
    });
    w.runs.set("run-review01-0000000a", "done");
    finishQa(w, "qa-ready");
    const transitionJira = vi.fn(async () => undefined);
    const d = deps(w, {
      findTask: async () => ({ ...task, jiraKey: "PTF-5509" }),
      transitionJira,
      finishVerification: async () => "publication",
    });
    await advanceAuto(TASK_ID, d, notes);
    expect(transitionJira).not.toHaveBeenCalled();
  });

  it.each(["blocked", "cancelled", "missing receipt", "missing run", "failed without findings", "previously marked done"] as const)("does not pass %s QA and can retry without repeating review", async (outcome) => {
    const qaRunId = "bbbbbbbb-1111-2222-3333-444444444444";
    const w = world();
    await seed((current) => {
      current.auto!.phase = "verify";
      current.auto!.verify = { reviewRunId: "run-review01-0000000a", reviewDone: true, qaRunId, ...(outcome === "previously marked done" ? { qaDone: true } : {}) };
    });
    const run = { id: qaRunId, requestId: qaRunId, scenarioId: "smoke", taskId: TASK_ID, createdAt: new Date().toISOString(), state: "finished" as const };
    if (outcome !== "missing run") {
      const receipt = interruptedReceipt(run);
      if (outcome === "blocked" || outcome === "cancelled") receipt.status = outcome;
      if (outcome === "failed without findings") receipt.status = "failed";
      writeRun({ ...run, ...(outcome === "missing receipt" ? {} : { receipt }) }, notes);
    }
    const d = deps(w, { qaResult: autoDeps({} as Parameters<typeof autoDeps>[0], notes).qaResult });
    await advanceAuto(TASK_ID, d, notes);
    expect(record()).toMatchObject({ status: "needs-you", auto: { phase: "verify", waiting: { kind: "failure", reason: expect.stringContaining("QA") } } });
    expect(record().lastError).not.toContain("QA passed");
    expect(record().auto!.verify?.qaDone).not.toBe(true);
    expect(w.dispatched).toHaveLength(0);
    await retryAuto(TASK_ID, "retry-qa-00000001", "http://localhost:1337", notes, () => true);
    expect(record().auto!.verify).toMatchObject({ reviewRunId: "run-review01-0000000a", reviewDone: true });
    expect(record().auto!.verify?.qaRunId).toBeUndefined();
  });

  it("preserves a completed review when retrying queued QA without a run ID", async () => {
    await seed((current) => {
      current.auto!.phase = "verify";
      current.auto!.verify = { reviewRunId: "run-review01-0000000a", reviewDone: true };
      current.auto!.waiting = { kind: "queued", reason: "QA is queued", at: new Date().toISOString() };
    });
    await retryAuto(TASK_ID, "retry-lease-00001", "http://localhost:1337", notes, () => true);
    expect(record().auto!.verify).toMatchObject({ reviewRunId: "run-review01-0000000a", reviewDone: true });
    expect(record().auto!.verify?.qaRunId).toBeUndefined();
  });


  it.each(["empty goals", "failed goal", "already satisfied"] as const)("requires verified goals but permits zero steps (%s)", async (outcome) => {
    const qaRunId = "bbbbbbbb-1111-2222-3333-444444444444";
    const w = world();
    await seed((current) => {
      current.auto!.phase = "verify";
      current.auto!.verify = { reviewRunId: "run-review01-0000000a", reviewDone: true, qaRunId };
    });
    const run = { id: qaRunId, requestId: qaRunId, scenarioId: "smoke", taskId: TASK_ID, createdAt: new Date().toISOString(), state: "finished" as const };
    const receipt = interruptedReceipt(run);
    receipt.status = "passed";
    if (outcome !== "empty goals") receipt.goals = [{ id: "visible", description: "Content visible", passed: outcome === "already satisfied", actual: "visible" }];
    writeRun({ ...run, receipt }, notes);
    await advanceAuto(TASK_ID, deps(w, { qaResult: autoDeps({} as Parameters<typeof autoDeps>[0], notes).qaResult }), notes);
    if (outcome !== "already satisfied") {
      expect(record()).toMatchObject({ status: "needs-you", auto: { waiting: { kind: "failure", reason: expect.stringContaining("no verified goals") } } });
      expect(record().auto!.verify?.qaDone).not.toBe(true);
    } else {
      expect(record()).toMatchObject({ status: "ready-for-review", auto: { verify: { qaDone: true } } });
    }
  });

  it.each(["failed", "blocked", "cancelled"] as const)("distinguishes a %s baseline with an existing video", async (status) => {
    const qaRunId = "bbbbbbbb-1111-2222-3333-444444444444";
    const w = world();
    await seed((current) => { current.auto!.phase = "baseline"; current.auto!.baselineQaRunId = qaRunId; });
    const run = { id: qaRunId, requestId: qaRunId, scenarioId: "smoke", taskId: TASK_ID, createdAt: new Date().toISOString(), state: "finished" as const };
    const receipt = interruptedReceipt(run);
    receipt.status = status;
    receipt.artifacts = [{ file: "run.webm", kind: "video", phase: "after", sha256: "a".repeat(64) }];
    writeRun({ ...run, receipt }, notes);
    fs.writeFileSync(path.join(runDir(qaRunId, notes), "run.webm"), "video");
    await advanceAuto(TASK_ID, deps(w, { qaResult: autoDeps({} as Parameters<typeof autoDeps>[0], notes).qaResult }), notes);
    expect(record().auto!.phase).toBe("implement");
    if (status === "failed") expect(record().auto!.baselineIssue).toBeUndefined();
    else expect(record().auto!.baselineIssue).toContain(status);
  });

  it.each(["no preview", "blocked receipt", "passed without video", "failed with missing video"] as const)("retains the reason a required baseline was not captured (%s)", async (outcome) => {
    const w = world({ url: outcome === "no preview" ? null : "http://localhost:3000" });
    await seed((current) => { current.auto!.phase = "baseline"; });
    const d = deps(w);
    if (outcome === "blocked receipt" || outcome === "passed without video" || outcome === "failed with missing video") {
      const qaRunId = "bbbbbbbb-1111-2222-3333-444444444444";
      await mutateOrchestration(TASK_ID, null, (current) => { current!.auto!.baselineQaRunId = qaRunId; return current; }, notes);
      const run = { id: qaRunId, requestId: qaRunId, scenarioId: "smoke", taskId: TASK_ID, createdAt: new Date().toISOString(), state: "finished" as const };
      const receipt = interruptedReceipt(run);
      if (outcome === "passed without video") {
        receipt.status = "passed";
        receipt.goals = [{ id: "visible", description: "Content visible", passed: true, actual: "visible" }];
      }
      if (outcome === "failed with missing video") {
        receipt.status = "failed";
        receipt.artifacts = [{ file: "missing.webm", kind: "video", phase: "after", sha256: "a".repeat(64) }];
      }
      writeRun({ ...run, receipt }, notes);
      d.qaResult = autoDeps({} as Parameters<typeof autoDeps>[0], notes).qaResult;
    }
    await advanceAuto(TASK_ID, d, notes);
    const reason = outcome === "no preview" ? "preview URL" : outcome.includes("video") ? "video" : "blocked";
    expect(record().auto).toMatchObject({ phase: "implement", baselineIssue: expect.stringContaining(reason) });
    expect(summariseOrchestration(record()).auto?.baselineIssue).toBeTruthy();
  });

  it.each([
    "## Plan\n- app/sidebar.tsx",
    "## Plan\nBaseline capture: required\n\n## Verification\n- Run component tests",
    "## Verification\nBaseline capture: optional",
  ])("starts implementation without a baseline unless Verification requests it (%s)", async (markdown) => {
    const w = world();
    w.runs.set("run-plan0001-0000000a", "done");
    await seed();
    const d = deps(w, {
      noteView: () => ({ view: view(w), markdown, notePath: "task-notes/sidebar" }),
      resolvePreview: vi.fn(),
    });
    await advanceAuto(TASK_ID, d, notes);
    expect(record().auto!.phase).toBe("implement");
    expect(d.resolvePreview).not.toHaveBeenCalled();
    expect(d.prepareTaskQa).not.toHaveBeenCalled();
    expect(w.dispatched).toHaveLength(1);
  });

  it("starts baseline capture only for visible Verification directives", async () => {
    const cases = [
      { label: "backtick fence", markdown: "## Verification\n```text\nBaseline capture: required\n```", required: false },
      { label: "tilde fence", markdown: "## Verification\n~~~text\nBaseline capture: required\n~~~", required: false },
      { label: "list fence", markdown: "## Verification\n- ```text\n  Baseline capture: required\n  ```", required: false },
      { label: "ordered list fence", markdown: "## Verification\n1. ```text\n   Baseline capture: required\n   ```", required: false },
      { label: "indented list fence", markdown: "## Verification\n- Example\n    ```text\n  Baseline capture: required\n    ```", required: false },
      { label: "inner fence marker", markdown: "## Verification\n```text\n    ```\nBaseline capture: required\n```", required: false },
      { label: "directive after list fence", markdown: "## Verification\n- ```text\n  example\n  ```\nBaseline capture: required", required: true },
      { label: "comment", markdown: "## Verification\n<!--\nBaseline capture: required\n-->", required: false },
      { label: "inline comment", markdown: "## Verification\n<!-- Baseline capture: required -->", required: false },
      { label: "level-one boundary", markdown: "## Verification\n# Other\nBaseline capture: required", required: false },
      { label: "level-two boundary", markdown: "## Verification\n## Other\nBaseline capture: required", required: false },
      { label: "visible directive", markdown: "## Verification\nBaseline capture: required", required: true },
      { label: "nested check", markdown: "## Verification\n### Before\n- Baseline capture: required", required: true },
    ];
    for (const { label, markdown, required } of cases) {
      const w = world();
      await seed((current) => { current.auto!.phase = "baseline"; });
      const d = deps(w, { noteView: () => ({ view: view(w), markdown, notePath: "task-notes/sidebar" }) });
      await advanceAuto(TASK_ID, d, notes);
      expect(vi.mocked(d.prepareTaskQa).mock.calls.length, label).toBe(required ? 1 : 0);
      expect(record().auto!.phase, label).toBe(required ? "baseline" : "implement");
    }
  });

  it("finishes an already-started baseline when the note no longer requests one", async () => {
    const w = world();
    await seed((r) => { r.auto!.phase = "baseline"; r.auto!.baselineQaRunId = "qa-existing"; });
    const d = deps(w, { noteView: () => ({ view: view(w), markdown: "", notePath: "task-notes/sidebar" }) });
    w.qa.set("qa-existing", { finished: false, bugs: 0 });
    await advanceAuto(TASK_ID, d, notes);
    expect(record().auto!.phase).toBe("baseline");
    expect(d.dispatch).not.toHaveBeenCalled();
    finishQa(w, "qa-existing");
    await advanceAuto(TASK_ID, d, notes);
    expect(record().auto!.phase).toBe("implement");
    expect(d.prepareTaskQa).not.toHaveBeenCalled();
  });

  it.each([0, 1, 2])("reuses the original review note in round %i", async (round) => {
    const w = world({ ui: false });
    await seed((r) => { r.auto!.phase = "verify"; r.auto!.round = round; });
    await advanceAuto(TASK_ID, deps(w), notes);
    expect(w.dispatched[0].prompt).toContain("Save the review as the DevHub note pr-reviews/storyboard-aaaaaaaa-r0");
    expect(w.dispatched[0].prompt).toContain("Read the existing review note");
  });

  it("stops at Needs you on open plan questions and carries on once they are answered", async () => {
    const w = world({ questions: [{ id: "q1", text: "Which sidebar?", resolved: false }], ui: false });
    w.runs.set("run-plan0001-0000000a", "done");
    await seed();
    const d = deps(w);
    await advanceAuto(TASK_ID, d, notes);
    expect(record()).toMatchObject({ status: "needs-you", auto: { phase: "plan", waiting: { kind: "questions", next: "baseline" } } });
    await advanceAuto(TASK_ID, d, notes);
    expect(w.dispatched).toHaveLength(0);

    w.questions[0].resolved = true;
    await advanceAuto(TASK_ID, d, notes);
    // Not a UI change: no before video, straight to implement.
    expect(record()).toMatchObject({ status: "running", auto: { phase: "implement" } });
    expect(d.prepareTaskQa).not.toHaveBeenCalled();
  });

  it("waits for every answer, then resumes by polling without a Retry or another user action", async () => {
    const state = world({ questions: [{ id: "q1", text: "Keep the result?", resolved: false }, { id: "q2", text: "Log it?", resolved: false }], ui: false });
    state.runs.set("run-plan0001-0000000a", "done");
    await seed();
    const dependencies = deps(state);
    await advanceAuto(TASK_ID, dependencies, notes);
    expect(record().status).toBe("needs-you");
    state.questions[0].resolved = true;
    await advanceAuto(TASK_ID, dependencies, notes);
    expect(record().status).toBe("needs-you");
    expect(dependencies.dispatch).not.toHaveBeenCalled();
    state.questions[1].resolved = true;
    await advanceAuto(TASK_ID, dependencies, notes);
    expect(record()).toMatchObject({ status: "running", auto: { phase: "implement" } });
    expect(dependencies.dispatch).toHaveBeenCalledTimes(1);
    await advanceAuto(TASK_ID, dependencies, notes);
    expect(dependencies.dispatch).toHaveBeenCalledTimes(1);
  });

  it("stops at Needs you with what the fixing reviewer left, without an implementer fix run; Retry reviews again", async () => {
    const w = world({ url: null });
    await seed((r) => { r.auto!.phase = "verify"; r.auto!.verify = {}; r.auto!.work = { cwd: "/repo/app" }; });
    const d = deps(w);
    await advanceAuto(TASK_ID, d, notes);
    expect(w.dispatched.at(-1)!.prompt).toContain("fix every must-fix finding yourself");
    w.bugs = [{ id: "b1", status: "open", title: "Needs a product decision on the sidebar width" }];
    finishLatest(w); // review: fixed the rest, left one it can't fix
    await advanceAuto(TASK_ID, d, notes);
    expect(record().auto!.verify).toMatchObject({ reviewDone: true, qaKind: "native", qaRunId: expect.any(String) });
    expect(w.dispatched.map((run) => run.action)).toEqual(["review", "qa"]);
    finishLatest(w); // native QA: leftover review bug still needs the user
    await advanceAuto(TASK_ID, d, notes);
    expect(record()).toMatchObject({ status: "needs-you", auto: { phase: "verify", round: 0, waiting: { kind: "failure", reason: expect.stringContaining("sidebar width") } } });
    expect(w.dispatched.map((run) => run.action)).toEqual(["review", "qa"]);

    await retryAuto(TASK_ID, "retry-key-000002", "http://localhost:1337", notes, () => true);
    w.bugs = [];
    await advanceAuto(TASK_ID, d, notes);
    expect(w.dispatched.map((run) => run.action)).toEqual(["review", "qa", "review"]);
  });

  it("loops Jev bugs into at most two fix rounds, then waits at the cap; Retry grants one more", async () => {
    const w = world();
    await seed((r) => { r.auto!.phase = "verify"; r.auto!.verify = {}; r.auto!.work = { cwd: "/repo/app" }; r.auto!.baselineIssue = "not needed"; });
    const d = deps(w);
    const reviewThenQa = async () => {
      await advanceAuto(TASK_ID, d, notes);
      finishLatest(w); // review
      await advanceAuto(TASK_ID, d, notes);
      finishQa(w, record().auto!.verify!.qaRunId!, 1);
      await advanceAuto(TASK_ID, d, notes);
    };
    for (const round of [1, 2]) {
      await reviewThenQa();
      expect(record().auto).toMatchObject({ phase: "fix", round, findings: ["QA: sidebar overlaps the board failed"] });
      expect(w.dispatched.at(-1)!.prompt).toContain(`Fix round ${round} of 2`);
      finishLatest(w); // fix
      await advanceAuto(TASK_ID, d, notes);
      expect(record().auto!.phase).toBe("verify");
    }
    await reviewThenQa(); // third QA: still a bug
    expect(record()).toMatchObject({ status: "needs-you", auto: { phase: "verify", round: 2, waiting: { kind: "cap" } } });

    await retryAuto(TASK_ID, "retry-key-000001", "http://localhost:1337", notes, () => true);
    await advanceAuto(TASK_ID, d, notes);
    expect(record().auto).toMatchObject({ phase: "fix", round: 3, maxRounds: 3 });
  });

  it("follows a failed run the user resumed in the agent, then carries on from its result", async () => {
    const w = world();
    await seed((r) => { r.auto!.phase = "implement"; });
    const runs: Array<{ runId: string; role?: string; status: TaskAgentRunStatus; startedAt: string }> = [];
    const d = deps(w, { taskRuns: () => runs });
    await advanceAuto(TASK_ID, d, notes);
    const failed = record().auto!.runs.at(-1)!.runId;
    finishLatest(w, "failed");
    await advanceAuto(TASK_ID, d, notes);
    expect(record().status).toBe("needs-you");

    // the user answers in the agent: the same run is live again.
    w.runs.set(failed, "running");
    runs.push({ runId: failed, role: "implement", status: "running", startedAt: new Date(0).toISOString() });
    await advanceAuto(TASK_ID, d, notes);
    expect(record()).toMatchObject({ status: "running", auto: { phase: "implement" } });
    expect(record().auto!.waiting).toBeUndefined();
  });

  it("follows a failed review resumed in Paseo without launching a duplicate", async () => {
    const w = world({ ui: false });
    const reviewId = "run-review01-0000000a";
    const runs: Array<{ runId: string; role: string; status: TaskAgentRunStatus; startedAt: string }> = [{ runId: reviewId, role: "review", status: "failed", startedAt: new Date(0).toISOString() }];
    await seed((r) => {
      r.auto!.phase = "verify";
      r.auto!.runs.push({ runId: reviewId, phase: "verify", round: 0, attempt: 0, at: new Date().toISOString() });
      r.auto!.verify = { reviewRunId: reviewId, qaSkipped: "Not UI" };
    });
    w.runs.set(reviewId, "failed");
    const d = deps(w, { taskRuns: () => runs });
    await advanceAuto(TASK_ID, d, notes);
    runs[0].status = "running";
    w.runs.set(reviewId, "running");
    await advanceAuto(TASK_ID, d, notes);
    expect(record().status).toBe("running");
    expect(d.dispatch).not.toHaveBeenCalled();
    w.runs.set(reviewId, "done");
    await advanceAuto(TASK_ID, d, notes);
    expect(record().status).toBe("ready-for-review");
  });

  it("cancels a review that finishes dispatching after Manual was chosen", async () => {
    const w = world();
    await seed((r) => { r.auto!.phase = "verify"; });
    const d = deps(w, { dispatch: vi.fn(async () => {
      await mutateOrchestration(TASK_ID, null, (r) => ({ ...r!, status: "paused-manual" }), notes);
      return { spec: { id: "run-review01-0000000a" } } as unknown as AgentRun;
    }) });
    await advanceAuto(TASK_ID, d, notes);
    expect(d.cancelRun).toHaveBeenCalledWith("run-review01-0000000a");
    expect(record().runIds).toContain("run-review01-0000000a");
    expect(record().status).toBe("paused-manual");
  });

  it("re-runs only QA from a finished task, as a new attempt that keeps the review", async () => {
    await seed((r) => { r.status = "ready-for-review"; r.auto!.phase = "ready"; r.auto!.verify = { reviewRunId: "run-rev", reviewDone: true, qaSkipped: "No preview: none" }; });
    await rerunVerification(TASK_ID, "qa", "rerun-key-000001", notes);
    expect(record()).toMatchObject({ status: "starting", auto: { phase: "verify", attempt: 1, verify: { reviewRunId: "run-rev", reviewDone: true } } });
    expect(record().auto!.verify!.qaSkipped).toBeUndefined();
    await expect(rerunVerification(TASK_ID, "review", "rerun-key-000002", notes)).rejects.toThrow(/already running/);
  });

  it("stops with a clear failure and drops the pin when the task's checkout and branch are gone", async () => {
    const w = world();
    await seed((r) => { r.auto!.phase = "verify"; r.auto!.work = { cwd: "/gone", worktree: { path: "/gone", branch: "devhub/agent/x", repoRoot: "/repo/app" } }; });
    await advanceAuto(TASK_ID, deps(w, { restoreWork: async () => "gone" }), notes);
    expect(record()).toMatchObject({ status: "needs-you", auto: { waiting: { kind: "failure", reason: expect.stringContaining("checkout and branch are gone") } } });
    expect(record().auto!.work).toBeUndefined();
    expect(record().auto!.phase).toBe("implement");
    const d = deps(w);
    await retryAuto(TASK_ID, "retry-missing-work", "http://fixture", notes, () => true);
    await advanceAuto(TASK_ID, d, notes);
    expect(w.dispatched.at(-1)?.action).toBe("implement");
  });

  it("keeps the pinned work when restoring its existing branch fails", async () => {
    const w = world();
    const work = { cwd: "/repo/missing", worktree: { path: "/repo/missing", branch: "task", repoRoot: "/repo/app" } };
    await seed((r) => { r.auto!.phase = "verify"; r.auto!.work = work; });
    const d = deps(w, { restoreWork: async () => { throw new Error("branch is already checked out elsewhere"); } });
    await advanceAuto(TASK_ID, d, notes);
    expect(record()).toMatchObject({ status: "needs-you", auto: { work, waiting: { kind: "failure", reason: expect.stringContaining("already checked out") } } });
    expect(d.dispatch).not.toHaveBeenCalled();
  });

  it("treats a stopped run that left questions in the note as waiting for answers, not failed", async () => {
    const w = world({ questions: [{ id: "q1", text: "Which scope?", resolved: false }, { id: "q2", text: "Who owns it?", resolved: false }] });
    await seed((r) => { r.auto!.phase = "plan"; });
    const d = deps(w);
    await advanceAuto(TASK_ID, d, notes);
    finishLatest(w, "paused");
    await advanceAuto(TASK_ID, d, notes);
    expect(record()).toMatchObject({ status: "needs-you", auto: { waiting: { kind: "questions", reason: expect.stringContaining("2 open questions"), next: "plan" } } });
    // Answering both runs the same step again, as a new attempt.
    w.questions.forEach((question) => { question.resolved = true; });
    await advanceAuto(TASK_ID, d, notes);
    expect(record().auto).toMatchObject({ phase: "plan", attempt: 1 });
  });

  // Shipped regression: every answer started a new chat on the heavy tier, as if the run had failed.
  it("continues the stopped chat on the same tier once its questions are answered", async () => {
    const w = world({ questions: [{ id: "q1", text: "Which AWS profile?", resolved: false }] });
    await seed((r) => { r.auto!.phase = "implement"; r.auto!.createPr = true; });
    const d = deps(w, {
      runConversation: (runId) => `chat-${runId}`,
      pickTier: async ({ record: current }) => ({ tier: (current.auto?.tierAttempt ?? current.auto?.attempt ?? 0) > 0 ? "heavy" : "mid", reason: "fixture" }),
    });
    await advanceAuto(TASK_ID, d, notes);
    const asked = finishLatest(w, "paused");
    await advanceAuto(TASK_ID, d, notes);
    expect(record()).toMatchObject({ status: "needs-you", auto: { waiting: { kind: "questions" } } });
    w.questions[0].resolved = true;
    await advanceAuto(TASK_ID, d, notes);
    expect(w.dispatched.map((run) => run.tier)).toEqual(["mid", "mid"]);
    expect(w.dispatched.at(-1)).toMatchObject({ action: "implement", resumeSessionId: `chat-${asked}`, prompt: expect.stringContaining("This continues your earlier run") });
  });

  // Shipped regression: an implement run ended mid-build with nothing committed, and the PR step failed twice on it.
  it("sends uncommitted implement work back once before the PR step, then stops at Needs you", async () => {
    const w = world();
    await seed((r) => { r.auto!.phase = "implement"; r.auto!.createPr = true; });
    const d = deps(w, { workChanged: async () => true, uncommittedFiles: async () => ["app/sidebar.tsx"], runConversation: (runId) => `chat-${runId}` });
    await advanceAuto(TASK_ID, d, notes);
    const first = finishLatest(w);
    await advanceAuto(TASK_ID, d, notes);
    expect(record().auto).toMatchObject({ phase: "implement", attempt: 1 });
    expect(w.dispatched.at(-1)).toMatchObject({ action: "implement", resumeSessionId: `chat-${first}`, prompt: expect.stringContaining("Uncommitted: app/sidebar.tsx") });
    finishLatest(w);
    await advanceAuto(TASK_ID, d, notes);
    expect(record()).toMatchObject({ status: "needs-you", auto: { phase: "implement", waiting: { kind: "failure", reason: expect.stringContaining("asked to commit once already") } } });
    expect(w.dispatched.map((run) => run.action)).toEqual(["implement", "implement"]);
  });

  // Shipped regression: Retry on review findings re-reviewed the same code; one task ran nine ten-minute reviews.
  it("sends unchanged work's review findings to a fix round on Retry, and reviews again only after the code changed", async () => {
    for (const changedSinceReview of [false, true]) {
      const w = world({ url: null });
      let fingerprint = "tree-1";
      await seed((r) => { r.auto!.phase = "verify"; r.auto!.verify = {}; r.auto!.work = { cwd: "/repo/app" }; });
      const d = deps(w, { workFingerprint: async () => fingerprint });
      await advanceAuto(TASK_ID, d, notes);
      w.bugs = [{ id: "b1", status: "open", title: "Needs a product decision on the sidebar width" }];
      finishLatest(w); // review
      await advanceAuto(TASK_ID, d, notes);
      finishLatest(w); // native QA
      await advanceAuto(TASK_ID, d, notes);
      expect(record()).toMatchObject({ status: "needs-you", auto: { findingsFingerprint: "tree-1", waiting: { reason: expect.stringContaining("Retry sends it to a fix round") } } });

      if (changedSinceReview) fingerprint = "tree-2";
      await retryAuto(TASK_ID, `retry-key-${changedSinceReview}`, "http://localhost:1337", notes, () => true);
      await advanceAuto(TASK_ID, d, notes);
      expect(w.dispatched.map((run) => run.action)).toEqual(["review", "qa", changedSinceReview ? "review" : "implement"]);
      if (!changedSinceReview) expect(record().auto).toMatchObject({ phase: "fix", round: 1, findings: [expect.stringContaining("sidebar width")] });
      await deleteOrchestration(TASK_ID, notes);
    }
  });

  it("finishes a report-only implementation without a PR, review or QA", async () => {
    const w = world();
    await seed((r) => { r.auto!.phase = "implement"; });
    const d = deps(w, { workChanged: async () => false });
    await advanceAuto(TASK_ID, d, notes);
    finishLatest(w, "done");
    await advanceAuto(TASK_ID, d, notes);
    expect(record()).toMatchObject({ status: "ready-for-review", auto: { phase: "ready" }, lastError: expect.stringContaining("No code changed") });
    expect(w.dispatched.map((entry) => entry.action)).toEqual(["implement"]);
    expect(w.noteStatuses.at(-1)).toBe("done");
    expect(d.prepareTaskQa).not.toHaveBeenCalled();
  });

  it("does not complete unchanged work with an unresolved bug", async () => {
    const w = world({ bugs: [{ id: "bug", status: "open", title: "Delivery is unverified" }] });
    await seed((r) => { r.auto!.phase = "implement"; });
    const d = deps(w, { workChanged: async () => false });
    await advanceAuto(TASK_ID, d, notes);
    finishLatest(w, "done");
    await advanceAuto(TASK_ID, d, notes);
    expect(record().status).toBe("needs-you");
    expect(w.noteStatuses).not.toContain("done");
  });

  it("does not complete unchanged work after switching to Manual during the diff check", async () => {
    const w = world();
    await seed((r) => { r.auto!.phase = "implement"; });
    const d = deps(w, { workChanged: async () => {
      await mutateOrchestration(TASK_ID, null, (r) => ({ ...r!, status: "paused-manual" }), notes);
      return false;
    } });
    await advanceAuto(TASK_ID, d, notes);
    finishLatest(w, "done");
    await advanceAuto(TASK_ID, d, notes);
    expect(record().status).toBe("paused-manual");
    expect(w.noteStatuses).not.toContain("done");
  });

  it("persists completion in the task, note and workflow for work without a PR", async () => {
    vi.stubEnv("NOTES_DIR", notes);
    vi.stubEnv("TASKS_DIR", path.join(root, "tasks"));
    vi.stubEnv("DEVHUB_CONFIG_DIR", path.join(root, "config"));
    try {
      const storage = await import("../../domains/tasks/storage");
      const { readWorkflow } = await import("../workflows/store");
      const { updateTaskNoteSections } = await import("../../domains/tasks/task-note-sections");
      const saved = await storage.addTask("Verify configuration", "2026-10-17");
      const actual = autoDeps({} as Parameters<typeof autoDeps>[0], notes);
      await actual.setNoteStatus(saved, saved.startDate, "done");
      expect(storage.getTasks().find((item) => item.id === saved.id)?.done).toBe(true);
      expect(updateTaskNoteSections({ taskId: saved.id }, { op: "read" }).view.meta?.status).toBe("done");
      expect(readWorkflow(saved.id).status).toBe("complete");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("detects a new untracked UI file as work that needs verification", async () => {
    const repo = path.join(root, "repo");
    const hooks = path.join(root, "hooks");
    fs.mkdirSync(repo);
    fs.mkdirSync(hooks);
    await execExternal("git", ["init", "-q"], { cwd: repo });
    await execExternal("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgSign=false", "-c", `core.hooksPath=${hooks}`, "commit", "--allow-empty", "-qm", "baseline"], { cwd: repo });
    const actual = autoDeps({} as Parameters<typeof autoDeps>[0], notes);
    expect(await actual.workChanged?.({ cwd: repo })).toBe(false);
    fs.mkdirSync(path.join(repo, "app"));
    fs.writeFileSync(path.join(repo, "app", "page.tsx"), "export default function Page() { return null; }\n");
    expect(await actual.workChanged?.({ cwd: repo })).toBe(true);
    expect(await actual.detectUi({ task, markdown: null, work: { cwd: repo } })).toMatchObject({ detected: true });
  });

  it("still opens the draft PR when files changed, or git can't say", async () => {
    for (const changed of [true, null]) {
      const w = world();
      await seed((r) => { r.auto!.phase = "implement"; r.auto!.createPr = true; });
      const d = deps(w, { workChanged: async () => changed });
      await advanceAuto(TASK_ID, d, notes);
      finishLatest(w, "done");
      await advanceAuto(TASK_ID, d, notes);
      expect(record().auto!.phase).toBe("draft-pr");
    }
  });

  it("waits at Needs you when a run fails, and Retry re-runs it on a fresh request", async () => {
    const w = world();
    await seed((r) => { r.auto!.phase = "implement"; });
    const d = deps(w);
    await advanceAuto(TASK_ID, d, notes);
    finishLatest(w, "failed");
    await advanceAuto(TASK_ID, d, notes);
    expect(record()).toMatchObject({ status: "needs-you", auto: { waiting: { kind: "failure", reason: expect.stringContaining("Implement run failed") } } });
    expect(w.noteStatuses.at(-1)).toBe("needs-you");

    await retryAuto(TASK_ID, "retry-key-000002", "http://localhost:1337", notes, () => true, "Use a longer timeout");
    await advanceAuto(TASK_ID, d, notes);
    expect(record().auto).toMatchObject({ phase: "implement", attempt: 1, recoveryGuidance: { text: "Use a longer timeout", phase: "implement", attempt: 1 } });
    expect(w.dispatched.at(-1)?.prompt).toContain("Use a longer timeout");
    expect(w.dispatched.map((item) => item.requestId)).toEqual([`storyboard-auto-${TASK_ID}-${record().auto!.cycleId}-implement-r0-a0`, `storyboard-auto-${TASK_ID}-${record().auto!.cycleId}-implement-r0-a1`]);
  });

  it("retries checkout contention without escalating the model or repeating the plan", async () => {
    const w = world({ ui: false });
    await seed((current) => { current.auto!.phase = "implement"; current.tiers = DEFAULT_MODEL_TIERS; });
    const d = deps(w, { runError: () => "Paseo has active work in this checkout. Wait for it or enable an isolated worktree." });
    await advanceAuto(TASK_ID, d, notes);
    finishLatest(w, "failed");
    await advanceAuto(TASK_ID, d, notes);
    expect(record().auto?.waiting?.reason).toContain("Paseo has active work");
    await retryAuto(TASK_ID, "retry-checkout", "http://localhost:1337", notes, () => true);
    expect(record().auto).toMatchObject({ phase: "implement", attempt: 1, tierAttempt: 0 });
    const tier = await autoDeps({} as Parameters<typeof autoDeps>[0], notes).pickTier({ record: record(), phase: "implement" });
    expect(tier.tier).not.toBe("heavy");
    await advanceAuto(TASK_ID, d, notes);
    expect(w.dispatched.map((entry) => entry.action)).toEqual(["implement", "implement"]);
    expect(w.dispatched[0].requestId).not.toBe(w.dispatched[1].requestId);
  });

  it("keeps the tier for an existing generic failure when its run reports checkout contention", async () => {
    await seed((current) => {
      current.status = "needs-you";
      current.auto!.phase = "implement";
      current.auto!.runs.push({ runId: "run-implement-1", phase: "implement", round: 0, attempt: 0, at: new Date().toISOString() });
      current.auto!.waiting = { kind: "failure", reason: "The Implement run failed. Retry to run it again on a higher tier.", at: new Date().toISOString() };
    });
    await retryAuto(TASK_ID, "retry-legacy-contention", "http://fixture", notes, () => true, undefined, () => "Paseo has active work in this checkout.");
    expect(record().auto).toMatchObject({ phase: "implement", attempt: 1, tierAttempt: 0 });
  });

  it.each([
    ["Paseo has active work in this checkout.", 0],
    ["The implementation run failed.", 1],
  ])("counts model retries correctly when switching back to Auto: %s", async (error, expectedTierAttempt) => {
    const state = world({ ui: false });
    const auto = deps(state, { runError: () => error });
    await seed((current) => {
      current.status = "paused-manual";
      current.auto!.phase = "implement";
      current.auto!.runs.push({ runId: "run-implement-1", phase: "implement", round: 0, attempt: 0, at: new Date().toISOString() });
      current.auto!.waiting = { kind: "failure", reason: "The Implement run failed.", at: new Date().toISOString() };
    });
    await setOrchestrationMode({ action: "mode", taskId: TASK_ID, mode: "auto", idempotencyKey: "resume-implement" }, { origin: "http://fixture" }, {
      dispatch: auto.dispatch,
      findTask: async () => task,
      resolveRepos: async () => [],
      auto,
    }, notes);
    expect(record().auto).toMatchObject({ phase: "implement", attempt: 1, tierAttempt: expectedTierAttempt });
    expect(state.dispatched.at(-1)?.action).toBe("implement");
  });

  it.each([false, true])("lets an unpaused Auto worker assess the task without a separate planner and preserves an explicit planning pause (%s)", async (pauseAfterPlan) => {
    const state = world({ ui: false });
    const auto = deps(state);
    await startOrchestration({ action: "start", taskId: TASK_ID, taskDate: task.startDate, idempotencyKey: "adaptive-start", cwd: "/repo/app", worktree: false, pauseAfterPlan }, { origin: "http://fixture" }, {
      dispatch: auto.dispatch,
      findTask: async () => task,
      resolveRepos: async () => [],
      readPlanNote: () => null,
      auto,
    }, notes);
    expect(state.dispatched.map((run) => run.action)).toEqual([pauseAfterPlan ? "plan" : "implement"]);
    expect(record().launchOptions?.skipPlan === true).toBe(!pauseAfterPlan);
  });

  it.each([false, true])("keeps the initial shared plan local unless publishing is enabled (%s)", async (createPr) => {
    const state = world();
    const dispatch = deps(state).dispatch;
    await startOrchestration({ action: "start", taskId: TASK_ID, taskDate: task.startDate, idempotencyKey: "initial-shared-plan", cwd: "/repo/app", worktree: false, createPr }, { origin: "http://fixture" }, {
      dispatch,
      findTask: async () => task,
      resolveRepos: async () => [],
      inspectCheckout: async () => ({ dirty: true, activeRuns: 0 }),
      readPlanNote: () => null,
    }, notes);
    const request = vi.mocked(dispatch).mock.calls[0][0];
    expect(request).toMatchObject({ worktree: false });
    if (!createPr) {
      expect(request.prompt).toContain("Do not fetch, clone, switch branches, stage, commit, push or open a PR.");
      expect(request.prompt).not.toContain("freshly fetched default branch");
    }
  });

  it.each(["plan", "implement", "fix"] as const)("keeps local-only %s runs in the shared checkout without publishing", async (phase) => {
    const state = world({ ui: false });
    await seed((current) => { current.auto!.phase = phase; current.auto!.attempt = 1; current.launchOptions = { worktree: false }; });
    const dependencies = deps(state);
    await advanceAuto(TASK_ID, dependencies, notes);
    const request = vi.mocked(dependencies.dispatch).mock.calls[0][0];
    expect(request).toMatchObject({ worktree: false });
    if (phase === "plan") {
      expect(request.prompt).toContain("Do not fetch, clone, switch branches, stage, commit, push or open a PR.");
    } else {
      expect(request.prompt).toContain("Do not stage, commit, push or open a PR.");
      expect(request.prompt).not.toContain("then commit with a clear message");
      expect(request.prompt).not.toContain("push to the same branch");
    }
  });

  it("treats a plugin settings lock as a queue wait, not Needs you", () => {
    expect(isCapacityWait(new PluginBusyError())).toBe(true);
    expect(isCapacityWait(new Error("Plugin settings are busy. Try again."))).toBe(true);
  });

  it("uses a worktree instead of queueing when the main checkout cannot be borrowed", async () => {
    const w = world();
    await seed((r) => { r.auto!.phase = "implement"; r.auto!.createPr = true; });
    const d = deps(w, {
      enterBranch: vi.fn(async () => ({ ok: false as const, wait: `${CLEAN_CHECKOUT_WAIT}: it has changes DevHub doesn't own (theirs.ts).` })),
      checkoutWriters: () => 0,
    });
    await advanceAuto(TASK_ID, d, notes);
    expect(record().auto?.waiting).toBeUndefined();
    expect(d.dispatch).toHaveBeenCalledWith(expect.objectContaining({ worktree: true }), { defer: true });
    expect(record().checkout).toMatchObject({ mode: "worktree" });
  });

  it("still queues when another writer is using the shared checkout", async () => {
    const w = world();
    await seed((r) => { r.auto!.phase = "implement"; r.auto!.createPr = true; });
    const enterBranch = vi.fn();
    const d = deps(w, { enterBranch, checkoutWriters: () => 1 });
    await advanceAuto(TASK_ID, d, notes);
    expect(enterBranch).not.toHaveBeenCalled();
    expect(record()).toMatchObject({ status: "starting", auto: { waiting: { kind: "queued", reason: "Queued: another agent is working in this checkout. Build starts when it finishes." } } });
    expect(d.dispatch).not.toHaveBeenCalled();
  });

  it("queues when entering the task branch hits a plugin settings lock", async () => {
    const w = world();
    await seed((r) => { r.auto!.phase = "implement"; r.auto!.createPr = true; });
    const d = deps(w, { enterBranch: vi.fn(async () => { throw new PluginBusyError(); }) });
    await advanceAuto(TASK_ID, d, notes);
    expect(record()).toMatchObject({ status: "starting", auto: { waiting: { kind: "queued", reason: "Plugin settings are busy. Try again." } } });
    expect(d.dispatch).not.toHaveBeenCalled();
  });

  it("ignores a batch's stale worktree launch flag and uses the shared checkout", async () => {
    const w = world();
    await seed((r) => {
      r.batchId = "41e2744e-fe2d-42f6-953d-c8716b330585";
      r.auto!.phase = "implement";
      r.auto!.createPr = false;
      r.launchOptions = { worktree: true };
      r.checkout = { mode: "worktree", reason: "isolated worktree requested at launch", decidedAt: new Date().toISOString() };
    });
    const d = deps(w, { enterBranch: vi.fn(async () => ({ ok: true as const, branch: "devhub/task-ptf-5373", baseSha: "base-sha" })) });
    await advanceAuto(TASK_ID, d, notes);
    expect(vi.mocked(d.dispatch).mock.calls.at(-1)![0]).toMatchObject({ worktree: false, inherit: { baseSha: "base-sha" } });
    expect(d.enterBranch).toHaveBeenCalledOnce();
  });

  it("keeps an already-created batch worktree so uncommitted work is not abandoned", async () => {
    const w = world();
    const worktree = { path: "/tmp/app-PTF-5373-run", branch: "devhub/agent/app-PTF-5373-run", repoRoot: "/repo/app" };
    await seed((r) => {
      r.batchId = "41e2744e-fe2d-42f6-953d-c8716b330585";
      r.auto!.phase = "implement";
      r.launchOptions = { worktree: true };
      r.checkout = { mode: "worktree", reason: "isolated worktree requested at launch", decidedAt: new Date().toISOString() };
      r.auto!.work = { cwd: worktree.path, worktree, baseSha: "base-sha" };
    });
    const d = deps(w, { enterBranch: vi.fn(async () => ({ ok: true as const, branch: "devhub/task-ptf-5373", baseSha: "base-sha" })) });
    await advanceAuto(TASK_ID, d, notes);
    expect(vi.mocked(d.dispatch).mock.calls.at(-1)![0]).toMatchObject({ cwd: worktree.path, worktree: false, inherit: { worktree, baseSha: "base-sha" } });
    expect(d.enterBranch).not.toHaveBeenCalled();
  });

  it("removes empty inherited state when a batch retry needs a fresh isolated checkout", async () => {
    const w = world();
    await seed((r) => {
      r.batchId = "41e2744e-fe2d-42f6-953d-c8716b330585";
      r.auto!.phase = "implement"; r.auto!.attempt = 1;
      r.auto!.runs.push({ runId: "run-impl0001-0000000a", phase: "implement", round: 0, attempt: 0, at: new Date().toISOString() });
    });
    const d = deps(w, {
      runWork: () => ({ cwd: "/repo/app", baseSha: "old-base" }),
      enterBranch: vi.fn(async () => ({ ok: false as const, wait: `${CLEAN_CHECKOUT_WAIT}: the checkout is on another task's branch.` })),
    });
    await advanceAuto(TASK_ID, d, notes);
    const input = vi.mocked(d.dispatch).mock.calls.at(-1)![0];
    expect(input).toMatchObject({ cwd: "/repo/app", worktree: true });
    expect(input.inherit).toBeUndefined();
  });

  it("uses a worktree for a PR Build when the main checkout isn't clean, instead of queueing", async () => {
    const w = world();
    await seed((r) => { r.auto!.phase = "implement"; r.auto!.createPr = true; });
    const wait = "Waiting for a clean checkout on main: it has changes DevHub doesn't own (src/a.ts).";
    const d = deps(w, { enterBranch: vi.fn(async () => ({ ok: false as const, wait })) });
    await advanceAuto(TASK_ID, d, notes);
    expect(record().auto?.waiting).toBeUndefined();
    expect(d.dispatch).toHaveBeenCalledWith(expect.objectContaining({ worktree: true }), { defer: true });
    expect(record().checkout).toMatchObject({ mode: "worktree" });
  });

  it("keeps Build's checkout decision when Build is retried, so the label doesn't flip mid-run", async () => {
    const w = world();
    await seed((r) => { r.auto!.phase = "implement"; });
    const choices = [{ mode: "worktree" as const, reason: "task looks large" }, { mode: "checkout" as const, reason: "clean" }];
    const chooseCheckout = vi.fn(async () => ({ ...choices.shift()!, decidedAt: new Date().toISOString() }));
    const d = deps(w, { chooseCheckout });
    await advanceAuto(TASK_ID, d, notes);
    expect(record().checkout).toMatchObject({ mode: "worktree", reason: "task looks large" });
    finishLatest(w, "failed");
    await advanceAuto(TASK_ID, d, notes);
    await retryAuto(TASK_ID, "retry-key-000003", "http://localhost:1337", notes, () => true);
    await advanceAuto(TASK_ID, d, notes);
    expect(record().auto).toMatchObject({ phase: "implement", attempt: 1 });
    expect(chooseCheckout).toHaveBeenCalledTimes(1);
    expect(record().checkout).toMatchObject({ mode: "worktree", reason: "task looks large" });
  });

  it.each(["checkout has uncommitted changes", "1 other run active on this repo"])("refuses a checkout retry when %s, then resumes once safe", async (reason) => {
    const w = world({ heavy: 1 });
    await seed((r) => { r.auto!.phase = "implement"; });
    const decidedAt = new Date().toISOString();
    const chooseCheckout = vi.fn()
      .mockResolvedValueOnce({ mode: "checkout", reason: "clean", decidedAt })
      .mockResolvedValueOnce({ mode: "worktree", reason, decidedAt })
      .mockResolvedValueOnce({ mode: "checkout", reason: "clean", decidedAt });
    const d = deps(w, { chooseCheckout });
    await advanceAuto(TASK_ID, d, notes);
    finishLatest(w, "failed");
    await advanceAuto(TASK_ID, d, notes);
    await retryAuto(TASK_ID, "retry-key-unsafe", "http://localhost:1337", notes, () => true);
    await advanceAuto(TASK_ID, d, notes);
    expect(d.dispatch).toHaveBeenCalledTimes(1);
    expect(record()).toMatchObject({ status: "needs-you", checkout: { mode: "checkout" }, auto: { waiting: { kind: "failure", reason: expect.stringContaining(reason) } } });
    await retryAuto(TASK_ID, "retry-key-safe", "http://localhost:1337", notes, () => true);
    await advanceAuto(TASK_ID, d, notes);
    expect(d.dispatch).toHaveBeenCalledTimes(2);
    expect(vi.mocked(d.dispatch).mock.calls.at(-1)![0]).toMatchObject({ cwd: "/repo/app", worktree: false });
  });

  it("is idempotent: concurrent pollers and a lost write dispatch one run", async () => {
    const w = world();
    await seed((r) => { r.auto!.phase = "implement"; });
    const d = deps(w);
    await Promise.all([advanceAuto(TASK_ID, d, notes), advanceAuto(TASK_ID, d, notes)]);
    expect(new Set(w.byRequest.values()).size).toBe(1);
    expect(record().auto!.runs.filter((run) => run.phase === "implement")).toHaveLength(1);

    // Restart between dispatch and write: the record forgot the run, the request ID did not.
    await mutateOrchestration(TASK_ID, null, (current) => { current!.auto!.runs = current!.auto!.runs.filter((run) => run.phase !== "implement"); current!.runIds = ["run-plan0001-0000000a"]; return current; }, notes);
    await advanceAuto(TASK_ID, deps(w), notes);
    expect(record().auto!.runs.filter((run) => run.phase === "implement").map((run) => run.runId)).toEqual([...w.byRequest.values()]);
  });

  it("queues while two heavy jobs run, then dispatches", async () => {
    const w = world({ heavy: 2 });
    await seed((r) => { r.auto!.phase = "implement"; });
    const d = deps(w);
    await advanceAuto(TASK_ID, d, notes);
    expect(record()).toMatchObject({ status: "starting", auto: { waiting: { kind: "queued" } } });
    expect(w.dispatched).toHaveLength(0);
    w.heavy = 1;
    await advanceAuto(TASK_ID, d, notes);
    expect(record()).toMatchObject({ status: "running" });
    expect(record().auto!.waiting).toBeUndefined();
  });

  it("leaves Manual alone and never advances a record from before auto mode until it is retried", async () => {
    const w = world();
    w.runs.set("run-plan0001-0000000a", "done");
    await seed((r) => { r.status = "paused-manual"; });
    await advanceAuto(TASK_ID, deps(w), notes);
    expect(w.dispatched).toHaveLength(0);

    await mutateOrchestration(TASK_ID, null, (current) => { delete current!.auto; current!.status = "running"; return current; }, notes);
    await advanceAuto(TASK_ID, deps(w), notes);
    expect(record().auto).toBeUndefined();
    await retryAuto(TASK_ID, "retry-key-000003", "http://localhost:1337", notes, () => true);
    expect(record().auto).toMatchObject({ phase: "baseline", runs: [{ runId: "run-plan0001-0000000a", phase: "plan" }] });
  });

  it("the card's UI toggle wins over detection", async () => {
    const w = world({ ui: false });
    w.runs.set("run-plan0001-0000000a", "done");
    await seed();
    await setUiOverride(TASK_ID, true, notes);
    const d = deps(w);
    await advanceAuto(TASK_ID, d, notes);
    expect(record().auto).toMatchObject({ phase: "baseline", ui: { detected: false, override: true } });
    expect(d.prepareTaskQa).toHaveBeenCalled();
  });

  it("dispatches on the tier auto mode picked and records why on the run", async () => {
    const w = world();
    await seed((r) => { r.auto!.phase = "implement"; r.auto!.attempt = 1; });
    await advanceAuto(TASK_ID, deps(w, { pickTier: async () => ({ tier: "heavy", reason: "↑ mid → heavy: retry after a failed run" }) }), notes);
    expect(w.dispatched.at(-1)).toMatchObject({ tier: "heavy", tierReason: "↑ mid → heavy: retry after a failed run" });
    expect(record().auto!.runs.at(-1)).toMatchObject({ phase: "implement", tier: "heavy", tierReason: "↑ mid → heavy: retry after a failed run" });
  });

  it("waits while DevHub starts the repo's preview, records the before video, then stops it", async () => {
    const w = world({ url: null });
    w.runs.set("run-plan0001-0000000a", "done");
    await seed();
    let preview: { url: string | null; state: "starting" | "started"; reason: string } = { url: null, state: "starting", reason: "Starting the dev server: npm run dev" };
    const d = deps(w, { resolvePreview: vi.fn(async () => preview) });

    await advanceAuto(TASK_ID, d, notes);
    await advanceAuto(TASK_ID, d, notes);
    expect(record().auto).toMatchObject({ phase: "baseline", preview: { state: "starting" } });
    expect(record().auto!.baselineQaRunId).toBeUndefined();

    preview = { url: "http://localhost:4100/", state: "started", reason: "DevHub started the preview at http://localhost:4100/." };
    await advanceAuto(TASK_ID, d, notes);
    expect(record().auto).toMatchObject({ baselineQaRunId: "qa-1-baseline", preview: { state: "started", url: "http://localhost:4100/" } });
    expect(d.prepareTaskQa).toHaveBeenCalledWith(expect.objectContaining({ baseline: true, targetUrl: "http://localhost:4100/" }), notes);

    finishQa(w, "qa-1-baseline");
    await advanceAuto(TASK_ID, d, notes);
    expect(record().auto!.phase).toBe("implement");
    expect(d.stopPreview).toHaveBeenCalledWith(TASK_ID);
  });

  it("preserves the preview ownership refusal in the task card summary", async () => {
    await seed((r) => { r.auto!.preview = { state: "none", reason: PREVIEW_OWNERSHIP_REFUSED }; });
    expect(summariseOrchestration(record()).auto?.preview?.reason).toBe(PREVIEW_OWNERSHIP_REFUSED);
  });

  it("skips Jev with a no-preview reason instead of blocking", async () => {
    const w = world({ url: null });
    w.runs.set("run-plan0001-0000000a", "done");
    await seed();
    const d = deps(w);
    await advanceAuto(TASK_ID, d, notes);
    expect(record().auto).toMatchObject({ phase: "implement", preview: { state: "none", reason: "The task has no preview URL." } });
    expect(d.prepareTaskQa).not.toHaveBeenCalled();
  });

  it("dispatches native QA with action qa when a UI change has no preview, instead of skipping", async () => {
    const w = world({ url: null });
    await seed((current) => {
      current.auto!.phase = "verify";
      current.auto!.work = { cwd: "/repo/app" };
      current.auto!.verify = { reviewRunId: "run-rev", reviewDone: true };
      current.runIds.push("run-rev");
    });
    w.runs.set("run-rev", "done");
    const d = deps(w);
    await advanceAuto(TASK_ID, d, notes);
    expect(d.prepareTaskQa).not.toHaveBeenCalled();
    expect(record().auto!.verify).toMatchObject({ qaRunId: expect.any(String), qaKind: "native" });
    expect(record().auto!.verify!.qaSkipped).toBeUndefined();
    expect(w.dispatched.at(-1)).toMatchObject({ action: "qa", requestId: expect.stringMatching(/-qa$/) });
    expect(w.dispatched.at(-1)!.prompt).toContain("You are the QA phase");
    expect(w.dispatched.at(-1)!.prompt).toContain("xcrun simctl boot");
  });

  it("refreshes an obsolete UI classification after its QA worker stops without repeating review", async () => {
    const w = world({ ui: false, url: null });
    await seed((current) => {
      current.auto!.phase = "verify";
      current.auto!.ui = { detected: true, reason: "changes apps/cms-feedback-api/src/feedback/feedback.controller.ts" };
      current.auto!.preview = { state: "none", reason: "The managed preview is unavailable." };
      current.auto!.verify = { reviewRunId: "run-review", reviewDone: true, qaRunId: "run-qa", qaKind: "native" };
      current.runIds.push("run-review", "run-qa");
    });
    w.runs.set("run-qa", "running");
    const finishVerification = vi.fn(async () => "wait" as const);
    const d = deps(w, {
      detectUi: async () => detectUiChange({ changedFiles: ["apps/cms-feedback-api/src/feedback/feedback.controller.ts"] }),
      finishVerification,
    });
    await advanceAuto(TASK_ID, d, notes);
    expect(record().auto!.verify?.qaRunId).toBe("run-qa");
    expect(d.cancelRun).not.toHaveBeenCalled();
    expect(finishVerification).not.toHaveBeenCalled();

    w.runs.set("run-qa", "done");
    await advanceAuto(TASK_ID, d, notes);
    expect(record().auto).toMatchObject({ ui: { detected: false }, verify: { reviewRunId: "run-review", reviewDone: true, qaSkipped: expect.stringContaining("not a UI change") } });
    expect(record().auto!.verify?.qaRunId).toBeUndefined();
    expect(record().auto!.verify?.qaDone).toBeUndefined();
    expect(record().auto!.preview).toBeUndefined();
    expect(record().runIds).toContain("run-qa");
    expect(d.dispatch).not.toHaveBeenCalled();
    expect(finishVerification).toHaveBeenCalled();
  });

  it.each(["explicit UI", "open findings", "unfinished review"] as const)("does not discard cached native QA with %s", async (boundary) => {
    const w = world({ ui: false });
    if (boundary === "open findings") w.bugs = [{ id: "qa-bug", title: "User save fails", status: "open" }];
    await seed((current) => {
      current.auto!.phase = "verify";
      current.auto!.maxRounds = 0;
      current.auto!.ui = { detected: true, reason: "old source heuristic", ...(boundary === "explicit UI" ? { override: true } : {}) };
      current.auto!.verify = { reviewRunId: "run-review", reviewDone: boundary !== "unfinished review", qaRunId: "run-qa", qaKind: "native" };
    });
    w.runs.set("run-qa", "done");
    w.runs.set("run-review", "running");
    const finishVerification = vi.fn(async () => "wait" as const);
    await advanceAuto(TASK_ID, deps(w, { finishVerification }), notes);
    expect(record().auto!.verify).toMatchObject({ qaRunId: "run-qa", qaDone: true });
    expect(record().auto!.verify?.qaSkipped).toBeUndefined();
    if (boundary === "explicit UI") expect(record().auto!.ui?.override).toBe(true);
    else if (boundary === "open findings") {
      expect(record().auto!.waiting?.kind).toBe("cap");
      expect(finishVerification).not.toHaveBeenCalled();
    } else {
      expect(record().auto!.phase).toBe("verify");
      expect(finishVerification).not.toHaveBeenCalled();
    }
  });

  it.each(["blocked", "failed"] as const)("rechecks obsolete preview QA while preserving a %s result", async (status) => {
    const w = world({ ui: false });
    await seed((current) => {
      current.auto!.phase = "verify";
      current.auto!.ui = { detected: true, reason: "old source heuristic" };
      current.auto!.verify = { reviewRunId: "run-review", reviewDone: true, qaRunId: "qa-old", qaKind: "preview" };
    });
    const finishVerification = vi.fn(async () => "wait" as const);
    await advanceAuto(TASK_ID, deps(w, {
      detectUi: async () => detectUiChange({ changedFiles: ["apps/cms-feedback-api/src/feedback/feedback.controller.ts"] }),
      qaResult: async () => ({ finished: true, status, bugs: 0, failing: ["Browser unavailable"] }),
      finishVerification,
    }), notes);
    if (status === "blocked") {
      expect(record().auto!.verify?.qaSkipped).toContain("not a UI change");
      expect(record().auto!.verify?.qaDone).toBeUndefined();
      expect(finishVerification).toHaveBeenCalled();
    } else {
      expect(record().auto!.verify?.qaRunId).toBe("qa-old");
      expect(record().auto!.verify?.qaSkipped).toBeUndefined();
      expect(record().status).toBe("needs-you");
      expect(finishVerification).not.toHaveBeenCalled();
    }
  });

  it("keeps an explicit UI override set while cached classification is being refreshed", async () => {
    const w = world({ ui: false });
    await seed((current) => {
      current.auto!.phase = "verify";
      current.auto!.ui = { detected: true, reason: "old source heuristic" };
      current.auto!.verify = { reviewRunId: "run-review", reviewDone: true, qaRunId: "run-qa", qaKind: "native" };
    });
    w.runs.set("run-qa", "done");
    const finishVerification = vi.fn(async () => "wait" as const);
    await advanceAuto(TASK_ID, deps(w, {
      detectUi: async () => {
        await setUiOverride(TASK_ID, true, notes);
        return detectUiChange({ changedFiles: ["apps/cms-feedback-api/src/feedback/feedback.controller.ts"] });
      },
      finishVerification,
    }), notes);
    expect(record().auto!.ui).toMatchObject({ detected: false, override: true });
    expect(record().auto!.verify).toMatchObject({ qaRunId: "run-qa", qaDone: true });
    expect(record().auto!.verify?.qaSkipped).toBeUndefined();
  });

  it("keeps cached QA when the current changed-file scan is unavailable", async () => {
    const w = world({ ui: false });
    await seed((current) => {
      current.auto!.phase = "verify";
      current.auto!.ui = { detected: true, reason: "old source heuristic" };
      current.auto!.verify = { reviewRunId: "run-review", reviewDone: true, qaRunId: "qa-old", qaKind: "preview" };
    });
    const finishVerification = vi.fn(async () => "wait" as const);
    await advanceAuto(TASK_ID, deps(w, {
      detectUi: async () => detectUiChange({ changedFiles: null, planPaths: ["packages/utils/src/mongo-errors.ts"] }),
      qaResult: async () => ({ finished: true, status: "blocked", bugs: 0, failing: [] }),
      finishVerification,
    }), notes);
    expect(record().auto!.ui?.detected).toBe(true);
    expect(record().auto!.verify?.qaRunId).toBe("qa-old");
    expect(record().auto!.verify?.qaSkipped).toBeUndefined();
    expect(record().status).toBe("needs-you");
    expect(finishVerification).not.toHaveBeenCalled();
  });

  it("stops once for a task ticked done, instead of rewriting the record on every tick", async () => {
    const w = world();
    await seed((r) => { r.auto!.phase = "verify"; r.auto!.verify = {}; r.auto!.work = { cwd: "/repo/app" }; });
    const start = record().revision;
    const closed = deps(w, { findTask: vi.fn(async () => ({ ...task, done: true }) as Task) });
    await advanceAuto(TASK_ID, closed, notes);
    expect(record()).toMatchObject({ status: "paused", lastError: "The task was ticked done, so auto mode stopped." });
    expect(record().revision).toBe(start + 1);
    // Every later tick and board poll used to bump the revision 8 times (and rewrite a git-synced file each time).
    await advanceAuto(TASK_ID, closed, notes);
    await advanceAuto(TASK_ID, closed, notes);
    expect(record().revision).toBe(start + 1);
    expect(w.dispatched).toHaveLength(0);
  });

  it("does not carry on for an abandoned task, which the board no longer shows", async () => {
    const w = world();
    w.runs.set("run-plan0001-0000000a", "done");
    await seed();
    const d = deps(w, { findTask: vi.fn(async () => ({ ...task, abandonedAt: "2026-10-17T09:00:00.000Z" }) as Task) });
    await advanceAuto(TASK_ID, d, notes);
    await advanceAuto(TASK_ID, d, notes);
    expect(record()).toMatchObject({ status: "paused", lastError: "The task was abandoned, so auto mode stopped.", auto: { phase: "plan" } });
    expect(w.dispatched).toHaveLength(0);
    expect(d.prepareTaskQa).not.toHaveBeenCalled();
  });

  it("keeps admission contention queued and reuses the same request when it clears", async () => {
    const w = world({ failDispatch: "Another agent request is starting. Try again in a moment." });
    await seed((r) => { r.auto!.phase = "implement"; });
    await advanceAuto(TASK_ID, deps(w), notes);
    expect(record()).toMatchObject({ status: "starting", auto: { waiting: { kind: "queued" }, attempt: 0 } });
    w.failDispatch = undefined;
    await advanceAuto(TASK_ID, deps(w), notes);
    expect(record().status).toBe("running");
    expect(record().auto!.attempt).toBe(0);
  });
  it("queues a review refused by a full heavy-job pool instead of asking the owner, and recovers one saved as a failure", async () => {
    const full = "The shared heavy-job pool is full. Wait for an owned job to finish.";
    const w = world({ failDispatch: full });
    await seed((r) => { r.auto!.phase = "verify"; r.auto!.verify = {}; r.auto!.work = { cwd: "/repo/app" }; });
    await advanceAuto(TASK_ID, deps(w), notes);
    expect(record()).toMatchObject({ status: "starting", auto: { phase: "verify", waiting: { kind: "queued" } } });
    await mutateOrchestration(TASK_ID, null, (current) => { current!.status = "needs-you"; current!.auto!.waiting = { kind: "failure", reason: `Couldn't start the review: ${full}`, at: new Date().toISOString() }; return current; }, notes);
    w.failDispatch = undefined;
    await advanceAuto(TASK_ID, deps(w), notes);
    expect(record()).toMatchObject({ status: "running", auto: { phase: "verify", verify: { reviewRunId: expect.any(String) } } });
  });
  it("recovers admission contention saved as a failure by an older host without raising the attempt", async () => {
    const w = world();
    await seed((r) => { r.auto!.phase = "fix"; r.status = "needs-you"; r.auto!.waiting = { kind: "failure", reason: "Couldn't start Fix: Another agent request is starting. Try again in a moment.", at: new Date().toISOString() }; });
    await advanceAuto(TASK_ID, deps(w), notes);
    expect(record()).toMatchObject({ status: "running", auto: { phase: "fix", attempt: 0 } });
  });
  it("retries a dropped Paseo connection for a few minutes before calling the step failed", async () => {
    const w = world({ failDispatch: "Paseo is running but didn't answer in time. Try again in a moment." });
    await seed((r) => { r.auto!.phase = "implement"; });
    const d = deps(w);
    await advanceAuto(TASK_ID, d, notes);
    expect(record()).toMatchObject({ status: "starting", auto: { waiting: { kind: "queued", reason: expect.stringContaining("Trying again") } } });
    const firstAt = record().auto!.waiting!.at;
    await advanceAuto(TASK_ID, d, notes);
    expect(record().auto!.waiting).toMatchObject({ kind: "queued", at: firstAt });
    // Past the window it is a failure with the real reason.
    await mutateOrchestration(TASK_ID, null, (current) => { current!.auto!.waiting!.at = new Date(Date.now() - 4 * 60_000).toISOString(); return current; }, notes);
    await advanceAuto(TASK_ID, d, notes);
    expect(record()).toMatchObject({ status: "needs-you", auto: { waiting: { kind: "failure" } } });
  });

  it("puts the card in Needs you in its note when a step can't start, but not while it only queues", async () => {
    const failing = world({ failDispatch: "The agent runtime refused the run." });
    await seed((r) => { r.auto!.phase = "implement"; });
    await advanceAuto(TASK_ID, deps(failing), notes);
    expect(record()).toMatchObject({ status: "needs-you", auto: { waiting: { kind: "failure", reason: expect.stringContaining("Couldn't start Implement") } } });
    expect(failing.noteStatuses).toEqual(["needs-you"]);

    // The review of a verify phase is a start too.
    const review = world({ failDispatch: "The agent runtime refused the run." });
    await seed((r) => { r.auto!.phase = "verify"; r.auto!.verify = {}; r.auto!.work = { cwd: "/repo/app" }; });
    await advanceAuto(TASK_ID, deps(review), notes);
    expect(record().auto!.waiting).toMatchObject({ kind: "failure", reason: expect.stringContaining("Couldn't start the review") });
    expect(review.noteStatuses).toEqual(["needs-you"]);

    // A review run that ended badly is a stop too.
    const ended = world();
    ended.runs.set("run-review-0000000a", "failed");
    await seed((r) => { r.auto!.phase = "verify"; r.auto!.verify = { reviewRunId: "run-review-0000000a" }; r.auto!.work = { cwd: "/repo/app" }; });
    await advanceAuto(TASK_ID, deps(ended), notes);
    expect(record().auto!.waiting).toMatchObject({ kind: "failure", reason: "The review run failed. Retry to run it again." });
    expect(ended.noteStatuses).toEqual(["needs-you"]);

    // Waiting for a free slot is not a stop: the card keeps its column.
    const queued = world({ heavy: 2 });
    await seed((r) => { r.auto!.phase = "implement"; });
    await advanceAuto(TASK_ID, deps(queued), notes);
    expect(record().auto!.waiting).toMatchObject({ kind: "queued" });
    expect(queued.noteStatuses).toEqual([]);
  });
});

it("starts fresh agent and QA attempts after a reset", async () => {
  const w = world();
  const d = deps(w);
  await seed((r) => { r.auto!.phase = "verify"; r.auto!.work = { cwd: "/repo/app" }; });
  await advanceAuto(TASK_ID, d, notes);
  const firstReview = record().auto!.verify!.reviewRunId;
  finishLatest(w);
  await advanceAuto(TASK_ID, d, notes);
  const firstQaSource = vi.mocked(d.prepareTaskQa).mock.calls[0][0].sourceRunId;
  await deleteOrchestration(TASK_ID, notes);
  await seed((r) => { r.auto!.phase = "verify"; r.auto!.work = { cwd: "/repo/app" }; });
  await advanceAuto(TASK_ID, d, notes);
  finishLatest(w);
  await advanceAuto(TASK_ID, d, notes);
  expect(record().auto!.verify!.reviewRunId).not.toBe(firstReview);
  expect(vi.mocked(d.prepareTaskQa).mock.calls[1][0].sourceRunId).not.toBe(firstQaSource);
});

it("scopes recovery guidance to the retried phase and attempt", async () => {
  const { withRecoveryGuidance } = await import("./auto-mode");
  const auto = { ...newAutoState("http://fixture"), recoveryGuidance: { text: "Check the timeout", phase: "plan" as const, attempt: 0 } };
  expect(withRecoveryGuidance("Plan", auto)).toContain("Check the timeout");
  expect(withRecoveryGuidance("Implement", { ...auto, phase: "implement" })).toBe("Implement");
  expect(withRecoveryGuidance("Retry", { ...auto, attempt: 1 })).toBe("Retry");
});

describe("pause after planning", () => {
  const decision = (planRunId: string, patch = {}) => ({ action: "plan-decision" as const, taskId: TASK_ID, planRunId, decision: "approve" as const, idempotencyKey: "approve-plan-0001", ...patch });

  it("keeps reopened feedback on its restored branch through plan approval", async () => {
    const { decideAutoPlan } = await import("./auto-mode");
    const w = world({ ui: false });
    const d = deps(w);
    const work = { cwd: "/repo/restored", worktree: { path: "/repo/restored", branch: "task-feedback", repoRoot: "/repo/app" } };
    d.runWork = () => work;
    w.runs.set("old-implementation", "done");
    await seed((current) => {
      Object.assign(current.auto!, { createPr: true, pauseAfterPlan: true, attempt: 1, work, feedbackKey: "new-feedback", feedbackBrief: "@reviewer: Handle the empty response" });
      current.auto!.runs.push({ runId: "old-implementation", phase: "implement", round: 0, attempt: 0, at: new Date().toISOString() });
    });
    await advanceAuto(TASK_ID, d, notes);
    expect(d.dispatch).toHaveBeenLastCalledWith(expect.objectContaining({ cwd: work.cwd, worktree: false, inherit: { worktree: work.worktree } }), { defer: true });
    const plan = finishLatest(w);
    await advanceAuto(TASK_ID, d, notes);
    expect(record().auto?.waiting?.kind).toBe("plan-approval");
    await decideAutoPlan(decision(plan), d, notes);
    await advanceAuto(TASK_ID, d, notes);
    expect(d.dispatch).toHaveBeenLastCalledWith(expect.objectContaining({ requestId: expect.stringContaining("-fnew-feedback"), cwd: work.cwd, worktree: false, inherit: { worktree: work.worktree }, prompt: expect.stringContaining("@reviewer: Handle the empty response") }), { defer: true });
    expect(w.dispatched.at(-1)?.prompt).not.toContain("Create or switch to a task branch");
    expect(w.dispatched.at(-1)?.prompt).toContain("push to the PR branch task-feedback with plain `git push`");
    expect(w.dispatched.at(-1)?.prompt).toContain("Push failed:");
    finishLatest(w);
    await advanceAuto(TASK_ID, d, notes);
    expect(record().auto).toMatchObject({ phase: "verify", work });
    expect(w.dispatched.some((run) => run.action === "create-pr")).toBe(false);
  });

  it("holds before baseline, survives polling, and approves exactly once", async () => {
    const { decideAutoPlan } = await import("./auto-mode");
    const w = world();
    const d = deps(w);
    await seed((r) => { r.auto!.pauseAfterPlan = true; });
    const plan = finishLatest(w);
    await advanceAuto(TASK_ID, d, notes);
    expect(record()).toMatchObject({ status: "needs-you", auto: { phase: "plan", waiting: { kind: "plan-approval" } } });
    expect(record().lastError).toBeUndefined();
    const revision = record().revision;
    await advanceAuto(TASK_ID, d, notes);
    expect(record().revision).toBe(revision);
    expect(d.dispatch).not.toHaveBeenCalled();
    expect(d.prepareTaskQa).not.toHaveBeenCalled();
    await expect(retryAuto(TASK_ID, "retry-plan-00001", "http://fixture", notes, () => true)).rejects.toMatchObject({ status: 409 });
    await decideAutoPlan(decision(plan), d, notes);
    await decideAutoPlan(decision(plan), d, notes);
    expect(record().auto).toMatchObject({ phase: "baseline", pauseAfterPlan: true });
    await advanceAuto(TASK_ID, d, notes);
    expect(d.prepareTaskQa).toHaveBeenCalledTimes(1);
  });

  it("replans with feedback, pauses again, and rejects stale approval", async () => {
    const { decideAutoPlan } = await import("./auto-mode");
    const w = world(); const d = deps(w);
    await seed((r) => { r.auto!.pauseAfterPlan = true; });
    const first = finishLatest(w);
    await advanceAuto(TASK_ID, d, notes);
    await decideAutoPlan({ ...decision(first), decision: "revise", guidance: "Keep the existing API unchanged." }, d, notes);
    await advanceAuto(TASK_ID, d, notes);
    expect(w.dispatched).toHaveLength(1);
    expect(w.dispatched[0].prompt).toContain("Keep the existing API unchanged.");
    const revised = finishLatest(w);
    await advanceAuto(TASK_ID, d, notes);
    expect(record().auto).toMatchObject({ phase: "plan", attempt: 1, waiting: { kind: "plan-approval" } });
    await expect(decideAutoPlan({ ...decision(first), idempotencyKey: "stale-approval-01" }, d, notes)).rejects.toMatchObject({ status: 409 });
    await expect(decideAutoPlan({ ...decision(revised), idempotencyKey: "missing-feedback", decision: "revise" }, d, notes)).rejects.toMatchObject({ status: 400 });
    await decideAutoPlan({ ...decision(revised), idempotencyKey: "approve-revised-1" }, d, notes);
    expect(record().auto?.phase).toBe("baseline");
  });

  it("answering plan questions still requires approval, including after restart", async () => {
    const w = world({ questions: [{ id: "q", text: "Keep the API?", resolved: false }] });
    await seed((r) => { r.auto!.pauseAfterPlan = true; });
    finishLatest(w);
    await advanceAuto(TASK_ID, deps(w), notes);
    expect(record().auto?.waiting?.kind).toBe("questions");
    w.questions[0].resolved = true;
    await advanceAuto(TASK_ID, deps(w), notes);
    expect(record().auto?.waiting?.kind).toBe("plan-approval");
    expect(w.dispatched).toHaveLength(0);
  });
});

describe("asking back", () => {
  it("reruns the stopped step with the question as guidance for that attempt", async () => {
    await seed((r) => { r.status = "needs-you"; r.auto!.waiting = { kind: "questions", reason: "1 open question", at: new Date().toISOString() }; });
    await askBackAuto(TASK_ID, "What does Android do today?", "ask-key-000000001", notes);
    expect(record()).toMatchObject({ status: "starting", auto: { phase: "plan", attempt: 1, recoveryGuidance: { phase: "plan", attempt: 1 } } });
    expect(record().auto!.recoveryGuidance!.text).toContain("What does Android do today?");
    await expect(askBackAuto(TASK_ID, "again", "ask-key-000000002", notes)).rejects.toThrow(/isn't waiting/);
  });
});

describe("starting a finished auto task", () => {
  it("starts a new cycle from ready-for-review instead of refusing", async () => {
    const state = world();
    const firstCycleId = "11111111-1111-4111-8111-111111111111";
    await seed((current) => {
      current.status = "ready-for-review";
      current.auto!.phase = "ready";
      current.auto!.cycleId = firstCycleId;
      current.auto!.verify = { qaSkipped: "No code changed" };
    });
    const previousRuns = record().auto!.runs.length;
    const result = await startOrchestration({ action: "start", taskId: TASK_ID, taskDate: task.startDate, idempotencyKey: "restart-after-ready", cwd: "/repo/app" }, { origin: "http://fixture" }, {
      dispatch: deps(state).dispatch,
      findTask: async () => task,
      resolveRepos: async () => [],
      inspectCheckout: async () => ({ dirty: false, activeRuns: 0 }),
      readPlanNote: () => null,
    }, notes);
    expect(result.runId).toBeTruthy();
    expect(result.dispatchError).toBeNull();
    expect(record().status).toBe("running");
    expect(record().auto!.phase).toBe("plan");
    expect(record().auto!.cycleId).not.toBe(firstCycleId);
    expect(record().auto!.verify).toBeUndefined();
    expect(record().auto!.runs.length).toBeGreaterThan(previousRuns);
  });

  it("does not start a second cycle while a run is already in flight", async () => {
    const state = world();
    const cycleId = "22222222-2222-4222-8222-222222222222";
    await seed((current) => {
      current.status = "running";
      current.auto!.phase = "implement";
      current.auto!.cycleId = cycleId;
    });
    const result = await startOrchestration({ action: "start", taskId: TASK_ID, taskDate: task.startDate, idempotencyKey: "restart-while-running", cwd: "/repo/app" }, { origin: "http://fixture" }, {
      dispatch: deps(state).dispatch,
      findTask: async () => task,
      resolveRepos: async () => [],
      inspectCheckout: async () => ({ dirty: false, activeRuns: 0 }),
      readPlanNote: () => null,
    }, notes);
    expect(result.runId).toBeNull();
    expect(record().status).toBe("running");
    expect(record().auto!.cycleId).toBe(cycleId);
    expect(record().auto!.phase).toBe("implement");
    expect(state.dispatched).toHaveLength(0);
  });
});
