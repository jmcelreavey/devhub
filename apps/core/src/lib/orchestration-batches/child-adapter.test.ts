import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import type { Task } from "../../../../../packages/shared/tasks/types";
import type { TaskNoteView } from "../../../../../packages/shared/task-note/sections";
import type { OrchestrationBatch } from "../../../../../packages/shared/ui-lib/storyboard/batches";
import { execExternal } from "../exec-external";
import { createAgentRun, readAgentRun, updateAgentRunStatus } from "../agent-runs/store";
import { createRunWorktree } from "../agent-runs/git";
import { dispatchAgentRun, type AgentDispatchInput } from "../agent-runs/dispatch";
import { upsertTaskAgentRun, patchTaskAgentRun } from "../../domains/tasks/task-agent-runs";
import { newOrchestration, mutateOrchestration, readOrchestration } from "../storyboard/orchestration-store";
import { advanceAuto, newAutoState, type AutoDeps } from "../storyboard/auto-mode";
import { readWorkflow, updateWorkflow } from "../workflows/store";
import { execGh } from "../gh-exec";
import { batchWorkSlots } from "./capacity";
import { worktreeFingerprint } from "../workflows/fingerprint";
import { batchChildDeps } from "./child-adapter";
import { BRIEF_DRIFT_BLOCKER } from "./brief-drift";
import { batchScopeDigest, controlBatch } from "./service";
import { decisionReceiptSchema, reviewReceiptSchema } from "./receipts";
import { mutateBatchLedger, readBatch, mutateBatch } from "./store";
import { BatchVerificationFailure, ensureBatchChecks } from "./evidence";
import { writeRun as writeQaRun } from "../qa/store";
import { taskStorage } from "../../domains/storage/tasks";
import { refreshSourceContext, acknowledgeSourceContext, readSourceContext, taskBriefIdentity } from "../../domains/tasks/source-context";

vi.mock("../gh-exec", () => ({ execGh: vi.fn() }));
vi.mock("../storyboard/auto-ticker", () => ({ runAutoTick: vi.fn() }));
vi.mock("../agent-runs/dispatch", async (original) => ({ ...await original<typeof import("../agent-runs/dispatch")>(), dispatchAgentRun: vi.fn() }));
vi.mock("./evidence", async (original) => ({ ...await original<typeof import("./evidence")>(), ensureBatchChecks: vi.fn() }));
vi.mock("../jira/client", () => ({ getJiraSourceContext: async () => ({ key: "FAKE-1", summary: "Fixture", description: "Scoped input", updated: null, parent: null, links: [], comments: [], commentTotal: 0, truncated: false }), getTicket: async () => ({ status: { name: "In Progress" } }), getTransitions: async () => [], applyTransition: vi.fn() }));
vi.mock("../storage-server", async () => {
  const { NotesStorage } = await import("../../domains/storage/notes");
  return { getStorage: () => new NotesStorage(process.env.NOTES_DIR!) };
});
let root: string, repo: string, notes: string, batch: OrchestrationBatch, count: number, reviews: number;
let briefPrefix = "";
let decisionBlocker: string | undefined;
const dispatched: AgentDispatchInput[] = [];
const task: Task = { id: "task", text: "Fixture scoped task", notePath: "task-notes/fixture", done: false, startDate: "2026-11-09", rank: "a", createdAt: "2026-11-09T09:00:00.000Z" };
const markdown = "## Plan\nPreserve prior receipts.\n\n## Acceptance\nRetry without duplicating writes.\n\n## Verification\nRun the required checks in the owned checkout.";
function saveNote(notePath: string, text: string) {
  const file = path.join(notes, notePath + ".json"); fs.mkdirSync(path.dirname(file), { recursive: true });
  const content = text.split("\n").map((line) => ({ id: randomUUID(), type: line.startsWith("## ") ? "heading" : "paragraph", props: line.startsWith("## ") ? { level: 2 } : {}, content: [{ type: "text", text: line.replace(/^## /, ""), styles: {} }], children: [] }));
  fs.writeFileSync(file, JSON.stringify(content));
}
async function fakeDispatch(input: AgentDispatchInput) {
  dispatched.push(input);
  const id = `run-fake${String(++count).padStart(6, "0")}-deadbeef`;
  const work = input.worktree ? await createRunWorktree(input.cwd!, id, undefined, input.baseRef) : { cwd: input.cwd!, baseSha: input.inherit?.baseSha, worktree: input.inherit?.worktree };
  if (input.activity?.action === "implement") fs.writeFileSync(path.join(work.cwd, "feature"), "implementation " + count);
  const run = createAgentRun({ id, runtime: "paseo", batchId: batch.id, activity: input.activity, provider: input.provider, providerLabel: input.provider, model: input.model, reasoningEffort: input.effort, bin: "fixture", args: [], format: "text", cwd: work.cwd, baseSha: work.baseSha, worktree: work.worktree, prompt: input.prompt, title: "Fixture worker", depth: input.depth, createdAt: Date.now() });
  await upsertTaskAgentRun({ taskId: "task", runId: id, role: input.activity?.action === "review" ? "review" : input.activity?.action === "discuss" ? "discuss" : input.activity?.action === "plan" ? "plan" : "implement", status: "done" });
  if (input.activity?.action === "review") {
    await patchTaskAgentRun("task", id, { cwd: work.cwd, codeFingerprint: await worktreeFingerprint(work.cwd) });
    saveNote(input.activity.notePath!, "## Standards\nScoped changes preserve ownership.\n## Spec\nAcceptance reviewed; no unrelated changes.\n## Links\nRepo: fixture/app. Task: task, 2026-11-09.");
    const member = readBatch(batch.id).members[0];
    // The first implementation review fixes its own finding in place, as the stronger reviewer does.
    const fixed = ++reviews === 1 && member.mode === "implement" ? ["Preserve the receipt when the connection drops (feature:1)."] : [];
    if (fixed.length) fs.writeFileSync(path.join(work.cwd, "feature"), "reviewer fix " + count);
    saveNote(input.activity.notePath! + "-receipt", JSON.stringify({ kind: "batch-review", batchId: batch.id, taskId: "task", fingerprint: member.artifact!.fingerprint, verdict: "pass", findings: [], fixed }));
    saveNote("task-notes/fixture", briefPrefix + markdown + "\n## Summary\nIndependent review saved.\n## Log\nCurrent review finished.");
  } else if (input.activity?.action === "discuss") {
    const notePath = input.prompt.match(/Save exactly one JSON receipt in DevHub note ([^: ]+)/)![1];
    const key = JSON.parse(input.prompt.match(/"key":("[^"]+")/)![1]) as string;
    saveNote(notePath, JSON.stringify({ kind: "batch-decision", batchId: batch.id, taskId: "task", key, verdict: decisionBlocker ? "wait" : "proceed", reason: decisionBlocker ?? "The concrete scoped change is ready." }));
  } else saveNote("task-notes/fixture", briefPrefix + markdown);
  return updateAgentRunStatus(run, { state: "completed", conversationId: "conversation-" + id, finishedAt: Date.now(), actualRuntime: { provider: input.provider, model: input.model!, effort: input.effort!, verifiedAt: new Date().toISOString() } });
}
const baseDeps = (): AutoDeps => ({
  dispatch: fakeDispatch, findTask: async () => task,
  noteView: () => ({ view: { questions: [], bugs: [] } as unknown as TaskNoteView, markdown, notePath: "task-notes/fixture" }),
  runStatus: (_taskId, id) => readAgentRun(id)?.status.state === "completed" ? "done" : "running",
  runWork: (id) => { const spec = readAgentRun(id)!.spec; return { cwd: spec.cwd, baseSha: spec.baseSha, worktree: spec.worktree }; },
  activeHeavyJobs: () => 0, activeQaJobs: () => 0, prepareTaskQa: () => { throw new Error("No native/browser work in this fixture"); }, qaResult: async () => null,
  setNoteStatus: vi.fn(), chooseCheckout: async () => ({ mode: "worktree", reason: "isolated", decidedAt: new Date().toISOString() }), cancelRun: vi.fn(), detectUi: async () => ({ detected: false, reason: "service-only fixture" }), pickTier: async () => ({}), resolvePreview: async () => ({ url: null, state: "none", reason: "not required" }), stopPreview: vi.fn(),
});
beforeEach(async () => {
  count = 0; reviews = 0; briefPrefix = ""; decisionBlocker = undefined; delete task.jiraKey; dispatched.length = 0;
  root = fs.mkdtempSync(path.join(os.homedir(), ".devhub-batch-child-")); repo = path.join(root, "repos", "fixture"); notes = path.join(root, "notes"); fs.mkdirSync(repo, { recursive: true });
  for (const [key, value] of Object.entries({ NOTES_DIR: notes, TASKS_DIR: path.join(root, "tasks"), DEVHUB_CONFIG_DIR: path.join(root, "config"), DEVHUB_AGENT_RUNS_DIR: path.join(root, "runs"), DEVHUB_REPOS_DIR: path.join(root, "repos"), DEVHUB_STORAGE_SQLITE: "0" })) vi.stubEnv(key, value);
  await taskStorage(process.env.TASKS_DIR!).create({ id: "task", text: task.text, startDate: "2026-11-09", notePath: "task-notes/fixture" });
  const git = async (...args: string[]) => (await execExternal("git", args, { cwd: repo })).stdout.trim();
  await git("init", "-b", "main"); await git("config", "user.name", "Fixture"); await git("config", "user.email", "fixture@example.invalid"); fs.writeFileSync(path.join(repo, "base"), "base"); await git("add", "."); await git("commit", "-m", "chore: fixture"); const sha = await git("rev-parse", "HEAD");
  const now = new Date().toISOString(), role = { provider: "codex", model: "gpt-6.1-sol", effort: "high" };
  batch = { version: 1, id: randomUUID(), requestId: randomUUID(), profile: "legacy", state: "running", revision: 0, createdAt: now, updatedAt: now, origin: "http://127.0.0.1:1667", events: [], duplicates: [], selections: [{ kind: "task", id: "task" }], settings: { roles: { orchestrator: role, implementer: role, reviewer: { ...role, effort: "max" } }, concurrency: 2, endpoint: "ready-for-pr", openCursor: false, agentJudgement: true, pauseAfterPlan: false, pauseBeforePublication: false, localBuilds: true }, members: [{ taskId: "task", date: "2026-11-09", title: task.text, mode: "plan-only", notePath: "task-notes/fixture", hasPlan: false, dependencies: [], operations: [], gaps: [], repo: { name: "fixture", cwd: repo, remote: "https://github.com/fixture/app.git", destination: "fixture/app", branch: "main", sha, fetchedAt: now } }] };
  batch.grant = { at: now, expiresAt: new Date(Date.now() + 3600000).toISOString(), digest: batchScopeDigest(batch) };
  await mutateBatchLedger((ledger) => { ledger.batches.push(batch); ledger.claims["legacy:task"] = batch.id; });
  await mutateOrchestration("task", null, () => ({ ...newOrchestration({ taskId: "task", taskDate: "2026-11-09" }), batchId: batch.id, planOnly: true, repo: { name: "fixture", cwd: repo }, launchOptions: { worktree: true }, auto: newAutoState(batch.origin, false, false) }));
  vi.mocked(dispatchAgentRun).mockImplementation(fakeDispatch);
  vi.mocked(ensureBatchChecks).mockImplementation(async (_batchId, _member, cwd, runId) => {
    const fingerprint = await worktreeFingerprint(cwd);
    const id = randomUUID();
    await updateWorkflow("task", undefined, (workflow) => { workflow.checks.push({ id, runId, cwd, fingerprint, command: "fixture validated checks", startedAt: new Date().toISOString(), exitCode: 0, outcome: "passed" }); return "Fixture verification passed"; });
    await mutateBatch(batch.id, (current) => { current.members[0].verification = { fingerprint, checkIds: [id] }; });
    return true;
  });
});
afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks(); fs.rmSync(root, { recursive: true, force: true }); });
async function ticks(deps = baseDeps()) {
  for (let tick = 0; tick < 24 && !readBatch(batch.id).members[0].terminal; tick++) {
    const current = readOrchestration("task")!;
    await advanceAuto("task", batchChildDeps(current, deps, notes), notes);
    const pr = readBatch(batch.id).members[0].pr;
    if (pr?.pipelineFirst && pr.checkedAt && ["pending", "none", "unavailable"].includes(pr.checks) && readOrchestration("task")!.auto!.verify?.reviewDone) break;
  }
}
it("keeps webpage output in the approved batch scope and hands it to planning workers", async () => {
  await mutateBatch(batch.id, (current) => {
    current.settings.outputFormat = "webpage";
    current.grant!.digest = batchScopeDigest(current);
  });
  const current = readOrchestration("task")!;
  await advanceAuto("task", batchChildDeps(current, baseDeps(), notes), notes);
  const planners = dispatched.filter((run) => run.activity?.action === "plan");
  expect(planners).toHaveLength(1);
  expect(planners[0].prompt).toContain("/api/tasks/webpage?taskProfile=legacy");
  expect(dispatched.filter((run) => run.activity?.action === "review").every((run) => !run.prompt.includes("/api/tasks/webpage"))).toBe(true);
  expect(readBatch(batch.id).settings.outputFormat).toBe("webpage");
});
it.each(["review", "decision"] as const)("accepts conventional commit bodies in %s receipts while retaining subject and size limits", (kind) => {
  const envelope = kind === "review"
    ? { kind: "batch-review", batchId: batch.id, taskId: "task", fingerprint: "artifact", verdict: "pass", findings: [] }
    : { kind: "batch-decision", batchId: batch.id, taskId: "task", key: "publication", verdict: "proceed", reason: "The reviewed artifact is ready." };
  const schema = kind === "review" ? reviewReceiptSchema : decisionReceiptSchema;
  const parse = (commitMessage: string) => schema.safeParse({ ...envelope, publicationDraft: { title: "Patch the driver", body: "Upgrade the driver and use the existing pipeline.", commitMessage } });
  for (const message of ["fix: upgrade the driver", "fix(db)!: upgrade the driver\n\nPreserve compatible error handling.\n\nRefs: PTF-5526", "chore: update the lockfile\r\n\r\nUse the patched release.", "fix: " + "a".repeat(235) + "\n\n" + "b".repeat(500)]) {
    expect(parse(message).success, message).toBe(true);
  }
  for (const message of ["Upgrade the driver\n\nPreserve compatible error handling.", "fix: upgrade the driver\nA body needs a blank line.", "unknown: upgrade the driver", "fix: ", "fix: " + "a".repeat(236), "fix: update\n\n" + "b".repeat(10000)]) {
    expect(parse(message).success, message.slice(0, 60)).toBe(false);
  }
  if (kind === "review") expect(reviewReceiptSchema.safeParse({ ...envelope, findings: ["Unresolved breaking change"] }).success).toBe(false);
});
it.each(["corrected", "stale-artifact", "unverified", "unchanged-work", "changed-work", "committed-work"] as const)("re-reads only a corrected owned review covering unchanged work after a parent-only blocker (%s)", async (scenario) => {
  const implementation = scenario.endsWith("-work");
  const changedWork = scenario === "changed-work" || scenario === "committed-work";
  const freshReview = changedWork || scenario === "unverified";
  if (implementation) {
    reviews = 1;
    await mutateBatch(batch.id, (current) => { current.members[0].mode = "implement"; current.grant!.digest = batchScopeDigest(current); });
    await mutateOrchestration("task", null, (current) => { current!.planOnly = false; return current; });
  }
  const deps = baseDeps();
  deps.dispatch = async (input) => {
    const run = await fakeDispatch(input);
    if (input.activity?.action === "review") saveNote(input.activity.notePath! + "-receipt", JSON.stringify({ kind: "batch-review", batchId: batch.id, taskId: "task", fingerprint: readBatch(batch.id).members[0].artifact!.fingerprint, verdict: "pass", findings: [], publicationDraft: { title: "Patch the driver", body: "Use the patched driver.", commitMessage: "Upgrade the driver" } }));
    return run;
  };
  const failure = await ticks(deps).catch((error: unknown) => error);
  if (!(failure instanceof Error)) throw new Error("The malformed draft must fail before its review can be accepted.");
  expect(failure.message).toMatch(/commitMessage/);
  const child = readOrchestration("task")!, runId = child.auto!.verify!.reviewRunId!;
  const reviewer = readAgentRun(runId)!, notePath = reviewer.spec.activity!.notePath! + "-receipt";
  const receipt = { kind: "batch-review", batchId: batch.id, taskId: "task", fingerprint: readBatch(batch.id).members[0].artifact!.fingerprint, verdict: "pass", findings: [], fixed: [] };
  expect(readBatch(batch.id).members[0].review).toBeUndefined();
  expect(readBatch(batch.id).members[0].actualRoles?.reviewer?.runId).toBe(runId);
  expect(child.status).toBe("running");
  expect(child.auto!.waiting).toBeUndefined();
  // The batch reconcile catch stores this failure on the parent; the child's failure is only a UI projection.
  await mutateBatch(batch.id, (current) => { current.members[0].blocker = failure.message; });
  const commitMessage = "fix: upgrade the driver\n\nUse the patched driver with compatible error handling.";
  saveNote(notePath, JSON.stringify({ ...receipt, ...(scenario === "stale-artifact" ? { fingerprint: "old-artifact" } : {}), publicationDraft: { title: "Patch the driver", body: "Use the patched driver.", commitMessage } }));
  if (scenario === "unverified") updateAgentRunStatus(reviewer, { actualRuntime: undefined });
  if (changedWork) {
    const cwd = child.auto!.work!.worktree?.path ?? child.auto!.work!.cwd;
    fs.writeFileSync(path.join(cwd, "feature"), "Correction after the old review finished");
    if (scenario === "committed-work") {
      await execExternal("git", ["add", "feature"], { cwd });
      await execExternal("git", ["commit", "-m", "fix: simplify the dependency upgrade"], { cwd });
    }
  }
  if (implementation) await mutateOrchestration("task", null, (current) => { current!.status = "starting"; return current; });
  deps.dispatch = fakeDispatch;
  await controlBatch({ profile: "legacy", batchId: batch.id, revision: readBatch(batch.id).revision, action: "retry", taskId: "task", interruptOwned: false });
  expect(readOrchestration("task")!.auto!.verify?.reviewRunId).toBe(freshReview ? undefined : runId);
  expect(readOrchestration("task")!.auto!.verify?.reviewDone).toBeUndefined();
  expect(readBatch(batch.id).members[0].review).toBeUndefined();
  if (scenario === "stale-artifact") {
    await expect(ticks(deps)).rejects.toThrow("Review receipt does not cover the current artifact");
    expect(readBatch(batch.id).members[0].terminal).toBeUndefined();
  } else {
    await ticks(deps);
    const member = readBatch(batch.id).members[0];
    expect(member.terminal).toBe(implementation ? "ready-for-pr" : "plan-ready");
    expect(member.review?.runId).toBe(freshReview ? readOrchestration("task")!.auto!.verify!.reviewRunId : runId);
    if (freshReview) expect(member.review?.runId).not.toBe(runId);
    if (implementation) expect(member.review?.fingerprint).toBe(await worktreeFingerprint(member.artifact!.cwd));
    if (!freshReview) expect(member.publicationDraft?.commitMessage).toBe(commitMessage);
  }
  expect(dispatched.filter((input) => input.activity?.action === "review")).toHaveLength(freshReview ? 2 : 1);
});
it.each(["unchanged", "edited", "draft-skipped", "missing", "unavailable-403", "unavailable-malformed"] as const)("overlaps PR checks and review, then completes only the verified repaired head (%s)", async (scenario) => {
  saveNote("task-notes/fixture", "## Brief\nUpgrade the dependency and install the lockfile using the existing test pipeline.");
  const git = async (...args: string[]) => (await execExternal("git", args, { cwd: repo })).stdout.trim();
  const remote = path.join(root, "remote.git");
  await execExternal("git", ["init", "--bare", remote], { cwd: repo });
  await git("remote", "add", "origin", remote); await git("checkout", "-b", "feat/fixture");
  if (scenario === "missing") {
    fs.mkdirSync(path.join(repo, ".github/workflows"), { recursive: true });
    fs.writeFileSync(path.join(repo, ".github/workflows/ci.yml"), "on: pull_request\njobs: {}\n");
  }
  await mutateBatch(batch.id, (current) => {
    current.settings.endpoint = "ready-pr"; current.members[0].mode = "implement";
    current.members[0].repo!.remote = remote;
    current.grant!.digest = batchScopeDigest(current);
  });
  await mutateOrchestration("task", null, (current) => {
    current!.planOnly = false; current!.auto!.phase = "baseline"; current!.launchOptions = { skipPlan: true }; return current;
  });
  let passing = false, creates = 0;
  let pr: { url: string; headRefName: string; headRefOid: string; baseRefName: string; isDraft: boolean; state: string; title: string; body: string } | undefined;
  vi.mocked(execGh).mockImplementation(async (args, options) => {
    if (args[0] === "api" && String(args[1]).includes("check-runs")) {
      if (!passing && scenario === "unavailable-403") throw new Error("HTTP 403: Resource not accessible by integration");
      if (!passing && scenario === "unavailable-malformed") return { stdout: JSON.stringify([{ check_runs: null }]), stderr: "" };
      const skipped = scenario === "draft-skipped" && pr?.isDraft;
      return { stdout: JSON.stringify([{ check_runs: scenario === "missing" && !passing ? [] : [{ status: passing || skipped ? "completed" : "in_progress", conclusion: passing ? "success" : skipped ? "skipped" : null }] }]), stderr: "" };
    }
    if (args[0] === "api" && String(args[1]).includes("/status?")) return { stdout: JSON.stringify([{ statuses: [] }]), stderr: "" };
    if (args[0] === "api" && String(args[1]).includes("/pulls?")) {
      if (pr) pr.headRefOid = await git("rev-parse", "HEAD");
      return { stdout: JSON.stringify(pr ? [{ html_url: pr.url, draft: pr.isDraft, state: "open", head: { ref: pr.headRefName, sha: pr.headRefOid }, base: { ref: pr.baseRefName } }] : []), stderr: "" };
    }
    if (args[1] === "create") {
      creates++;
      expect(args).toContain("--draft");
      expect(dispatched.some((input) => input.activity?.action === "review")).toBe(false);
      pr = { url: "https://github.com/fixture/app/pull/1", headRefName: "feat/fixture", headRefOid: await git("rev-parse", "HEAD"), baseRefName: "main", isDraft: true, state: "OPEN", title: String(args[args.indexOf("--title") + 1]), body: options?.input ?? "" };
      return { stdout: pr.url, stderr: "" };
    }
    if (args[1] === "view") return { stdout: JSON.stringify(pr), stderr: "" };
    if (args[1] === "edit") { pr!.title = String(args[args.indexOf("--title") + 1]); pr!.body = options?.input ?? ""; return { stdout: "", stderr: "" }; }
    if (args[1] === "ready") {
      expect(passing || scenario === "draft-skipped" || scenario === "missing").toBe(true);
      expect(readBatch(batch.id).members[0].review?.verdict).toBe("pass");
      expect(readBatch(batch.id).members[0].terminal).toBeUndefined();
      pr!.isDraft = false; return { stdout: "", stderr: "" };
    }
    throw new Error("Unexpected GitHub operation: " + args.join(" "));
  });
  await ticks();
  let member = readBatch(batch.id).members[0];
  expect(creates).toBe(1);
  expect(member.pr).toMatchObject({ isDraft: !["draft-skipped", "missing"].includes(scenario), pipelineFirst: true, checks: scenario.startsWith("unavailable") ? "unavailable" : scenario === "missing" ? "none" : "pending" });
  expect(member.terminal).toBeUndefined();
  expect(member.review?.fixed).toBeTruthy();
  expect(readWorkflow("task").checks).toHaveLength(0);
  expect(batchWorkSlots(readBatch(batch.id))).toBe(0);
  expect(dispatched.map((input) => input.activity?.action)).toEqual(["implement", "review"]);
  expect(dispatched[1]?.effort).toBe("high");
  expect(ensureBatchChecks).not.toHaveBeenCalled();
  if (scenario === "edited") {
    const oldHead = member.pr!.head;
    fs.writeFileSync(path.join(member.artifact!.cwd, "feature"), "edit made while CI was pending");
    const current = readOrchestration("task")!;
    await advanceAuto("task", batchChildDeps(current, baseDeps(), notes), notes);
    expect(readBatch(batch.id).members[0].review).toBeUndefined();
    expect(readOrchestration("task")!.auto!.verify).toEqual({});
    await ticks();
    member = readBatch(batch.id).members[0];
    expect(member.pr!.head).not.toBe(oldHead);
    expect(member.review?.fingerprint).toBe(member.artifact?.fingerprint);
    expect(dispatched.filter((input) => input.activity?.action === "review")).toHaveLength(2);
    expect(fs.readFileSync(path.join(member.artifact!.cwd, "feature"), "utf8")).toBe("edit made while CI was pending");
    expect(member.terminal).toBeUndefined();
  }
  if (scenario.startsWith("unavailable")) {
    const since = member.pr!.ciUnreportedSince;
    expect(since).toBeDefined();
    await mutateBatch(batch.id, (current) => { delete current.members[0].pr!.checkedAt; });
    const current = readOrchestration("task")!;
    await advanceAuto("task", batchChildDeps(current, baseDeps(), notes), notes);
    expect(readBatch(batch.id).members[0].pr!.ciUnreportedSince).toBe(since);
    expect(readWorkflow("task").checks).toHaveLength(0);
  }
  if (scenario === "missing" || scenario.startsWith("unavailable")) {
    await mutateBatch(batch.id, (current) => { current.members[0].pr!.ciUnreportedSince = new Date(Date.now() - 301_000).toISOString(); delete current.members[0].pr!.checkedAt; });
    const current = readOrchestration("task")!;
    await advanceAuto("task", batchChildDeps(current, baseDeps(), notes), notes);
    expect(readOrchestration("task")!.auto!.phase).toBe("fix");
    expect(readOrchestration("task")!.auto!.findings!.join(" ")).toContain(scenario === "missing" ? "No PR check has executed" : "GitHub CI verification has been unavailable");
    expect(readBatch(batch.id).members[0].terminal).toBeUndefined();
    expect(readWorkflow("task").checks).toHaveLength(0);
  }
  passing = true;
  await mutateBatch(batch.id, (current) => { delete current.members[0].pr!.checkedAt; });
  await ticks();
  member = readBatch(batch.id).members[0];
  expect(creates).toBe(1);
  expect(member.terminal).toBe("published");
  expect(member.pr).toMatchObject({ isDraft: false, checks: "passing" });
  expect(member.review?.fingerprint).toBe(member.artifact?.fingerprint);
  expect(member.verification?.fingerprint).toBe(member.artifact?.fingerprint);
  expect(member.pr?.head).toBe(await git("rev-parse", "HEAD"));
  expect(pr?.body).toContain("pipeline passed");
  expect(dispatched.filter((input) => input.activity?.action === "discuss")).toHaveLength(0);
});
it.each([false, true])("adopts only a validated Jira-backed legacy review and its exact ready PR (invalid=%s)", async (invalid) => {
  briefPrefix = "## Brief\nScoped upgrade.\n"; saveNote("task-notes/fixture", briefPrefix + markdown);
  task.jiraKey = "FAKE-1"; await taskStorage(process.env.TASKS_DIR!).patch("task", { jiraKey: task.jiraKey });
  const source = await refreshSourceContext("task", null);
  await acknowledgeSourceContext("task", source.snapshot!.revision, source.briefRevision);
  const git = async (...args: string[]) => (await execExternal("git", args, { cwd: repo })).stdout.trim();
  const remote = path.join(root, "remote.git");
  await execExternal("git", ["init", "--bare", remote], { cwd: repo });
  await git("remote", "add", "origin", remote); await git("checkout", "-b", "feat/legacy");
  await mutateBatch(batch.id, (current) => {
    current.members[0].mode = "implement"; current.members[0].repo!.remote = remote;
    Object.assign(current.members[0], { sourceRevision: source.snapshot!.revision, briefRevision: source.briefRevision });
    current.grant!.digest = batchScopeDigest(current);
  });
  await mutateOrchestration("task", null, (current) => {
    current!.planOnly = false; current!.auto!.phase = "verify"; current!.auto!.attempt = 1;
    current!.auto!.work = { cwd: repo, baseSha: batch.members[0].repo!.sha };
    current!.launchOptions = { stepOverrides: { implement: batch.settings.roles.implementer, review: batch.settings.roles.reviewer } };
    return current;
  });
  const deps = batchChildDeps(readOrchestration("task")!, baseDeps(), notes);
  const implementer = await deps.dispatch({ provider: "", cwd: repo, depth: 0, prompt: "Upgrade the dependency", activity: { source: "interactive", action: "implement", taskId: "task", taskDate: "2026-11-09" } });
  await git("add", "."); await git("commit", "-m", "chore: dependency upgrade"); await git("push", "-u", "origin", "HEAD");
  await mutateOrchestration("task", null, (current) => {
    current!.auto!.runs.push({ runId: implementer.spec.id, phase: "implement", round: 0, attempt: 1, at: new Date().toISOString() });
    return current;
  });
  const record = readOrchestration("task")!;
  expect(await deps.beforeReview!(record)).toBe(true);
  const reviewer = await deps.dispatch({ provider: "", cwd: repo, depth: 0, prompt: "Review the upgrade", activity: { source: "interactive", action: "review", taskId: "task", taskDate: "2026-11-09" } });
  await mutateOrchestration("task", null, (current) => {
    current!.auto!.runs.push({ runId: reviewer.spec.id, phase: "verify", round: 0, attempt: 1, at: new Date().toISOString() });
    return current;
  });
  expect(await deps.reviewResult!(readOrchestration("task")!, reviewer.spec.id)).toEqual([]);
  const notePath = reviewer.spec.activity!.notePath!;
  await taskStorage(process.env.TASKS_DIR!).patch("task", { links: [{ kind: "note", id: notePath, href: "/notes/" + notePath, label: "Independent review" }] });
  if (invalid) saveNote(notePath + "-receipt", JSON.stringify({ kind: "batch-review", batchId: batch.id, taskId: "task", fingerprint: "wrong-artifact", verdict: "pass", findings: [], fixed: [] }));
  await mutateOrchestration("task", null, (current) => {
    current!.auto!.verify = { reviewRunId: reviewer.spec.id, reviewDone: true, qaSkipped: "Service-only upgrade" };
    current!.auto!.attempt++;
    return current;
  });
  await mutateBatch(batch.id, (current) => { current.settings.endpoint = "ready-pr"; current.grant!.digest = batchScopeDigest(current); });
  vi.mocked(ensureBatchChecks).mockClear();
  let passing = false;
  const pr = { url: "https://github.com/fixture/app/pull/9", headRefName: "feat/legacy", headRefOid: await git("rev-parse", "HEAD"), baseRefName: "main", isDraft: false, state: "OPEN", title: "Upgrade", body: "Existing ready PR" };
  vi.mocked(execGh).mockImplementation(async (args, options) => {
    if (args[0] === "api" && String(args[1]).includes("check-runs")) return { stdout: JSON.stringify([{ check_runs: [{ status: passing ? "completed" : "in_progress", conclusion: passing ? "success" : null }] }]), stderr: "" };
    if (args[0] === "api" && String(args[1]).includes("/status?")) return { stdout: JSON.stringify([{ statuses: [] }]), stderr: "" };
    if (args[0] === "api" && String(args[1]).includes("/pulls?")) {
      pr.headRefOid = await git("rev-parse", "HEAD");
      return { stdout: JSON.stringify([{ html_url: pr.url, draft: false, state: "open", head: { ref: pr.headRefName, sha: pr.headRefOid }, base: { ref: pr.baseRefName } }]), stderr: "" };
    }
    if (args[1] === "view") return { stdout: JSON.stringify(pr), stderr: "" };
    if (args[1] === "edit") { pr.body = options?.input ?? ""; return { stdout: "", stderr: "" }; }
    throw new Error("Unexpected GitHub operation: " + args.join(" "));
  });
  expect(readSourceContext("task").stale).toBe(true);
  if (invalid) {
    await expect(ticks()).rejects.toThrow("Review receipt does not cover the current artifact");
    expect(readSourceContext("task").stale).toBe(true);
    expect(readBatch(batch.id).members[0].pr).toBeUndefined();
    expect(readBatch(batch.id).members[0].terminal).toBeUndefined();
    return;
  }
  await ticks();
  expect(readBatch(batch.id).members[0].pr).toMatchObject({ url: pr.url, pipelineFirst: true, checks: "pending" });
  expect(readBatch(batch.id).members[0].terminal).toBeUndefined();
  expect(ensureBatchChecks).not.toHaveBeenCalled();
  expect(readSourceContext("task").stale).toBe(false);
  expect(readBatch(batch.id).grant?.digest).toBe(batchScopeDigest(readBatch(batch.id)));
  expect(dispatched.map((input) => input.activity?.action)).toEqual(["implement", "review"]);
  passing = true;
  await mutateBatch(batch.id, (current) => { delete current.members[0].pr!.checkedAt; });
  await ticks();
  expect(readBatch(batch.id).members[0].terminal).toBe("published");
  expect(readBatch(batch.id).members[0].review?.runId).toBe(reviewer.spec.id);
  expect(ensureBatchChecks).not.toHaveBeenCalled();
});
it.each([false, true])("keeps Jira-backed plan-only review edits inside the approved brief (external=%s)", async (external) => {
  briefPrefix = "## Brief\nInvestigate the upgrade.\n"; saveNote("task-notes/fixture", briefPrefix);
  task.jiraKey = "FAKE-1"; await taskStorage(process.env.TASKS_DIR!).patch("task", { jiraKey: task.jiraKey });
  const source = await refreshSourceContext("task", null);
  await acknowledgeSourceContext("task", source.snapshot!.revision, source.briefRevision);
  await mutateBatch(batch.id, (current) => {
    Object.assign(current.members[0], { sourceRevision: source.snapshot!.revision, briefRevision: source.briefRevision, planInput: { sourceRevision: source.snapshot!.revision, briefRevision: source.briefRevision, outsidePlan: taskBriefIdentity("task").outsidePlan } });
    current.grant!.digest = batchScopeDigest(current);
  });
  const deps = { ...baseDeps(), dispatch: async (input: AgentDispatchInput) => {
    const run = await fakeDispatch(input);
    if (input.activity?.action === "review") {
      const notePath = input.activity.notePath!;
      saveNote("task-notes/fixture", (external ? "## Brief\nUnrelated changed scope.\n" : briefPrefix) + markdown.replace("Preserve prior receipts.", "Preserve receipts and verify the breaking-change checklist."));
      saveNote(notePath + "-receipt", JSON.stringify({ kind: "batch-review", batchId: batch.id, taskId: "task", fingerprint: readBatch(batch.id).members[0].artifact!.fingerprint, verdict: "pass", findings: [], fixed: ["Clarified the plan's compatibility check."] }));
      await taskStorage(process.env.TASKS_DIR!).patch("task", { links: [{ kind: "note", id: notePath, href: "/notes/" + notePath, label: "Independent review" }] });
    }
    return run;
  } };
  if (external) {
    await expect(ticks(deps)).rejects.toThrow(BRIEF_DRIFT_BLOCKER);
    expect(readSourceContext("task").stale).toBe(true);
    expect(readBatch(batch.id).members[0].terminal).toBeUndefined();
    return;
  }
  await ticks(deps);
  expect(readBatch(batch.id).members[0].terminal).toBe("plan-ready");
  expect(readSourceContext("task").stale).toBe(false);
  expect(readBatch(batch.id).grant?.digest).toBe(batchScopeDigest(readBatch(batch.id)));
  expect(dispatched.map((input) => input.activity?.action)).toEqual(["plan", "review"]);
});
it.each(["failed", "interrupted"])("sends stopped host checks into Auto's fix loop before independent review (%s)", async (outcome) => {
  await mutateBatch(batch.id, (current) => { current.members[0].mode = "implement"; current.grant!.digest = batchScopeDigest(current); });
  await mutateOrchestration("task", null, (current) => { current!.planOnly = false; return current; });
  vi.mocked(ensureBatchChecks).mockRejectedValueOnce(new BatchVerificationFailure([`npm run ci ${outcome}. Log: /owned/check.log`]));
  await ticks();
  expect(readBatch(batch.id).members[0].terminal).toBe("ready-for-pr");
  const fix = dispatched.find((input) => input.prompt.includes("/owned/check.log"));
  expect(fix?.activity?.action).toBe("implement");
  // Batch members work in the shared checkout on their task branch, not a per-task worktree.
  expect(fix?.inherit?.worktree).toBeUndefined();
  // One check-repair round; the review fixed its own finding instead of starting a second.
  expect(readOrchestration("task")!.auto!.round).toBe(1);
  expect(readBatch(batch.id).members[0].review?.verdict).toBe("pass");
  expect(fs.existsSync(path.join(repo, "feature"))).toBe(true);
});
it("stops repeated check failures at the fix cap and never retries uncertain command ownership", async () => {
  await mutateBatch(batch.id, (current) => { current.members[0].mode = "implement"; current.grant!.digest = batchScopeDigest(current); });
  await mutateOrchestration("task", null, (current) => { current!.planOnly = false; return current; });
  vi.mocked(ensureBatchChecks).mockRejectedValue(new BatchVerificationFailure(["npm run ci failed. Log: /owned/check.log"]));
  await ticks();
  expect(readOrchestration("task")!.auto!.waiting?.kind).toBe("cap");
  expect(dispatched.filter((input) => input.activity?.action === "implement")).toHaveLength(3);
  expect(dispatched.some((input) => input.activity?.action === "review")).toBe(false);
  vi.mocked(ensureBatchChecks).mockRejectedValue(new Error("Command ownership remains reserved"));
  const record = readOrchestration("task")!;
  await expect(batchChildDeps(record, baseDeps(), notes).beforeReview!(record)).rejects.toThrow("ownership remains reserved");
});
it("rehydrates plan-only through an independent guarded plan review, then stops in Planning without implementing", async () => {
  const deps = baseDeps();
  await ticks();
  expect(readBatch(batch.id).members[0].terminal).toBe("plan-ready");
  expect(dispatched.map((input) => input.activity?.action)).toEqual(["plan", "review"]);
  expect(dispatched[1]).toMatchObject({ depth: 1, reviewRun: true, model: "gpt-6.1-sol", effort: "max" });
  expect(dispatched[1].prompt).toContain("## Standards");
  expect(ensureBatchChecks).not.toHaveBeenCalled();
  expect(fs.existsSync(path.join(repo, "feature"))).toBe(false);
  // Once saved, repeated reconciliation must not advance revisions for identical runtime evidence.
  const record = readOrchestration("task")!;
  await batchChildDeps(record, deps, notes).beforeStep!(record);
  const before = readBatch(batch.id).revision;
  await batchChildDeps(record, deps, notes).beforeStep!(record);
  expect(readBatch(batch.id).revision).toBe(before);
});
it.each([
  { repoLink: undefined, inline: false }, { repoLink: "fixture/app", inline: false }, { repoLink: "fixture", inline: false }, { repoLink: "other/app", inline: false },
  { repoLink: undefined, inline: true }, { repoLink: "fixture/app", inline: true }, { repoLink: "other/app", inline: true },
])("continues from owned planning only within the approved repository (%j)", async ({ repoLink, inline }) => {
  briefPrefix = "## Brief\nScoped input.\n";
  saveNote("task-notes/fixture", briefPrefix);
  task.jiraKey = "FAKE-1"; await taskStorage(process.env.TASKS_DIR!).patch("task", { jiraKey: task.jiraKey });
  const source = await refreshSourceContext("task", null);
  await acknowledgeSourceContext("task", source.snapshot!.revision, source.briefRevision);
  await mutateBatch(batch.id, (current) => { const member = current.members[0]; member.mode = "implement"; member.jira = { key: "FAKE-1", status: "In Progress" }; member.sourceRevision = source.snapshot!.revision; member.briefRevision = source.briefRevision; current.grant!.digest = batchScopeDigest(current); });
  await mutateOrchestration("task", null, (current) => { current!.planOnly = false; if (inline) { current!.auto!.phase = "baseline"; current!.launchOptions = { skipPlan: true }; } return current; });
  const deps = { ...baseDeps(), dispatch: async (input: AgentDispatchInput) => {
    const run = await fakeDispatch(input);
    if (input.activity?.action === (inline ? "implement" : "plan")) {
      if (inline) saveNote("task-notes/fixture", briefPrefix + markdown);
      if (repoLink) await taskStorage(process.env.TASKS_DIR!).patch("task", { links: [{ kind: "repo", id: repoLink, label: "fixture" }] });
    }
    return run;
  } };
  if (repoLink === "other/app") {
    await expect(ticks(deps)).rejects.toThrow("The brief changed outside this owned plan");
    expect(dispatched.some((input) => input.activity?.action === (inline ? "review" : "implement"))).toBe(false);
    return;
  }
  await ticks(deps);
  expect(readBatch(batch.id).members[0].terminal).toBe("ready-for-pr");
  expect(readSourceContext("task").stale).toBe(false);
  expect(readBatch(batch.id).grant?.digest).toBe(batchScopeDigest(readBatch(batch.id)));
  if (inline) expect(dispatched.some((input) => input.activity?.action === "plan")).toBe(false);
  expect(dispatched.some((input) => input.prompt.includes("ack-plan:"))).toBe(false);
});
it("does not absorb an unrelated brief edit into a planner acknowledgement", async () => {
  briefPrefix = "## Brief\nScoped input.\n"; saveNote("task-notes/fixture", briefPrefix);
  task.jiraKey = "FAKE-1"; await taskStorage(process.env.TASKS_DIR!).patch("task", { jiraKey: task.jiraKey });
  const source = await refreshSourceContext("task", null);
  await acknowledgeSourceContext("task", source.snapshot!.revision, source.briefRevision);
  await mutateBatch(batch.id, (current) => { Object.assign(current.members[0], { mode: "implement", sourceRevision: source.snapshot!.revision, briefRevision: source.briefRevision }); current.grant!.digest = batchScopeDigest(current); });
  await mutateOrchestration("task", null, (current) => { current!.planOnly = false; return current; });
  const deps = baseDeps();
  deps.dispatch = async (input) => {
    const run = await fakeDispatch(input);
    if (input.activity?.action === "plan") {
      briefPrefix = "## Brief\nUnrelated changed scope.\n"; saveNote("task-notes/fixture", briefPrefix + markdown);
    }
    return run;
  };
  await expect(ticks(deps)).rejects.toThrow("outside this owned plan");
  expect(dispatched.some((input) => input.activity?.action === "implement")).toBe(false);
  expect(readSourceContext("task").stale).toBe(true);
});
it.each(["owned", "foreign-note", "authored-brief", "invalid-receipt"] as const)("acknowledges only the validated owned review link (%s)", async (scenario) => {
  briefPrefix = "## Brief\nScoped input.\n";
  saveNote("task-notes/fixture", briefPrefix + markdown);
  task.jiraKey = "FAKE-1"; await taskStorage(process.env.TASKS_DIR!).patch("task", { jiraKey: task.jiraKey });
  const source = await refreshSourceContext("task", null);
  await acknowledgeSourceContext("task", source.snapshot!.revision, source.briefRevision);
  await mutateBatch(batch.id, (current) => {
    Object.assign(current.members[0], { mode: "implement", sourceRevision: source.snapshot!.revision, briefRevision: source.briefRevision });
    current.grant!.digest = batchScopeDigest(current);
  });
  await mutateOrchestration("task", null, (current) => { current!.planOnly = false; current!.auto!.phase = "baseline"; current!.launchOptions = { skipPlan: true }; return current; });
  const deps = { ...baseDeps(), dispatch: async (input: AgentDispatchInput) => {
    const run = await fakeDispatch(input);
    if (input.activity?.action === "review") {
      const notePath = input.activity.notePath!;
      await taskStorage(process.env.TASKS_DIR!).patch("task", { links: [{ kind: "note", id: scenario === "foreign-note" ? "unrelated/review" : notePath, href: "/notes/" + (scenario === "foreign-note" ? "unrelated/review" : notePath), label: "Independent review" }] });
      if (scenario === "authored-brief") saveNote("task-notes/fixture", "## Brief\nChanged requested scope.\n" + markdown);
      if (scenario === "invalid-receipt") saveNote(notePath + "-receipt", JSON.stringify({ kind: "batch-review", batchId: batch.id, taskId: "task", fingerprint: "wrong-artifact", verdict: "pass", findings: [], fixed: [] }));
    }
    return run;
  } };
  if (scenario !== "owned") {
    await expect(ticks(deps)).rejects.toThrow(scenario === "invalid-receipt" ? "Review receipt does not cover" : BRIEF_DRIFT_BLOCKER);
    expect(readSourceContext("task").stale).toBe(true);
    expect(readBatch(batch.id).members[0].terminal).toBeUndefined();
    return;
  }
  await ticks(deps);
  expect(readBatch(batch.id).members[0].terminal).toBe("ready-for-pr");
  expect(readSourceContext("task").stale).toBe(false);
  expect(readBatch(batch.id).grant?.digest).toBe(batchScopeDigest(readBatch(batch.id)));
  expect(dispatched.find((input) => input.activity?.action === "review")?.prompt).toContain("do not call tasks_context_sync");
});
it.each(["isolated-base", "owned-worktree", "missing-native-target"])("lets Auto implement from its approved base without a read-only decision gate (%s)", async (scenario) => {
  const git = async (...args: string[]) => (await execExternal("git", args, { cwd: repo })).stdout.trim();
  const base = batch.members[0].repo!.sha;
  saveNote("task-notes/fixture", markdown);
  await git("switch", "-c", "unrelated-local-work");
  fs.writeFileSync(path.join(repo, "unrelated-commit"), "another task");
  await git("add", "unrelated-commit"); await git("commit", "-m", "chore: unrelated local work");
  fs.writeFileSync(path.join(repo, "base"), "dirty local changes");
  fs.writeFileSync(path.join(repo, "untracked-local"), "another task");
  const sharedStatus = await git("status", "--porcelain");
  const owned = scenario === "owned-worktree" ? await createRunWorktree(repo, "run-owned000001-deadbeef", undefined, base) : undefined;
  if (owned) fs.writeFileSync(path.join(owned.cwd, "owned-change"), "current batch artifact");
  if (scenario === "missing-native-target") decisionBlocker = "A required native device target is missing.";
  await mutateBatch(batch.id, (current) => { current.members[0].mode = "implement"; current.members[0].hasPlan = true; current.grant!.digest = batchScopeDigest(current); });
  await mutateOrchestration("task", null, (current) => { current!.planOnly = false; current!.auto!.phase = "implement"; current!.auto!.work = owned; return current; });
  const record = readOrchestration("task")!;
  const deps = batchChildDeps(record, baseDeps(), notes);
  expect(await deps.beforeStep!(record)).toBe(true);
  expect(readBatch(batch.id).members[0].decisions).toBeUndefined();
  const worker = await deps.dispatch({ provider: "codex", cwd: repo, worktree: true, depth: 0, prompt: "Implement the saved plan", activity: { source: "interactive", action: "implement", taskId: "task", taskDate: "2026-11-09" } });
  expect(worker.spec.cwd).not.toBe(repo);
  expect(worker.spec.baseSha).toBe(base);
  expect((await execExternal("git", ["rev-parse", "HEAD"], { cwd: worker.spec.cwd })).stdout.trim()).toBe(base);
  expect(fs.readFileSync(path.join(worker.spec.cwd, "base"), "utf8")).toBe("base");
  expect(fs.existsSync(path.join(worker.spec.cwd, "unrelated-commit"))).toBe(false);
  expect(fs.existsSync(path.join(worker.spec.cwd, "untracked-local"))).toBe(false);
  if (owned) {
    expect(worker.spec.cwd).toBe(owned.cwd);
    expect(fs.existsSync(path.join(worker.spec.cwd, "owned-change"))).toBe(true);
  }
  expect(dispatched[0]).toMatchObject({ worktree: !owned, baseRef: base, activity: { action: "implement" } });
  expect(dispatched[0].prompt).toContain("Never ask the host to prepare .devhub/native-checks.json");
  expect(dispatched[0].prompt).toContain("A missing native-checks.json is not a verification gap");
  expect(dispatched[0].prompt).toContain("Verify with focused checks only");
  expect(dispatched[0].prompt).toContain("device verification belongs to QA");
  expect(dispatched[0].prompt).not.toContain("self-test");
  expect(dispatched[0].prompt).not.toContain("xcrun simctl boot");
  expect(dispatched[0].prompt).not.toMatch(/prepare the \.devhub\/native-checks|This run cannot start the upstart or simulator|host still owns managed preview\/QA leases and declared \.devhub\/native-checks/);
  expect(await git("branch", "--show-current")).toBe("unrelated-local-work");
  expect(await git("status", "--porcelain")).toBe(sharedStatus);
  expect(dispatched).toHaveLength(1);
});
it.each(["plan-only", "implement"] as const)("rechecks the final %s artifact after a QA wait before closing the member", async (mode) => {
  reviews = 1;
  await mutateBatch(batch.id, (current) => { current.members[0].mode = mode; current.grant!.digest = batchScopeDigest(current); });
  await mutateOrchestration("task", null, (current) => { current!.planOnly = mode === "plan-only"; return current; });
  let qaFinished = false;
  let releaseReview = false;
  const deps = { ...baseDeps(), runStatus: (_taskId: string, runId: string) => !releaseReview && readAgentRun(runId)?.spec.activity?.action === "review" ? "running" as const : "done" as const, qaResult: async () => ({ finished: qaFinished, status: "passed" as const, bugs: 0, failing: [] }) };
  for (let tick = 0; tick < 24 && readBatch(batch.id).members[0].review?.verdict !== "pass"; tick++) {
    const record = readOrchestration("task")!;
    if (record.auto?.verify?.reviewRunId) { await mutateOrchestration("task", null, (current) => { current!.auto!.verify!.qaRunId = "owned-qa-wait"; delete current!.auto!.verify!.qaSkipped; return current; }); releaseReview = true; }
    await advanceAuto("task", batchChildDeps(readOrchestration("task")!, deps, notes), notes);
  }
  const member = readBatch(batch.id).members[0];
  expect(member.review?.verdict).toBe("pass"); expect(member.terminal).toBeUndefined();
  if (mode === "plan-only") saveNote("task-notes/fixture", markdown + "\nChanged plan while QA waited.");
  else fs.writeFileSync(path.join(member.artifact!.cwd, "feature"), "Changed bytes while QA waited");
  qaFinished = true;
  const guarded = batchChildDeps(readOrchestration("task")!, deps, notes);
  await advanceAuto("task", { ...guarded, beforeStep: (record) => record.auto!.attempt > 0 ? Promise.resolve(false) : guarded.beforeStep!(record) }, notes);
  expect(readBatch(batch.id).members[0].terminal).toBeUndefined();
  expect(readBatch(batch.id).members[0].review).toBeUndefined();
  expect(readOrchestration("task")!.auto!.verify?.reviewRunId).toBeUndefined();
});
it("pauses new dispatch, resumes the existing engine, and stops ready for PR with the work left in the shared checkout", async () => {
  await mutateBatch(batch.id, (current) => { current.members[0].mode = "implement"; current.grant!.digest = batchScopeDigest(current); current.state = "paused"; });
  await mutateOrchestration("task", null, (current) => { current!.planOnly = false; return current; });
  await ticks(); expect(dispatched).toHaveLength(0);
  await mutateBatch(batch.id, (current) => { current.state = "running"; });
  await ticks();
  expect(readBatch(batch.id).members[0].terminal).toBe("ready-for-pr");
  expect(fs.existsSync(path.join(repo, "feature"))).toBe(true);
  expect(readBatch(batch.id).members[0].operations).toEqual([]);
});
it("moves a review that fixed its findings to checks on the fixed artifact without an implementer fix run", async () => {
  await mutateBatch(batch.id, (current) => { current.members[0].mode = "implement"; current.grant!.digest = batchScopeDigest(current); });
  await mutateOrchestration("task", null, (current) => { current!.planOnly = false; return current; });
  await ticks();
  const member = readBatch(batch.id).members[0];
  expect(member.terminal).toBe("ready-for-pr");
  expect(dispatched.map((input) => input.activity?.action)).toEqual(["plan", "implement", "review"]);
  expect(dispatched[2].prompt).toContain("Fix what you find yourself");
  const fixedFingerprint = await worktreeFingerprint(member.artifact!.cwd);
  expect(member.review).toMatchObject({ verdict: "pass", fingerprint: fixedFingerprint, fixedFrom: expect.any(String) });
  expect(member.review!.fixedFrom).not.toBe(fixedFingerprint);
  expect(member.artifact!.fingerprint).toBe(fixedFingerprint);
  // Checks reran on the reviewer's bytes under the reviewer's run.
  expect(vi.mocked(ensureBatchChecks).mock.calls.at(-1)![3]).toBe(member.review!.runId);
  expect(member.verification!.fingerprint).toBe(fixedFingerprint);
});
it("blocks evidence from a worker whose actual model differs from the saved per-run role", async () => {
  const run = await fakeDispatch({ ...batch.settings.roles.implementer, cwd: repo, prompt: "fixture", depth: 0, activity: { source: "interactive", action: "plan", taskId: "task" } });
  updateAgentRunStatus(run, { actualRuntime: { provider: "codex", model: "different-model", effort: "high", verifiedAt: new Date().toISOString() } });
  await mutateOrchestration("task", null, (current) => { current!.auto!.runs.push({ runId: run.spec.id, phase: "plan", round: 0, attempt: 0, at: new Date().toISOString() }); return current; });
  await expect(ticks()).rejects.toThrow("actual runtime");
  expect(readBatch(batch.id).members[0].review).toBeUndefined();
});
it("retries an unverified historical worker with fresh runtime, artifact and review evidence", async () => {
  await mutateBatch(batch.id, (current) => { current.members[0].mode = "implement"; current.members[0].hasPlan = true; current.grant!.digest = batchScopeDigest(current); });
  const old = await fakeDispatch({ ...batch.settings.roles.implementer, cwd: repo, prompt: "fixture", depth: 0, activity: { source: "interactive", action: "implement", taskId: "task" } });
  updateAgentRunStatus(old, { actualRuntime: undefined });
  await mutateOrchestration("task", null, (current) => {
    current!.planOnly = false; current!.auto!.phase = "implement";
    current!.auto!.runs = [{ runId: old.spec.id, phase: "implement", round: 0, attempt: 0, at: new Date().toISOString() }]; return current;
  });
  const blocked = readOrchestration("task")!;
  await expect(batchChildDeps(blocked, baseDeps(), notes).beforeStep!(blocked)).rejects.toThrow("actual runtime");
  expect(readBatch(batch.id).members[0].artifact).toBeUndefined();
  expect(readBatch(batch.id).members[0].terminal).toBeUndefined();
  await mutateOrchestration("task", null, (current) => { current!.auto!.attempt++; current!.status = "starting"; return current; });
  await ticks();
  const member = readBatch(batch.id).members[0];
  expect(member.terminal).toBe("ready-for-pr");
  expect(dispatched.filter((input) => input.activity?.action === "implement")).toHaveLength(2);
  expect(member.actualRoles?.implementer?.runId).not.toBe(old.spec.id);
  expect(member.review?.fingerprint).toBe(member.artifact?.fingerprint);
  expect(readAgentRun(old.spec.id)?.status.actualRuntime).toBeUndefined();
});
it("recovers the owned worktree before retrying after a newer worker stopped in the shared checkout", async () => {
  const git = async (...args: string[]) => (await execExternal("git", args, { cwd: repo })).stdout.trim();
  const base = batch.members[0].repo!.sha;
  await mutateBatch(batch.id, (current) => { current.members[0].mode = "implement"; current.members[0].hasPlan = true; current.grant!.digest = batchScopeDigest(current); });
  const old = await fakeDispatch({ ...batch.settings.roles.implementer, cwd: repo, worktree: true, baseRef: base, prompt: "fixture", depth: 0, activity: { source: "interactive", action: "implement", taskId: "task" } });
  updateAgentRunStatus(old, { actualRuntime: undefined });
  fs.writeFileSync(path.join(old.spec.cwd, "owned-change"), "preserve this task's work");
  await git("switch", "-c", "unrelated-local-work");
  fs.writeFileSync(path.join(repo, "base"), "dirty unrelated edit");
  fs.writeFileSync(path.join(repo, "unrelated-untracked"), "another task");
  const sharedStatus = await git("status", "--porcelain");
  const wrong = createAgentRun({ ...old.spec, id: "run-wrong000001-deadbeef", cwd: repo, worktree: undefined, baseSha: undefined });
  updateAgentRunStatus(wrong, { state: "completed", conversationId: "wrong-checkout-conversation", actualRuntime: { ...batch.settings.roles.implementer, verifiedAt: new Date().toISOString() } });
  await mutateOrchestration("task", null, (current) => {
    current!.planOnly = false; current!.status = "starting";
    current!.auto!.phase = "implement"; current!.auto!.attempt = 2; current!.auto!.resumeRunId = wrong.spec.id;
    current!.auto!.runs = [old, wrong].map((run, attempt) => ({ runId: run.spec.id, phase: "implement", round: 0, attempt, at: new Date().toISOString() }));
    return current;
  });
  const record = readOrchestration("task")!;
  const deps = { ...baseDeps(), enterBranch: vi.fn(), runConversation: () => "wrong-checkout-conversation" };
  expect(await batchChildDeps(record, deps, notes).beforeStep!(record)).toBe(false);
  expect(readOrchestration("task")!.auto).toMatchObject({ work: { cwd: old.spec.cwd, worktree: old.spec.worktree, baseSha: base } });
  expect(readOrchestration("task")!.auto!.resumeRunId).toBeUndefined();
  expect(readBatch(batch.id).members[0].artifact).toBeUndefined();
  expect(readBatch(batch.id).members[0].actualRoles?.implementer).toBeUndefined();
  await ticks(deps);
  const member = readBatch(batch.id).members[0];
  expect(member.terminal).toBe("ready-for-pr");
  expect(dispatched.filter((input) => input.activity?.action === "implement")).toHaveLength(2);
  expect(dispatched[1]).toMatchObject({ cwd: old.spec.cwd, worktree: false, inherit: { worktree: old.spec.worktree, baseSha: base } });
  expect(dispatched[1].resumeSessionId).toBeUndefined();
  expect(member.actualRoles?.implementer?.runId).not.toBe(old.spec.id);
  expect(member.actualRoles?.implementer?.runId).not.toBe(wrong.spec.id);
  expect(member.review?.fingerprint).toBe(member.artifact?.fingerprint);
  expect(readAgentRun(old.spec.id)?.status.actualRuntime).toBeUndefined();
  expect(fs.readFileSync(path.join(old.spec.cwd, "owned-change"), "utf8")).toBe("preserve this task's work");
  expect(await git("branch", "--show-current")).toBe("unrelated-local-work");
  expect(await git("status", "--porcelain")).toBe(sharedStatus);
});
it.each(["batch", "task", "repo", "base", "branch"])("does not recover a recorded worktree outside its approved %s", async (boundary) => {
  const owned = await createRunWorktree(repo, "run-owned000001-deadbeef", undefined, batch.members[0].repo!.sha);
  const run = createAgentRun({ id: "run-old000001-deadbeef", runtime: "paseo", batchId: boundary === "batch" ? randomUUID() : batch.id,
    activity: { source: "interactive", action: "implement", taskId: boundary === "task" ? "other-task" : "task" },
    provider: "codex", providerLabel: "codex", bin: "fixture", args: [], format: "text", cwd: owned.cwd,
    baseSha: boundary === "base" ? "f".repeat(40) : owned.baseSha,
    worktree: { ...owned.worktree, ...(boundary === "repo" ? { repoRoot: path.join(root, "another-repo") } : {}), ...(boundary === "branch" ? { branch: "devhub/agent/another-task" } : {}) },
    prompt: "fixture", title: "Fixture worker", depth: 0, createdAt: Date.now() });
  updateAgentRunStatus(run, { state: "completed", conversationId: "old-unverified-conversation" });
  saveNote("task-notes/fixture", markdown);
  await mutateBatch(batch.id, (current) => { current.members[0].mode = "implement"; current.members[0].hasPlan = true; current.grant!.digest = batchScopeDigest(current); });
  await mutateOrchestration("task", null, (current) => {
    current!.planOnly = false; current!.auto!.phase = "implement"; current!.auto!.attempt = 1;
    current!.auto!.runs = [{ runId: run.spec.id, phase: "implement", round: 0, attempt: 0, at: new Date().toISOString() }]; return current;
  });
  const record = readOrchestration("task")!;
  const check = batchChildDeps(record, baseDeps(), notes).beforeStep!(record);
  if (boundary === "batch" || boundary === "task") expect(await check).toBe(true);
  else await expect(check).rejects.toThrow(boundary === "branch" ? "occupied by a different checkout" : "does not match the approved repository and base");
  expect(readOrchestration("task")!.auto!.work).toBeUndefined();
  expect(readBatch(batch.id).members[0].artifact).toBeUndefined();
  expect(readBatch(batch.id).members[0].actualRoles).toBeUndefined();
  expect(dispatched).toHaveLength(0);
});
it("does not rewrite runtime receipts on repeated ticks after several completed attempts", async () => {
  const first = await fakeDispatch({ ...batch.settings.roles.implementer, cwd: repo, prompt: "fixture", depth: 0, activity: { source: "interactive", action: "plan", taskId: "task" } });
  const second = await fakeDispatch({ ...batch.settings.roles.implementer, cwd: repo, prompt: "fixture", depth: 0, activity: { source: "interactive", action: "plan", taskId: "task" } });
  await mutateOrchestration("task", null, (record) => { record!.auto!.runs = [first, second].map((run, attempt) => ({ runId: run.spec.id, phase: "plan", round: 0, attempt, at: new Date().toISOString() })); return record; });
  const record = readOrchestration("task")!, deps = batchChildDeps(record, baseDeps(), notes);
  await deps.beforeStep!(record);
  const revision = readBatch(batch.id).revision;
  await deps.beforeStep!(record);
  expect(readBatch(batch.id).revision).toBe(revision);
  expect(readBatch(batch.id).members[0].actualRoles?.implementer?.runId).toBe(second.spec.id);
});
it("reserves QA through the same admission limit before preparing an owned worker", async () => {
  const record = readOrchestration("task")!;
  const ownedQa = { id: randomUUID(), requestId: randomUUID(), taskId: "task", scenarioId: "fixture", orchestrationId: record.auto!.cycleId ?? record.createdAt, createdAt: new Date().toISOString(), state: "running" as const, ownerPid: process.pid };
  writeQaRun(ownedQa);
  await mutateBatch(batch.id, (current) => { current.settings.concurrency = 1; current.grant!.digest = batchScopeDigest(current); });
  const prepare = vi.fn(() => ({ skipped: true as const, reason: "fixture" }));
  const deps = batchChildDeps(record, { ...baseDeps(), prepareTaskQa: prepare }, notes);
  await expect(deps.prepareTaskQa({ task, sourceRunId: "fixture" }, notes)).rejects.toThrow("already active");
  expect(prepare).not.toHaveBeenCalled();
  writeQaRun({ ...ownedQa, state: "finished" });
  await expect(deps.prepareTaskQa({ task, sourceRunId: "fixture" }, notes)).resolves.toMatchObject({ skipped: true });
  expect(prepare).toHaveBeenCalledTimes(1);
});
it("does not ask the decision worker again when nothing it judged has changed since a wait", async () => {
  const { taskBriefIdentity } = await import("../../domains/tasks/source-context");
  saveNote("task-notes/fixture", markdown);
  decisionBlocker = "The scope needs the owner's sign-off.";
  await mutateBatch(batch.id, (current) => { Object.assign(current.members[0], { mode: "implement", hasPlan: true, planApproved: true, planApprovalRevision: taskBriefIdentity("task").revision }); current.settings.agentJudgement = false; current.grant!.digest = batchScopeDigest(current); });
  await mutateOrchestration("task", null, (current) => { current!.planOnly = false; current!.auto!.phase = "implement"; return current; });
  const step = () => { const record = readOrchestration("task")!; return batchChildDeps(record, baseDeps(), notes).beforeStep!(record); };
  const retry = () => mutateBatch(batch.id, (current) => { current.members[0].decisions = current.members[0].decisions?.filter((item) => item.verdict === "proceed"); current.members[0].decisionAttempt = (current.members[0].decisionAttempt ?? 0) + 1; });
  const decisions = () => dispatched.filter((input) => input.activity?.action === "discuss").length;

  expect(await step()).toBe(false);
  await expect(step()).rejects.toThrow("owner's sign-off");
  await retry();
  await expect(step()).rejects.toThrow("Unchanged since the last decision");
  expect(decisions()).toBe(1);

  await mutateBatch(batch.id, (current) => { current.settings.context = "Signed off: proceed."; current.grant!.digest = batchScopeDigest(current); });
  decisionBlocker = undefined;
  expect(await step()).toBe(false);
  expect(decisions()).toBe(2);
});
it("puts a child reopened after closeout back to ready instead of throwing on every tick", async () => {
  await ticks();
  await mutateBatchLedger((ledger) => { ledger.batches[0].members[0].closeout = { generation: "fixture", receipts: [], completedAt: new Date().toISOString() }; delete ledger.claims["legacy:task"]; });
  // What a QA or review re-run leaves behind on a member whose batch already released it.
  await mutateOrchestration("task", null, (current) => { current!.auto!.phase = "verify"; current!.status = "starting"; return current; });
  await advanceAuto("task", batchChildDeps(readOrchestration("task")!, baseDeps(), notes), notes);
  expect(readOrchestration("task")).toMatchObject({ status: "ready-for-review", auto: { phase: "ready" } });
});
