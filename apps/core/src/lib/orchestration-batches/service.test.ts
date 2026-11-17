import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { batchConcurrency, defaultBatchJiraTransition, formatJiraTransitionChoice, type OrchestrationBatch } from "../../../../../packages/shared/ui-lib/storyboard/batches";
import { prepareBatch, startBatch, controlBatch, reconcileBatches, batchScopeDigest, batchView } from "./service";
import { advisoryIds, overlapGaps } from "./overlap";
import { expectedRoleRuntime, reviewScopeFromNumstat, routineDependencyReviewNote } from "./review-scope";
import { readWorkflow, updateWorkflow } from "../workflows/store";
import { refreshWorkflowEvidence } from "../workflows/service";
import { activeHeavyJobCount } from "../storyboard/heavy-jobs";
import * as external from "../exec-external";
import { getTransitions } from "../jira/client";
import { newOrchestration, mutateOrchestration, readOrchestration } from "../storyboard/orchestration-store";
import { readRun as readQaRun, writeRun as writeQaRun } from "../qa/store";
import * as qaService from "../qa/service";
import { batchWorkSlots } from "./capacity";
import { mutateBatchLedger, readBatchLedger, readBatch, batchOperation } from "./store";
import { listTaskAgentRuns } from "../../domains/tasks/task-agent-runs";
import { captureJiraTask } from "../../domains/tasks/jira-intake";
import { newAutoState } from "../storyboard/auto-mode";
import { createAgentRun, updateAgentRunStatus } from "../agent-runs/store";
import { reconcileOrchestration } from "../storyboard/orchestrator";
import { currentTaskNode, loadTaskIndex } from "../../domains/tasks/task-index";
import { resolveTaskNotePath } from "../../domains/tasks/task-notes";
import { readSourceContext, taskBriefIdentity } from "../../domains/tasks/source-context";
import { BRIEF_DRIFT_BLOCKER } from "./brief-drift";
import { VERIFICATION_BLOCKER } from "./evidence";
import { batchChildSummary } from "./summary";
import { buildNotesBoard } from "../storyboard/notes-board";
import { hasLiveWork } from "../../../../../packages/shared/ui-lib/storyboard/next-action";
import { batchActivity } from "./activity";

vi.mock("../../domains/tasks/task-index", () => ({ loadTaskIndex: () => ({ byId: new Map() }), taskLineageIds: (_index: unknown, id: string) => new Set([id]), currentTaskNode: (_index: unknown, id: string) => ({ date: "2026-11-09", task: { id: id === "old-id" ? "task" : id, text: "Fixture", done: false, startDate: "2026-11-09", links: [] } }) }));
vi.mock("../../domains/tasks/jira-intake", () => ({ jiraLinkedTasks: () => ({ "FAKE-1": { taskId: "task" } }), captureJiraTask: vi.fn(async () => ({ task: { id: "captured" } })) }));
vi.mock("../../domains/tasks/task-agent-runs", async (importOriginal) => ({ ...await importOriginal<typeof import("../../domains/tasks/task-agent-runs")>(), listTaskAgentRuns: vi.fn(() => []) }));
vi.mock("../../domains/tasks/implement-ready-gather", async (importOriginal) => ({ ...await importOriginal<typeof import("../../domains/tasks/implement-ready-gather")>(), collectOpenPrerequisiteBlockers: () => [] }));
vi.mock("../paseo/providers", () => ({ listPaseoProviders: async () => [{ id: "codex", ready: true, models: ["gpt-6.1-sol"], thinking: { "gpt-6.1-sol": [{ id: "high", label: "High" }, { id: "max", label: "Max" }] } }] }));
vi.mock("../jira/client", () => ({ getTicket: async () => ({ summary: "Fixture Jira", status: { name: "To Do" } }), getTransitions: vi.fn(async () => []) }));
vi.mock("../jira/env", () => ({ getResolvedJiraEnv: () => ({ domain: "fixture.atlassian.net" }) }));
vi.mock("../storage-server", () => ({ getStorage: () => ({ read: () => null }) }));
vi.mock("../storyboard/orchestrator", async () => ({ orchestrationSummary: (await import("../../../../../packages/shared/ui-lib/storyboard/orchestration")).summariseOrchestration, reconcileOrchestration: vi.fn() }));
vi.mock("../storyboard/auto-ticker", () => ({ runAutoTick: vi.fn() }));

let root: string;
const role = { provider: "codex", model: "gpt-6.1-sol", effort: "high" };
const settings: OrchestrationBatch["settings"] = { roles: { orchestrator: role, implementer: role, reviewer: { ...role, effort: "max" } }, concurrency: 2, endpoint: "ready-pr", openCursor: false, agentJudgement: true, pauseAfterPlan: false, pauseBeforePublication: false, localBuilds: true };
function fixture(): OrchestrationBatch {
  const now = new Date().toISOString();
  return { version: 1, id: randomUUID(), requestId: randomUUID(), profile: "legacy", revision: 0, state: "prepared", createdAt: now, updatedAt: now, origin: "http://127.0.0.1:1667", settings, selections: [{ kind: "task", id: "task" }], duplicates: [], events: [], members: [{ taskId: "task", title: "Fixture", date: "2026-11-09", mode: "implement", hasPlan: true, notePath: "task-notes/fixture", dependencies: [], operations: [], gaps: [], repo: { name: "fixture", cwd: path.join(root, "repo"), remote: path.join(root, "origin.git"), destination: "fixture/app", branch: "main", sha: "a".repeat(40), fetchedAt: now } }] };
}
beforeEach(async () => {
  vi.mocked(listTaskAgentRuns).mockReturnValue([]);
  vi.mocked(reconcileOrchestration).mockReset();
  root = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-batch-service-"));
  vi.stubEnv("NOTES_DIR", path.join(root, "notes")); vi.stubEnv("TASKS_DIR", path.join(root, "tasks")); vi.stubEnv("DEVHUB_CONFIG_DIR", path.join(root, "config")); vi.stubEnv("DEVHUB_AGENT_RUNS_DIR", path.join(root, "runs")); vi.stubEnv("DEVHUB_STORAGE_SQLITE", "0");
  const repo = path.join(root, "repo"); fs.mkdirSync(repo);
  const git = async (...args: string[]) => external.execExternal("git", args, { cwd: repo });
  await git("init", "-b", "main"); await git("config", "user.name", "Fixture"); await git("config", "user.email", "fixture@example.invalid");
  fs.writeFileSync(path.join(repo, "base"), "base"); await git("add", "base"); await git("commit", "-m", "chore: fixture");
  await git("init", "--bare", path.join(root, "origin.git")); await git("remote", "add", "origin", path.join(root, "origin.git")); await git("push", "origin", "main");
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); vi.clearAllMocks(); fs.rmSync(root, { recursive: true, force: true }); });
it.each(["auto", "plan-only", "pause-after-plan", "manual-judgement"])("lets the acting worker choose whether planning is needed while preserving explicit planning (%s)", async (scenario) => {
  const batch = fixture(); batch.state = "running"; batch.members[0].hasPlan = false;
  batch.settings = { ...settings, pauseAfterPlan: scenario === "pause-after-plan", agentJudgement: scenario !== "manual-judgement" };
  if (scenario === "plan-only") batch.members[0].mode = "plan-only";
  batch.grant = { at: batch.createdAt, expiresAt: new Date(Date.now() + 3600_000).toISOString(), digest: batchScopeDigest(batch) };
  await mutateBatchLedger((ledger) => { ledger.batches.push(batch); ledger.claims["legacy:task"] = batch.id; });
  vi.mocked(reconcileOrchestration).mockImplementation(async () => ({ orchestration: readOrchestration("task")! }));
  await reconcileBatches();
  const record = readOrchestration("task")!;
  expect(record.auto!.phase).toBe(scenario === "auto" ? "baseline" : "plan");
  expect(record.launchOptions?.skipPlan === true).toBe(scenario === "auto");
  expect(record.planOnly).toBe(scenario === "plan-only");
});
it.each(["capacity", "next-step", "undispatched"])("shows scheduler waits as queued instead of Needs you or idle (%s)", (scenario) => {
  const batch = fixture(); batch.state = "running";
  const auto = newAutoState(batch.origin, false, false); auto.phase = "fix";
  if (scenario === "capacity") auto.waiting = { kind: "queued", reason: "Waiting for capacity", at: batch.createdAt };
  const child = batchChildSummary({ ...newOrchestration({ taskId: "task", taskDate: "2026-11-09" }), status: "starting", lastError: auto.waiting?.reason, auto }, "done");
  const activity = batchActivity({ ...batch, children: scenario === "undispatched" ? {} : { task: child } });
  expect(activity.items.task.state).toBe("queued");
  expect(activity.activeCount).toBe(0);
});
it.each([false, true])("projects a paused parent consistently without hiding an active worker (%s)", async (running) => {
  const batch = fixture(); batch.state = "paused";
  await mutateBatchLedger((ledger) => { ledger.batches.push(batch); });
  const auto = newAutoState(batch.origin, false, false); auto.phase = "implement";
  auto.waiting = { kind: "queued", reason: "Waiting for capacity", at: batch.createdAt };
  const record = { ...newOrchestration({ taskId: "task", taskDate: "2026-11-09" }), batchId: batch.id, status: "starting" as const, lastError: auto.waiting.reason, auto };
  const summary = batchChildSummary(record, running ? "running" : "done");
  const activity = batchActivity({ ...batch, children: { task: summary }, workers: running ? [{ id: "worker", taskId: "task", action: "implement", state: "running", updatedAt: Date.now() }] : [] });
  expect(summary.status).toBe("paused");
  expect(summary.auto?.waiting).toBeUndefined();
  expect(activity.items.task.state).toBe(running ? "active" : "idle");
  expect(activity.items.task.step).toBe(running ? "Implementing worker" : "Paused before the next step");
  expect(activity.activeCount).toBe(running ? 1 : 0);
  expect(record.status).toBe("starting");
});
it("projects a parent's stopped verification into Board instead of claiming an agent is running", async () => {
  const batch = fixture(); batch.state = "running"; batch.members[0].blocker = VERIFICATION_BLOCKER;
  await mutateBatchLedger((ledger) => { ledger.batches.push(batch); ledger.claims["legacy:task"] = batch.id; });
  const auto = newAutoState(batch.origin, false, false); auto.phase = "verify";
  const record = { ...newOrchestration({ taskId: "task", taskDate: "2026-11-09" }), batchId: batch.id, status: "starting" as const, executionStep: "verify" as const, auto };
  const summary = batchChildSummary(record, "done");
  const card = buildNotesBoard({ tasks: [{ id: "task", text: "Fixture", done: false, rank: "a", startDate: "2026-11-09", createdAt: batch.createdAt }], now: Date.now(), doneWindowDays: null, noteFor: () => ({ notePath: "task-notes/fixture", view: null, modified: null }), runsFor: () => [{ runId: "implementation", role: "implement", status: "done", startedAt: batch.createdAt }], orchestrations: new Map([["task", summary]]), jev: new Map(), errors: [] }).cards[0];
  expect(summary.status).toBe("needs-you");
  expect(card.status).toBe("needs-you");
  expect(hasLiveWork(card)).toBe(false);
  expect(record.status).toBe("starting");
});
it.each(["auto", "manual", "running-check", "foreign-check", "missing-check", "foreign-child", "foreign-claim", "expired-grant"])("recovers existing settled verification blockers without discarding check receipts (%s)", async (scenario) => {
  const batch = fixture(); batch.state = "running"; batch.settings = { ...settings, agentJudgement: scenario !== "manual" };
  const member = batch.members[0]; member.blocker = VERIFICATION_BLOCKER; member.verification = { fingerprint: "artifact", checkIds: ["check"] };
  batch.grant = { at: batch.createdAt, expiresAt: new Date(Date.now() + (scenario === "expired-grant" ? -1 : 3600_000)).toISOString(), digest: batchScopeDigest(batch) };
  if (scenario !== "missing-check") await updateWorkflow("task", undefined, (workflow) => {
    workflow.checks.push({ id: "check", batchId: scenario === "foreign-check" ? randomUUID() : batch.id, runId: "implementation", cwd: member.repo!.cwd, fingerprint: "artifact", command: "npm run ci", startedAt: batch.createdAt, exitCode: 1, outcome: scenario === "running-check" ? "running" : "failed" });
    return "Failed host checks";
  });
  const auto = newAutoState(batch.origin, false, false); auto.phase = "verify";
  await mutateOrchestration("task", null, () => ({ ...newOrchestration({ taskId: "task", taskDate: member.date }), batchId: scenario === "foreign-child" ? randomUUID() : batch.id, status: "starting", auto }));
  await mutateBatchLedger((ledger) => { ledger.batches.push(batch); ledger.claims["legacy:task"] = scenario === "foreign-claim" ? randomUUID() : batch.id; });
  vi.mocked(reconcileOrchestration).mockImplementation(async () => ({ orchestration: readOrchestration("task")! }));
  await reconcileBatches();
  if (scenario === "auto") {
    expect(reconcileOrchestration).toHaveBeenCalledExactlyOnceWith("task");
    expect(readBatch(batch.id).members[0].blocker).toBeUndefined();
    expect(readBatch(batch.id).members[0].verification).toEqual(member.verification);
    expect(readWorkflow("task").checks).toHaveLength(1);
  } else {
    expect(reconcileOrchestration).not.toHaveBeenCalled();
    expect(readBatch(batch.id).members[0].blocker).toBeTruthy();
  }
});
it.each(["auto", "manual", "foreign-run", "foreign-child", "foreign-claim", "other-failure", "already-implemented", "expired-grant"])("recovers only an obsolete Auto implementation decision wait (%s)", async (scenario) => {
  const batch = fixture(); batch.state = "running"; batch.settings = { ...settings, agentJudgement: scenario !== "manual" };
  const member = batch.members[0]; member.blocker = "The host needs a native target before implementation.";
  const decision = createAgentRun({ id: "run-fake000002-deadbeef", runtime: "paseo", batchId: scenario === "foreign-run" ? randomUUID() : batch.id, activity: { source: "interactive", action: "discuss", taskId: "task", taskDate: member.date }, provider: role.provider, providerLabel: role.provider, bin: "fixture", args: [], format: "text", cwd: root, prompt: "Decision", title: "Decision", depth: 0, createdAt: Date.now() });
  updateAgentRunStatus(decision, { state: "completed", finishedAt: Date.now() });
  member.decisions = [{ key: "implement:saved-plan", runId: decision.spec.id, notePath: "decision", verdict: "wait", reason: member.blocker }];
  batch.grant = { at: batch.createdAt, expiresAt: new Date(Date.now() + (scenario === "expired-grant" ? -1 : 3600_000)).toISOString(), digest: batchScopeDigest(batch) };
  const auto = newAutoState(batch.origin, false, false); auto.phase = "implement";
  if (scenario === "already-implemented") auto.runs.push({ runId: "run-implemented", phase: "implement", round: 0, attempt: 0, at: batch.createdAt });
  auto.waiting = { kind: "failure", reason: scenario === "other-failure" ? "Command ownership needs recovery" : member.blocker, at: batch.createdAt };
  await mutateOrchestration("task", null, () => ({ ...newOrchestration({ taskId: "task", taskDate: member.date }), batchId: scenario === "foreign-child" ? randomUUID() : batch.id, status: "needs-you", lastError: auto.waiting!.reason, auto }));
  await mutateBatchLedger((ledger) => { ledger.batches.push(batch); ledger.claims["legacy:task"] = scenario === "foreign-claim" ? randomUUID() : batch.id; });
  vi.mocked(reconcileOrchestration).mockImplementation(async () => ({ orchestration: readOrchestration("task")! }));
  await reconcileBatches();
  const recovered = readBatch(batch.id);
  if (scenario === "auto") {
    expect(reconcileOrchestration).toHaveBeenCalledExactlyOnceWith("task");
    expect(recovered.members[0].blocker).toBeUndefined();
    expect(recovered.members[0].decisions).toEqual(member.decisions);
    expect(readOrchestration("task")!.auto!.waiting).toBeUndefined();
    expect(readOrchestration("task")!.status).toBe("starting");
    await reconcileBatches(); expect(readBatch(batch.id).events).toHaveLength(1);
  } else {
    expect(reconcileOrchestration).not.toHaveBeenCalled();
    expect(recovered.members[0].blocker).toBeTruthy();
    expect(readOrchestration("task")!.auto!.waiting).toEqual(auto.waiting);
  }
});
it("refreshes origin/main at Start even when the prepared base and shared branch are stale", async () => {
  const batch = fixture(), repo = batch.members[0].repo!.cwd;
  const git = async (...args: string[]) => (await external.execExternal("git", args, { cwd: repo })).stdout.trim();
  const prepared = await git("rev-parse", "HEAD"); batch.members[0].repo!.sha = prepared;
  fs.writeFileSync(path.join(repo, "base"), "new main commit"); await git("add", "base"); await git("commit", "-m", "chore: advance main"); await git("push", "origin", "main");
  const latest = await git("rev-parse", "HEAD");
  await git("update-ref", "refs/remotes/origin/main", prepared);
  await git("switch", "-c", "unrelated-work", prepared); fs.writeFileSync(path.join(repo, "base"), "preserve local edits");
  await mutateBatchLedger((ledger) => { ledger.batches.push(batch); });
  const started = await startBatch({ profile: "legacy", batchId: batch.id, revision: 0, confirm: true, modes: [] });
  expect(started.members[0].repo).toMatchObject({ branch: "main", sha: latest });
  expect(started.grant?.digest).toBe(batchScopeDigest(started));
  expect(await git("branch", "--show-current")).toBe("unrelated-work");
  expect(fs.readFileSync(path.join(repo, "base"), "utf8")).toBe("preserve local edits");
});
it("refuses to redirect a prepared batch to a different origin at Start", async () => {
  const batch = fixture(); batch.members[0].repo!.remote = "https://github.com/other/repo.git";
  await mutateBatchLedger((ledger) => { ledger.batches.push(batch); });
  await expect(startBatch({ profile: "legacy", batchId: batch.id, revision: 0, confirm: true, modes: [] })).rejects.toThrow("origin changed");
  expect(readBatch(batch.id).state).toBe("prepared");
  expect(readBatchLedger().claims["legacy:task"]).toBeUndefined();
});
it.each(["plan-owned", "external", "missing-plan-input", "missing-planner", "foreign-planner", "missing-source", "incomplete-source", "command-blocker", "another-owner-blocker", "foreign-child", "foreign-claim", "child-command-failure"])("only auto-clears a proven plan-owned blocker and advances in the same reconcile pass (%s)", async (scenario) => {
  const batch = fixture(); batch.state = "running";
  const member = batch.members[0];
  const identity = taskBriefIdentity("task");
  member.sourceRevision = "jira-source"; member.briefRevision = identity.revision;
  member.planInput = { sourceRevision: member.sourceRevision, briefRevision: identity.revision, outsidePlan: identity.outsidePlan };
  member.blocker = scenario === "command-blocker" ? "Command ownership needs recovery" : scenario === "another-owner-blocker" ? "Another orchestration owns this task." : BRIEF_DRIFT_BLOCKER;
  if (scenario === "missing-plan-input") delete member.planInput;
  const node = currentTaskNode(loadTaskIndex(), "task")!;
  const noteFile = path.join(root, "notes", resolveTaskNotePath(node.task, node.date) + ".json");
  fs.mkdirSync(path.dirname(noteFile), { recursive: true });
  const blocks = [{ type: "heading", props: { level: 2 }, content: [{ type: "text", text: "Plan" }] }, { type: "paragraph", content: [{ type: "text", text: "Saved implementation plan." }] }];
  if (scenario === "external") blocks.unshift({ type: "paragraph", content: [{ type: "text", text: "Changed scope outside the plan." }] });
  fs.writeFileSync(noteFile, JSON.stringify(blocks));
  if (scenario !== "missing-source") {
    const sourceFile = path.join(root, "tasks", ".source-context", "task.json");
    fs.mkdirSync(path.dirname(sourceFile), { recursive: true });
    fs.writeFileSync(sourceFile, JSON.stringify({ version: 1, revision: member.sourceRevision, refreshedAt: batch.createdAt, source: { key: "FAKE-1", summary: "Fixture", description: "Scoped input", updated: null, parent: null, links: [], comments: [], commentTotal: 0, truncated: scenario === "incomplete-source" } }));
  } else expect(readSourceContext("task").snapshot).toBeNull();
  const planner = createAgentRun({ id: "run-fake000001-deadbeef", runtime: "paseo", batchId: scenario === "foreign-planner" ? randomUUID() : batch.id, activity: { source: "interactive", action: "plan", taskId: "task", taskDate: member.date }, provider: role.provider, providerLabel: role.provider, model: role.model, reasoningEffort: role.effort, bin: "fixture", args: [], format: "text", cwd: root, prompt: "Plan", title: "Planner", depth: 0, createdAt: Date.now() });
  updateAgentRunStatus(planner, { state: "completed", finishedAt: Date.now() });
  const auto = newAutoState(batch.origin, false, false); auto.phase = "implement";
  if (scenario !== "missing-planner") auto.runs.push({ runId: planner.spec.id, phase: "plan", round: 0, attempt: 0, at: batch.createdAt });
  auto.waiting = { kind: "failure", reason: scenario === "child-command-failure" ? "Command ownership needs recovery" : member.blocker, at: batch.createdAt };
  await mutateOrchestration("task", null, () => ({ ...newOrchestration({ taskId: "task", taskDate: member.date }), batchId: scenario === "foreign-child" ? randomUUID() : batch.id, status: "needs-you", lastError: auto.waiting!.reason, auto }));
  await mutateBatchLedger((ledger) => { ledger.batches.push(batch); ledger.claims["legacy:task"] = scenario === "foreign-claim" ? randomUUID() : batch.id; });
  vi.mocked(reconcileOrchestration).mockImplementation(async () => {
    expect(readBatch(batch.id).members[0].blocker).toBeUndefined();
    expect(readOrchestration("task")).toMatchObject({ status: "starting", auto: { phase: "implement" } });
    expect(readOrchestration("task")!.auto!.waiting).toBeUndefined();
    expect(readOrchestration("task")!.lastError).toBeUndefined();
    return { orchestration: readOrchestration("task")! };
  });
  await reconcileBatches();
  if (scenario === "plan-owned") {
    expect(reconcileOrchestration).toHaveBeenCalledExactlyOnceWith("task");
    expect(readBatch(batch.id).events).toHaveLength(1);
    await reconcileBatches();
    expect(readBatch(batch.id).events).toHaveLength(1);
  } else {
    expect(reconcileOrchestration).not.toHaveBeenCalled();
    expect(readBatch(batch.id).members[0].blocker).toBe(member.blocker);
    expect(readOrchestration("task")!.auto!.waiting).toEqual(auto.waiting);
    expect(readBatch(batch.id).events).toEqual([]);
  }
});
it("saves only a live explicitly approved Jira destination and closes cancelled children before releasing ownership", async () => {
  const batch = fixture(); batch.members[0].jira = { key: "FAKE-1", status: "To Do" };
  await mutateBatchLedger((ledger) => { ledger.batches.push(batch); });
  const started = await startBatch({ profile: "legacy", batchId: batch.id, revision: 0, confirm: true, modes: [] });
  vi.mocked(getTransitions).mockResolvedValue([{ id: "custom", name: "Begin", to: "Engineering", statusCategory: "indeterminate" }, { id: "finish", name: "Finish", to: "Shipped", statusCategory: "done" }]);
  const mapping = { profile: "legacy", batchId: batch.id, revision: started.revision, action: "map-jira" as const, taskId: "task", jiraStage: "kickoff" as const, interruptOwned: false };
  await expect(controlBatch({ ...mapping, transitionId: "missing" })).rejects.toThrow("live Jira");
  await expect(controlBatch({ ...mapping, transitionId: "finish" })).rejects.toThrow("outside the batch grant");
  const mapped = await controlBatch({ ...mapping, transitionId: "custom" });
  expect(mapped.members[0].jira?.kickoff).toEqual({ id: "custom", to: "Engineering" });
  expect(mapped.grant?.digest).toBe(batchScopeDigest(mapped));
  await mutateOrchestration("task", null, () => ({ ...newOrchestration({ taskId: "task", taskDate: "2026-11-09" }), batchId: batch.id }));
  const ownedQa = { id: randomUUID(), requestId: randomUUID(), taskId: "task", scenarioId: "fixture", orchestrationId: readOrchestration("task")!.createdAt, createdAt: new Date().toISOString(), state: "running" as const, ownerPid: process.pid };
  const foreignQa = { ...ownedQa, id: randomUUID(), orchestrationId: "older-generation" };
  writeQaRun(ownedQa); writeQaRun(foreignQa);
  expect(batchWorkSlots(readBatch(batch.id))).toBe(1);
  await expect(controlBatch({ profile: "legacy", batchId: batch.id, revision: mapped.revision, action: "retry", taskId: "task", interruptOwned: false })).rejects.toThrow("QA worker is still active");
  const cancel = vi.spyOn(qaService, "cancelQaRun").mockReturnValue(false);
  await controlBatch({ profile: "legacy", batchId: batch.id, revision: mapped.revision, action: "cancel", interruptOwned: true });
  expect(cancel).toHaveBeenCalledExactlyOnceWith(ownedQa.id);
  await reconcileBatches();
  expect(readBatchLedger().claims["legacy:task"]).toBe(batch.id);
  expect(readOrchestration("task")?.status).not.toBe("stopped");
  writeQaRun({ ...ownedQa, state: "finished" });
  await reconcileBatches();
  expect(readOrchestration("task")?.status).toBe("stopped");
  expect(readBatchLedger().claims["legacy:task"]).toBeUndefined();
  expect(readQaRun(foreignQa.id)?.state).toBe("running");
});
it.each([false, true])("retains unknown check launch ownership after restart across reads, Retry and Cancel (started=%s)", async (executionStarted) => {
  const batch = fixture(); batch.state = "running";
  batch.members[0].verification = { fingerprint: "fixture", checkIds: ["starting"] };
  await mutateBatchLedger((ledger) => { ledger.batches.push(batch); ledger.claims["legacy:task"] = batch.id; });
  await updateWorkflow("task", undefined, (workflow) => {
    workflow.checks.push({ id: "starting", runId: "fixture", fingerprint: "fixture", command: "npm run ci", startedAt: new Date(Date.now() - 3600_000).toISOString(), exitCode: null, outcome: "running", ownerPid: 2_000_000_000, executionStarted, batchId: batch.id });
    return "Command reserved before host death";
  });
  expect(batchWorkSlots(readBatch(batch.id))).toBe(1);
  expect(activeHeavyJobCount()).toBe(1);
  await refreshWorkflowEvidence("task");
  expect(readWorkflow("task").checks[0].outcome).toBe("running");
  const input = { profile: "legacy", batchId: batch.id, revision: 0, taskId: "task", interruptOwned: false };
  await expect(controlBatch({ ...input, action: "retry" })).rejects.toThrow(/unknown|identity/i);
  expect(readBatch(batch.id).members[0].verification?.checkIds).toEqual(["starting"]);
  await controlBatch({ ...input, action: "cancel", interruptOwned: true });
  await reconcileBatches();
  expect(readBatchLedger().claims["legacy:task"]).toBe(batch.id);
  expect(readBatch(batch.id).members[0].blocker).toMatch(/unknown|identity/i);
  expect(activeHeavyJobCount()).toBe(1);
  expect(readWorkflow("task").checks[0].outcome).toBe("running");
});
it("keeps an ordinary orphan group reserved after its leader dies until group absence is proved", async () => {
  const batch = fixture(); batch.state = "running";
  batch.members[0].verification = { fingerprint: "fixture", checkIds: ["orphan-group"] };
  await mutateBatchLedger((ledger) => { ledger.batches.push(batch); ledger.claims["legacy:task"] = batch.id; });
  await updateWorkflow("task", undefined, (workflow) => {
    workflow.checks.push({ id: "orphan-group", batchId: batch.id, runId: "fixture", cwd: root, fingerprint: "fixture", command: "npm run ci", startedAt: new Date().toISOString(), exitCode: null, outcome: "running", ownerPid: 2_000_000_000, commandPid: 2_000_000_001, executionStarted: true });
    return "Restored command whose detached group outlived its leader";
  });
  const execute = external.execExternal;
  let groupPresent = true;
  vi.spyOn(external, "execExternal").mockImplementation((file, args, options) => file === "ps" && args.join(" ") === "-axo pgid=" ? Promise.resolve({ stdout: groupPresent ? "2000000001\n" : "", stderr: "" }) : execute(file, args, options));
  const input = { profile: "legacy", batchId: batch.id, revision: 0, taskId: "task", interruptOwned: false };
  await expect(controlBatch({ ...input, action: "retry" })).rejects.toThrow("group remains");
  await controlBatch({ ...input, action: "cancel", interruptOwned: true });
  await reconcileBatches();
  expect(readBatchLedger().claims["legacy:task"]).toBe(batch.id);
  expect(activeHeavyJobCount()).toBe(1);
  expect(readWorkflow("task").checks[0].outcome).toBe("running");
  groupPresent = false;
  await reconcileBatches();
  expect(readWorkflow("task").checks[0].outcome).toBe("interrupted");
  expect(activeHeavyJobCount()).toBe(0);
  expect(readBatchLedger().claims["legacy:task"]).toBeUndefined();
  expect(readWorkflow("task").checks).toHaveLength(1);
});
it("deduplicates canonical aliases and Jira intake, restores preparation after response loss, and uses the configured browse destination", async () => {
  const input = { profile: "legacy", requestId: randomUUID(), settings, selections: [{ kind: "task" as const, id: "old-id" }, { kind: "jira" as const, id: "FAKE-1" }, { kind: "jira" as const, id: "FAKE-2" }] };
  const result = await prepareBatch(input, "http://127.0.0.1:1667");
  expect(result.members.map((item) => item.taskId)).toEqual(["task", "captured"]);
  expect(result.duplicates).toEqual(["FAKE-1"]);
  expect(captureJiraTask).toHaveBeenCalledWith(expect.objectContaining({ url: "https://fixture.atlassian.net/browse/FAKE-2" }));
  expect((await prepareBatch(input, result.origin)).id).toBe(result.id);
  expect(captureJiraTask).toHaveBeenCalledTimes(1);
  expect(readBatchLedger().claims).toEqual({});
});
it("projects owned active and queued checks while paused without inventing active decision work or mutating state", async () => {
  const batch = fixture(); batch.state = "paused";
  batch.members[0].verification = { fingerprint: "fixture", checkIds: ["check", "queued"] };
  await updateWorkflow("task", undefined, (workflow) => {
    for (let index = 0; index < 60; index++) workflow.events.push({ id: String(index), at: new Date(Date.now() + index).toISOString(), summary: "Event " + index });
    workflow.checks.push({ id: "check", runId: "owned", fingerprint: "fixture", command: "npm run verify", startedAt: new Date().toISOString(), exitCode: null, outcome: "running", ownerPid: process.pid, executionStarted: true, logPath: "/owned/check.log" }, { id: "queued", runId: "owned", fingerprint: "fixture", command: "npm run build", startedAt: new Date().toISOString(), exitCode: null, outcome: "running", ownerPid: process.pid, executionStarted: false });
    return "Checks queued";
  });
  await mutateBatchLedger((ledger) => { ledger.batches.push(batch); });
  const active = batchView(readBatch(batch.id));
  expect(active.activity).toMatchObject({ scheduler: "Paused — finishing active steps", decision: "idle", activeCount: 1, items: { task: { phase: "Checks", state: "active", step: "npm run verify", evidence: expect.arrayContaining([expect.objectContaining({ label: "npm run verify", path: "/owned/check.log" })]) } } });
  expect(active.activity!.items.task.recent).toHaveLength(12);
  expect(active.activity!.recent.length).toBeLessThanOrEqual(40);
  await updateWorkflow("task", undefined, (workflow) => { workflow.checks[0].outcome = "passed"; return "Owned check passed"; });
  expect(batchView(readBatch(batch.id)).activity).toMatchObject({ activeCount: 0, items: { task: { phase: "Checks", state: "queued" } } });
  expect(readBatch(batch.id).revision).toBe(0);
});
it("shows a live host operation but leaves its response-loss intent waiting after execution ends", async () => {
  const batch = fixture(); batch.state = "running";
  await mutateBatchLedger((ledger) => { ledger.batches.push(batch); });
  let release!: () => void;
  const running = batchOperation(batch.id, "task", "publish", async () => null, async () => { await new Promise<void>((resolve) => { release = resolve; }); throw new Error("Response lost"); });
  const outcome = running.catch((error: unknown) => error);
  await vi.waitFor(() => expect(batchView(readBatch(batch.id)).activity?.items.task.state).toBe("active"));
  release(); await outcome;
  expect(batchView(readBatch(batch.id)).activity?.items.task.state).toBe("waiting");
});
it("projects an edited plan's renewed approval wait instead of hiding it behind an old approval", async () => {
  const batch = fixture(); batch.state = "running"; batch.settings = { ...settings, pauseAfterPlan: true };
  batch.members[0].planApproved = true; batch.members[0].planApprovalRevision = "older-plan";
  await mutateBatchLedger((ledger) => { ledger.batches.push(batch); });
  const auto = newAutoState(batch.origin, false, false); auto.phase = "implement";
  await mutateOrchestration("task", null, () => ({ ...newOrchestration({ taskId: "task", taskDate: "2026-11-09" }), batchId: batch.id, auto }));
  expect(batchView(readBatch(batch.id)).activity?.items.task).toMatchObject({ phase: "Implementing", state: "waiting", waitingFor: "plan-approval", reason: "Waiting for approval of the current saved plan." });
});
it("atomically claims concurrent starts and refuses interactive ownership without dispatching", async () => {
  const first = fixture(), second = fixture();
  await mutateBatchLedger((ledger) => { ledger.batches.push(first, second); });
  const start = (batch: OrchestrationBatch) => startBatch({ profile: "legacy", batchId: batch.id, revision: 0, confirm: true, modes: [] });
  const attempts = await Promise.allSettled([start(first), start(second), start(first)]);
  expect(attempts.some((result) => result.status === "fulfilled")).toBe(true);
  const results = [await start(first), await start(second)];
  expect(new Set(results.filter((batch) => !batch.members[0].blocker).map((batch) => batch.id)).size).toBe(1);
  expect(Object.keys(readBatchLedger().claims)).toEqual(["legacy:task"]);
  const third = fixture(); third.members[0].taskId = "interactive";
  await mutateBatchLedger((ledger) => { ledger.batches.push(third); });
  vi.mocked(listTaskAgentRuns).mockReturnValue([{ status: "running" }] as ReturnType<typeof listTaskAgentRuns>);
  expect((await start(third)).members[0].blocker).toContain("interactive");
  expect(readBatchLedger().claims["legacy:interactive"]).toBeUndefined();
});
it("refuses cross-profile/nested writes and cannot revive ended claims or approve an absent artifact", async () => {
  const batch = fixture();
  await mutateBatchLedger((ledger) => { ledger.batches.push(batch); });
  const input = { profile: "legacy", batchId: batch.id, revision: 0, confirm: true as const, modes: [] };
  await expect(startBatch({ ...input, depth: 1 })).rejects.toThrow("Nested");
  await expect(startBatch({ ...input, profile: "another" })).rejects.toThrow("profile");
  const started = await startBatch(input);
  await expect(controlBatch({ profile: "legacy", batchId: batch.id, revision: started.revision, action: "approve-publication", taskId: "task", interruptOwned: false })).rejects.toThrow("reviewed artifact");
  const cancelled = await controlBatch({ profile: "legacy", batchId: batch.id, revision: readBatch(batch.id).revision, action: "cancel", interruptOwned: false });
  await expect(controlBatch({ profile: "legacy", batchId: batch.id, revision: cancelled.revision, action: "resume", interruptOwned: false })).rejects.toThrow("ended");
});
it("atomically reclaims an initially blocked member on Retry without taking another owner", async () => {
  const first = fixture(), second = fixture();
  first.state = second.state = "running"; first.members[0].blocker = second.members[0].blocker = "Owner must finish";
  await mutateBatchLedger((ledger) => { ledger.batches.push(first, second); });
  const retry = (batch: OrchestrationBatch) => controlBatch({ profile: "legacy", batchId: batch.id, revision: batch.revision, action: "retry", taskId: "task", interruptOwned: false });
  await Promise.allSettled([retry(first), retry(second)]);
  const results = [readBatch(first.id), readBatch(second.id)];
  const winner = results.find((result) => !result.members[0].blocker)!;
  expect(readBatchLedger().claims["legacy:task"]).toBe(winner.id);
  expect(results.filter((result) => !result.members[0].blocker)).toHaveLength(1);
  const loser = results.find((result) => result.id !== winner.id)!;
  expect((await retry(loser)).members[0].blocker).toContain("still owns");
  await mutateBatchLedger((ledger) => { delete ledger.claims["legacy:task"]; });
  vi.mocked(listTaskAgentRuns).mockReturnValue([{ status: "running" }] as ReturnType<typeof listTaskAgentRuns>);
  expect((await retry(readBatch(loser.id))).members[0].blocker).toContain("still owns");
  expect(readBatchLedger().claims["legacy:task"]).toBeUndefined();
});
it("resolves Code Review when Review is also present, saves context updates, and refuses Start while all items remain blocked", async () => {
  const transitions = [
    { id: "21", name: "In Progress", to: "In Progress", statusCategory: "indeterminate" },
    { id: "31", name: "Review", to: "Review", statusCategory: "indeterminate" },
    { id: "71", name: "Code Review", to: "Code Review", statusCategory: "indeterminate" },
    { id: "41", name: "Done", to: "Done", statusCategory: "done" },
  ];
  expect(defaultBatchJiraTransition(transitions, "publication")).toMatchObject({ id: "71", to: "Code Review" });
  expect(formatJiraTransitionChoice(transitions[0])).toBe("In Progress");
  expect(formatJiraTransitionChoice({ id: "11", name: "Pause", to: "Paused", statusCategory: "new" })).toBe("Paused (Pause) (not an active stage)");
  const batch = fixture();
  delete batch.members[0].repo;
  batch.members[0].blocker = "Choose a repository before this item can start.";
  batch.members[0].jira = { key: "FAKE-1", status: "Open", transitions };
  await mutateBatchLedger((ledger) => { ledger.batches.push(batch); });
  await expect(startBatch({ profile: "legacy", batchId: batch.id, revision: 0, confirm: true, modes: [] })).rejects.toThrow("Choose a repository");
  const updated = await startBatch({ profile: "legacy", batchId: batch.id, revision: 0, confirm: true, context: "Target branch notes", modes: [] });
  expect(updated.state).toBe("prepared");
  expect(updated.settings.context).toBe("Target branch notes");
  expect(updated.members[0].jira?.publication).toEqual({ id: "71", to: "Code Review" });
});

it("accepts concurrent per-task retries at the same batch revision and refuses a retry after that task changed", async () => {
  const batch = fixture();
  batch.state = "running";
  batch.members.push({ ...batch.members[0], taskId: "task-b", title: "Other", notePath: "task-notes/other" });
  await mutateBatchLedger((ledger) => { ledger.batches.push(batch); });
  const revision = readBatch(batch.id).revision;
  const retry = (taskId: string, rev = revision) => controlBatch({ profile: "legacy", batchId: batch.id, revision: rev, action: "retry", taskId, interruptOwned: false });
  const [first, second] = await Promise.all([retry("task"), retry("task-b")]);
  expect(first.members.find((member) => member.taskId === "task")?.blocker).toBeUndefined();
  expect(second.members.find((member) => member.taskId === "task-b")?.blocker).toBeUndefined();
  expect(readBatch(batch.id).revision).toBe(revision + 2);
  await expect(retry("task", revision)).rejects.toThrow("This task changed; refresh before trying again.");
});

it("computes per-repository auto concurrency, routine dependency review scope, and advisory PR overlap gaps", () => {
  const base = fixture();
  delete base.settings.concurrency;
  const repoMember = (cwd: string) => ({ repo: { ...base.members[0].repo!, cwd } });
  expect(batchConcurrency({ settings: {}, members: [repoMember("/a"), repoMember("/a")] })).toBe(2);
  expect(batchConcurrency({ settings: {}, members: [repoMember("/a"), repoMember("/b"), repoMember("/c"), repoMember("/d"), repoMember("/e")] })).toBe(4);
  expect(batchConcurrency({ settings: { concurrency: 3 }, members: [repoMember("/a")] })).toBe(3);

  const depScope = reviewScopeFromNumstat("2\t2\tpackage.json\n1800\t1600\tpackage-lock.json\n", []);
  expect(depScope).toEqual({ routine: true, dependency: true, lines: 4, files: 1 });
  expect(routineDependencyReviewNote(depScope)).toContain("This is one review pass; nothing goes back for another round.");
  expect(reviewScopeFromNumstat("2\t2\tpackage.json\n", ["src/untracked.ts"]).routine).toBe(false);
  expect(expectedRoleRuntime({ provider: "codex", model: "gpt-6.1-sol", effort: "max" }, "reviewer", "high").effort).toBe("high");
  expect(expectedRoleRuntime({ provider: "codex", model: "gpt-6.1-sol", effort: "max" }, "implementer", "high").effort).toBe("max");

  const ids = advisoryIds("PTF-5525 Upgrade MongoDB driver for CVE-2026-126837 and ghsa-abcd-1234-efgh");
  expect(ids).toEqual(["CVE-2026-126837", "GHSA-abcd-1234-efgh"]);
  const gaps = overlapGaps([
    { html_url: "https://github.com/org/repo/pull/491", title: "feat(PTF-5525): bump mongo", state: "open", user: { login: "me" } },
    { html_url: "https://github.com/org/repo/pull/492", title: "chore(PTF-5529): bump mongoose for CVE-2026-126837", state: "closed", pull_request: { merged_at: "2026-11-16T15:22:58Z" }, user: { login: "teammate" } },
    { html_url: "https://github.com/org/repo/pull/400", title: "abandoned", state: "closed", pull_request: { merged_at: null } },
  ], { jiraKey: "PTF-5525" }, ids);
  expect(gaps).toEqual([
    "Possible duplicate work: chore(PTF-5529): bump mongoose for CVE-2026-126837 (https://github.com/org/repo/pull/492, merged 2026-11-16) also covers CVE-2026-126837, GHSA-abcd-1234-efgh. Check with teammate before continuing.",
  ]);
});
