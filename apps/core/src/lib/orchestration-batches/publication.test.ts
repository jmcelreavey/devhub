import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { randomUUID } from "node:crypto";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import type { OrchestrationBatch } from "../../../../../packages/shared/ui-lib/storyboard/batches";
import { execExternal } from "../exec-external";
import { createAgentRun, readAgentRun } from "../agent-runs/store";
import { writeRunStatus } from "../agent-runs/run-files";
import { upsertTaskAgentRun, listTaskAgentRuns, getTaskAgentHandoff } from "../../domains/tasks/task-agent-runs";
import { worktreeFingerprint, artifactContentFingerprint } from "../workflows/fingerprint";
import { updateWorkflow, readWorkflow } from "../workflows/store";
import { mutateBatchLedger, mutateBatch, readBatch } from "./store";
import { batchScopeDigest, reconcileBatches } from "./service";
import { commitReadyBatchMember, publishBatchMember, publishBatchDraft, transitionBatchJira, assertBatchGrant } from "./publication";
import { execGh } from "../gh-exec";
import { getTicket, getTransitions, applyTransition } from "../jira/client";
import { newOrchestration, mutateOrchestration } from "../storyboard/orchestration-store";
import { newAutoState } from "../storyboard/auto-mode";
import { actOnWorkflow, implementationForTask, recoverWorkflowRuns, refreshWorkflowEvidence } from "../workflows/service";
import { requestBatchTerminal } from "./closeout";
import { taskStorage } from "../../domains/storage/tasks";
import * as taskNotes from "../../domains/tasks/task-note-sections";
import { readBatchLedger } from "./store";
import { readOrchestration } from "../storyboard/orchestration-store";
import { readSourceContext, taskBriefIdentity, acknowledgeSourceContext } from "../../domains/tasks/source-context";

vi.mock("../gh-exec", () => ({ execGh: vi.fn() }));
vi.mock("../jira/client", () => ({ getTicket: vi.fn(), getTransitions: vi.fn(), applyTransition: vi.fn() }));
vi.mock("../storyboard/auto-ticker", () => ({ runAutoTick: vi.fn() }));
vi.mock("../storage-server", async () => { const { NotesStorage } = await import("../../domains/storage/notes"); return { getStorage: () => new NotesStorage(process.env.NOTES_DIR!) }; });
let root: string, cwd: string, notes: string, batch: OrchestrationBatch;
const runId = "run-fixture1-deadbeef";
const git = async (...args: string[]) => (await execExternal("git", args, { cwd })).stdout.trim();
beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.homedir(), ".devhub-batch-test-"));
  cwd = path.join(root, "work"); notes = path.join(root, "notes");
  fs.mkdirSync(cwd); fs.mkdirSync(notes);
  vi.stubEnv("NOTES_DIR", notes); vi.stubEnv("TASKS_DIR", path.join(root, "tasks"));
  vi.stubEnv("DEVHUB_CONFIG_DIR", path.join(root, "config")); vi.stubEnv("DEVHUB_AGENT_RUNS_DIR", path.join(root, "runs")); vi.stubEnv("DEVHUB_STORAGE_SQLITE", "0");
  await taskStorage(process.env.TASKS_DIR!).create({ id: "task", text: "Fixture", notePath: "task-notes/fixture", startDate: "2026-11-09" });
  await git("init", "-b", "main"); await git("config", "user.name", "Fixture"); await git("config", "user.email", "fixture@example.invalid");
  fs.writeFileSync(path.join(cwd, "base"), "base");
  await git("add", "."); await git("commit", "-m", "chore: fixture");
  const base = await git("rev-parse", "HEAD");
  const remote = path.join(root, "remote.git");
  await execExternal("git", ["init", "--bare", remote], { cwd });
  await git("remote", "add", "origin", remote); await git("checkout", "-b", "feat/fixture");
  fs.writeFileSync(path.join(cwd, "new-file"), "reviewed bytes");
  const fingerprint = await worktreeFingerprint(cwd), content = await artifactContentFingerprint(cwd, base);
  const now = new Date().toISOString(), role = { provider: "codex", model: "gpt-6.1-sol", effort: "high" };
  batch = { version: 1, id: randomUUID(), requestId: randomUUID(), profile: "legacy", revision: 0, state: "running", createdAt: now, updatedAt: now, origin: "http://127.0.0.1:1567", selections: [{ kind: "task", id: "task" }], duplicates: [], events: [],
    settings: { roles: { orchestrator: role, implementer: role, reviewer: { ...role, effort: "max" } }, concurrency: 2, endpoint: "ready-pr", openCursor: false, agentJudgement: true, pauseAfterPlan: false, pauseBeforePublication: false, localBuilds: true },
    members: [{ taskId: "task", date: "2026-11-09", title: "Fixture", mode: "implement", repo: { name: "fixture", cwd, remote, branch: "main", sha: base, fetchedAt: now, destination: "fixture/app" }, notePath: "task-notes/fixture", hasPlan: true, dependencies: [], operations: [], gaps: [], jira: { key: "FAKE-1", status: "To Do", kickoff: { id: "1", to: "In Progress" }, publication: { id: "2", to: "Code Review" } }, artifact: { cwd, base, head: base, fingerprint, content }, review: { runId: "independent", fingerprint, verdict: "pass", findings: "", notePath: "orchestration/review" }, verification: { fingerprint, checkIds: ["check"] }, publicationDraft: { title: "feat: fixture", body: "Adds fixture.\n\nJira: FAKE-1\n\nValidation: npm test. No outstanding review findings.", commitMessage: "feat: fixture", fingerprint } }],
  };
  batch.grant = { at: now, expiresAt: new Date(Date.now() + 3600_000).toISOString(), digest: batchScopeDigest(batch) };
  await mutateBatchLedger((ledger) => { ledger.batches.push(batch); ledger.claims["legacy:task"] = batch.id; });
  createAgentRun({ id: runId, provider: "codex", providerLabel: "Fixture", bin: "fixture", args: [], format: "text", cwd, title: "Fixture", prompt: "", depth: 0, createdAt: Date.now(), activity: { source: "interactive", action: "implement", taskId: "task" } });
  await upsertTaskAgentRun({ taskId: "task", runId, role: "implement", status: "done" });
  await mutateOrchestration("task", null, () => ({ ...newOrchestration({ taskId: "task", taskDate: "2026-11-09" }), batchId: batch.id, auto: { ...newAutoState(batch.origin, false, false), runs: [{ runId, phase: "implement", round: 0, attempt: 0, at: now }] } }));
  await updateWorkflow("task", undefined, (workflow) => {
    workflow.checks.push({ id: "check", runId, cwd, fingerprint, contentFingerprint: content, base, command: "npm test", startedAt: now, exitCode: 0, outcome: "passed" });
    workflow.reviews.push({ runId: "independent", fingerprint, verdict: "pass", findings: "", recordedAt: now }); return "Verified fixture";
  });
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); vi.resetAllMocks(); fs.rmSync(root, { recursive: true, force: true }); });
it("keeps the immutable grant after kickoff and never moves an advanced Jira ticket backwards", async () => {
  let status = "To Do";
  vi.mocked(getTicket).mockImplementation(async () => ({ status: { name: status } }) as Awaited<ReturnType<typeof getTicket>>);
  vi.mocked(getTransitions).mockResolvedValue([{ id: "1", name: "Start", to: "In Progress" }]);
  vi.mocked(applyTransition).mockImplementation(async () => { status = "In Progress"; });
  await transitionBatchJira(batch.id, batch.members[0], "kickoff");
  expect(assertBatchGrant(batch.id).members[0].jira?.status).toBe("In Progress");
  status = "Code Review";
  await transitionBatchJira(batch.id, readBatch(batch.id).members[0], "kickoff");
  status = "Done";
  await transitionBatchJira(batch.id, readBatch(batch.id).members[0], "kickoff");
  expect(applyTransition).toHaveBeenCalledTimes(1);
});
it.each(["plan-ready", "ready-for-pr", "published"] as const)("recovers %s note/child closeout before releasing claims and retains canonical published context", async (terminal) => {
  await mutateBatch(batch.id, (current) => { current.state = "paused"; if (terminal === "published") current.members[0].pr = { url: "https://github.com/fixture/app/pull/1", head: current.members[0].artifact!.head, base: "main", state: "OPEN", checks: "pending" }; current.members[0].jira!.status = terminal === "published" ? "Code Review" : "In Progress"; });
  await requestBatchTerminal(batch.id, "task", terminal);
  const original = taskNotes.updateTaskNoteSections;
  let failed = false;
  vi.spyOn(taskNotes, "updateTaskNoteSections").mockImplementation((target, fields) => { if (fields.op === "set_status" && !failed) { failed = true; throw new Error("Fixture note write interrupted"); } return original(target, fields); });
  await reconcileBatches();
  expect(readOrchestration("task")?.status).toBe("ready-for-review");
  expect(readBatch(batch.id).members[0].closeout?.completedAt).toBeUndefined();
  expect(readBatchLedger().claims["legacy:task"]).toBe(batch.id);
  await reconcileBatches();
  const recovered = readBatch(batch.id).members[0];
  expect(recovered.closeout?.completedAt).toBeDefined();
  expect(readBatchLedger().claims["legacy:task"]).toBeUndefined();
  expect((await taskNotes.updateTaskNoteSections({ taskId: "task" }, { op: "read" })).view.meta?.status).toBe(terminal === "plan-ready" ? "planning" : "ready-for-review");
  const handoff = getTaskAgentHandoff("task").handoff;
  expect(handoff).toContain("Jira: FAKE-1 — " + (terminal === "published" ? "Code Review" : "In Progress"));
  const events = readWorkflow("task").events;
  await reconcileBatches();
  expect(getTaskAgentHandoff("task").handoff).toBe(handoff);
  expect(readWorkflow("task").events).toEqual(events);
  if (terminal === "published") {
    expect((await taskStorage(process.env.TASKS_DIR!).find("task"))!.links?.filter((link) => link.kind === "pr")).toHaveLength(1);
    expect(listTaskAgentRuns("task").find((run) => run.runId === runId)?.prUrl).toBe(recovered.pr!.url);
    expect(handoff).toContain(recovered.pr!.head);
    expect(handoff).toContain("Remote checks: pending");
  }
});
it.each(["explicit-resume", "new-implementation"])("recovers after local commit and a lost PR response without another commit, push or PR (%s)", async (reopen) => {
  const implementer = readAgentRun(runId)!;
  writeRunStatus(implementer.dir, { ...implementer.status, state: "completed" });
  const qaRunId = "run-qaold001-deadbeef";
  const qa = createAgentRun({ ...implementer.spec, id: qaRunId, createdAt: Date.now(), title: "Backend QA", activity: { source: "interactive", action: "qa", taskId: "task" } });
  writeRunStatus(qa.dir, { ...qa.status, state: "completed" });
  await mutateOrchestration("task", null, (child) => {
    child!.runIds.push(qaRunId);
    child!.auto!.runs.push({ runId: qaRunId, phase: "verify", round: 0, attempt: 0, at: new Date().toISOString() });
    return child;
  });
  await upsertTaskAgentRun({ taskId: "task", runId: qaRunId, role: "implement", status: "done" });
  await recoverWorkflowRuns("task", new Set(["task"]));
  expect(listTaskAgentRuns("task").find((run) => run.runId === qaRunId)?.role).toBe("verify");
  expect(implementationForTask("task").run.spec.id).toBe(runId);
  let pr: Record<string, unknown> | undefined, creates = 0;
  vi.mocked(getTicket).mockResolvedValue({ status: { name: "Code Review" } } as Awaited<ReturnType<typeof getTicket>>);
  const restRows = () => JSON.stringify(pr ? [{ html_url: pr.url, draft: pr.isDraft, state: String(pr.state).toLowerCase(), head: { ref: pr.headRefName, sha: pr.headRefOid }, base: { ref: pr.baseRefName } }] : []);
  vi.mocked(execGh).mockImplementation(async (args) => {
    if (args[0] === "api" && String(args[1]).includes("/pulls")) return { stdout: restRows(), stderr: "" };
    if (args[1] === "list") return { stdout: JSON.stringify(pr ? [pr] : []), stderr: "" };
    if (args[1] === "create") {
      creates++;
      pr = { url: "https://github.com/fixture/app/pull/1", headRefName: "feat/fixture", headRefOid: await git("rev-parse", "HEAD"), baseRefName: "main", isDraft: false, state: "OPEN" };
      throw new Error("response lost after create");
    }
    throw new Error("Unexpected GitHub operation");
  });
  await expect(publishBatchMember(batch.id, readBatch(batch.id).members[0])).rejects.toThrow("response lost");
  const committed = await git("rev-parse", "HEAD");
  expect(readBatch(batch.id).members[0].artifact?.fingerprint).toBe(await worktreeFingerprint(cwd));
  expect(readWorkflow("task").checks[0].outcome).toBe("passed");
  await publishBatchMember(batch.id, readBatch(batch.id).members[0]);
  expect(await git("rev-parse", "HEAD")).toBe(committed);
  expect(creates).toBe(1);
  expect(readBatch(batch.id).members[0].terminal).toBe("published");
  expect(readWorkflow("task").proposals.every((proposal) => proposal.state === "succeeded")).toBe(true);
  expect(readWorkflow("task").proposals.every((proposal) => proposal.runId === runId)).toBe(true);
  await reconcileBatches();
  expect(readBatch(batch.id).members[0].closeout?.completedAt).toBeDefined();
  await git("switch", "main");
  expect(await worktreeFingerprint(cwd)).not.toBe(readBatch(batch.id).members[0].artifact!.fingerprint);
  // A saved sidecar from the old qa→implement mapping is repaired by the normal workflow read.
  await upsertTaskAgentRun({ taskId: "task", runId: qaRunId, role: "implement", status: "done" });
  await recoverWorkflowRuns("task", new Set(["task"]));
  const published = readWorkflow("task");
  expect(await refreshWorkflowEvidence("task")).toEqual(published);
  expect(published.checks[0].stale).not.toBe(true);
  expect(published.reviews[0].stale).not.toBe(true);
  await updateWorkflow("task", undefined, (workflow) => {
    workflow.stage = "verify"; workflow.status = "blocked";
    workflow.checks[0].stale = true; workflow.reviews[0].stale = true;
    return "Evidence changed or verification was interrupted";
  });
  await actOnWorkflow({ taskId: "task", action: "seen", revision: readWorkflow("task").revision });
  const recovered = await refreshWorkflowEvidence("task");
  expect(recovered).toMatchObject({ stage: "draft-pr", status: "waiting-user" });
  expect(recovered.checks[0].stale).toBe(true);
  expect(recovered.reviews[0].stale).toBe(true);
  expect(await refreshWorkflowEvidence("task")).toEqual(recovered);
  if (reopen === "explicit-resume") await actOnWorkflow({ taskId: "task", action: "status", status: "active", revision: recovered.revision });
  else {
    const nextRunId = "run-newwork1-deadbeef";
    createAgentRun({ id: nextRunId, provider: "codex", providerLabel: "Fixture", bin: "fixture", args: [], format: "text", cwd, title: "New work", prompt: "", depth: 0, createdAt: Date.now(), activity: { source: "interactive", action: "implement", taskId: "task" } });
    await upsertTaskAgentRun({ taskId: "task", runId: nextRunId, role: "implement", status: "done" });
  }
  const reopened = await refreshWorkflowEvidence("task");
  expect(reopened.checks[0].stale).toBe(true);
  expect(reopened.reviews[0].stale).toBe(true);
  expect(reopened.status).toBe("blocked");
  expect(await refreshWorkflowEvidence("task")).toEqual(reopened);
});
it("commits ready-for-PR work to its own branch without pushing or opening a PR", async () => {
  await mutateBatch(batch.id, (current) => { current.settings.endpoint = "ready-for-pr"; delete current.members[0].publicationDraft; current.grant!.digest = batchScopeDigest(current); });
  const before = await git("rev-parse", "HEAD");
  await commitReadyBatchMember(batch.id, readBatch(batch.id).members[0]);
  expect(await git("rev-parse", "HEAD")).not.toBe(before);
  expect(await git("status", "--porcelain")).toBe("");
  expect(await git("log", "-1", "--format=%s")).toBe("chore: FAKE-1 Fixture");
  expect(readBatch(batch.id).members[0].artifact?.fingerprint).toBe(await worktreeFingerprint(cwd));
  expect(readWorkflow("task").checks[0].outcome).toBe("passed");
  expect(execGh).not.toHaveBeenCalled();
  expect(readBatch(batch.id).members[0].pr).toBeUndefined();
});
it("refuses publication when a byte changes after review", async () => {
  fs.appendFileSync(path.join(cwd, "new-file"), "changed");
  await expect(publishBatchMember(batch.id, readBatch(batch.id).members[0])).rejects.toThrow("Artifact changed");
  expect(execGh).not.toHaveBeenCalled();
});
it("recovers a lost early-draft response without inventing evidence or creating a second PR", async () => {
  await mutateBatch(batch.id, (current) => { delete current.members[0].review; delete current.members[0].verification; delete current.members[0].publicationDraft; });
  await updateWorkflow("task", undefined, (workflow) => { workflow.checks = []; workflow.reviews = []; return "Unverified fixture"; });
  let pr: { url: string; head: string } | undefined, creates = 0;
  vi.mocked(execGh).mockImplementation(async (args) => {
    if (args[0] === "api" && String(args[1]).includes("/pulls?")) return { stdout: JSON.stringify(pr ? [{ html_url: pr.url, draft: true, state: "open", head: { ref: "feat/fixture", sha: pr.head }, base: { ref: "main" } }] : []), stderr: "" };
    if (args[1] === "create") {
      creates++;
      expect(args).toContain("--draft");
      pr = { url: "https://github.com/fixture/app/pull/2", head: await git("rev-parse", "HEAD") };
      throw new Error("response lost after draft creation");
    }
    throw new Error("Unexpected GitHub operation");
  });
  await expect(publishBatchDraft(batch.id, readBatch(batch.id).members[0])).rejects.toThrow("response lost");
  const head = await git("rev-parse", "HEAD");
  await publishBatchDraft(batch.id, readBatch(batch.id).members[0]);
  expect(creates).toBe(1);
  expect(await git("rev-parse", "HEAD")).toBe(head);
  expect(readBatch(batch.id).members[0].pr).toMatchObject({ url: pr!.url, head, isDraft: true, checks: "pending", pipelineFirst: true });
  expect(readBatch(batch.id).members[0].terminal).toBeUndefined();
  expect(readWorkflow("task").checks).toHaveLength(0);
  expect(readWorkflow("task").reviews).toHaveLength(0);
  pr!.head = "a".repeat(40);
  await expect(publishBatchDraft(batch.id, readBatch(batch.id).members[0])).rejects.toThrow("different head");
  expect(creates).toBe(1);
});
it("keeps an unexpected remote commit outside pipeline recovery", async () => {
  const foreign = await git("commit-tree", "HEAD^{tree}", "-p", "HEAD", "-m", "chore: unrelated remote work");
  await git("push", "origin", foreign + ":refs/heads/feat/fixture");
  await expect(publishBatchDraft(batch.id, readBatch(batch.id).members[0])).rejects.toThrow("Remote branch differs from the owned PR head");
  expect(await git("ls-remote", "--heads", "origin", "refs/heads/feat/fixture")).toContain(foreign);
  expect(execGh).not.toHaveBeenCalled();
  expect(readBatch(batch.id).members[0].pr).toBeUndefined();
  expect(readBatch(batch.id).members[0].terminal).toBeUndefined();
});
it.each(["pause", "manual", "plan-only", "source"] as const)("keeps the %s boundary before an early draft", async (boundary) => {
  await mutateBatch(batch.id, (current) => {
    if (boundary === "pause") current.settings.pauseBeforePublication = true;
    if (boundary === "manual") current.settings.agentJudgement = false;
    if (boundary === "plan-only") current.members[0].mode = "plan-only";
    if (boundary === "source") { current.members[0].sourceRevision = "changed"; current.members[0].briefRevision = "changed"; }
    current.grant!.digest = batchScopeDigest(current);
  });
  const head = await git("rev-parse", "HEAD");
  await expect(publishBatchDraft(batch.id, readBatch(batch.id).members[0])).rejects.toThrow(boundary === "source" ? "exact acknowledged Jira source" : "outside this launch scope");
  expect(await git("rev-parse", "HEAD")).toBe(head);
  expect(execGh).not.toHaveBeenCalled();
});
it.each([false, true])("acknowledges only its exact published PR output while preserving other brief changes (external=%s)", async (external) => {
  await taskStorage(process.env.TASKS_DIR!).patch("task", { jiraKey: "FAKE-1" });
  await taskNotes.updateTaskNoteSections({ taskId: "task" }, { op: "set_status", status: "in-progress" });
  const sourceFile = path.join(process.env.TASKS_DIR!, ".source-context", "task.json");
  fs.mkdirSync(path.dirname(sourceFile), { recursive: true });
  fs.writeFileSync(sourceFile, JSON.stringify({ version: 1, revision: "approved-source", refreshedAt: batch.createdAt, source: { key: "FAKE-1", summary: "Fixture", description: "Approved scoped input", updated: null, parent: null, links: [], comments: [], commentTotal: 0, truncated: false } }));
  const brief = taskBriefIdentity("task").revision;
  await acknowledgeSourceContext("task", "approved-source", brief);
  await mutateBatch(batch.id, (current) => {
    current.state = "paused";
    Object.assign(current.members[0], { sourceRevision: "approved-source", briefRevision: brief, pr: { url: "https://github.com/fixture/app/pull/1", head: current.members[0].artifact!.head, base: "main", state: "OPEN", checks: "passing" } });
    current.grant!.digest = batchScopeDigest(current);
  });
  if (external) await taskStorage(process.env.TASKS_DIR!).patch("task", { links: [{ kind: "pr", id: "other/app#999", href: "https://github.com/other/app/pull/999", label: "Other work" }] });
  await requestBatchTerminal(batch.id, "task", "published");
  await reconcileBatches();
  const recovered = readBatch(batch.id);
  expect(!!recovered.members[0].closeout?.completedAt).toBe(!external);
  expect(readSourceContext("task").stale).toBe(external);
  if (external) expect(recovered.members[0].blocker).toContain("beyond its exact published PR link");
  else {
    expect(recovered.members[0].briefRevision).toBe(taskBriefIdentity("task").revision);
    expect(recovered.grant?.digest).toBe(batchScopeDigest(recovered));
  }
});
it("reconciles a crash between recording byte-identical commit evidence and saving the member artifact", async () => {
  const member = batch.members[0], content = member.artifact!.content;
  await git("add", "."); await git("commit", "-m", "feat: fixture");
  const committed = await git("rev-parse", "HEAD"), fingerprint = await worktreeFingerprint(cwd);
  await mutateBatch(batch.id, (current) => { current.members[0].operations.push({ key: "local-commit:" + content, state: "intent", at: new Date().toISOString() }); });
  await refreshWorkflowEvidence("task");
  expect(readWorkflow("task").checks[0].stale).toBe(true);
  vi.mocked(getTicket).mockResolvedValue({ status: { name: "Code Review" } } as Awaited<ReturnType<typeof getTicket>>);
  const pr = { url: "https://github.com/fixture/app/pull/1", headRefName: "feat/fixture", headRefOid: committed, baseRefName: "main", isDraft: false, state: "OPEN" };
  vi.mocked(execGh).mockImplementation(async (args) => {
    if (args[0] === "api" && String(args[1]).includes("/pulls")) {
      return { stdout: JSON.stringify([{ html_url: pr.url, draft: pr.isDraft, state: "open", head: { ref: pr.headRefName, sha: pr.headRefOid }, base: { ref: pr.baseRefName } }]), stderr: "" };
    }
    if (args[1] === "list") return { stdout: JSON.stringify([pr]), stderr: "" };
    throw new Error("Unexpected GitHub operation");
  });
  await publishBatchMember(batch.id, readBatch(batch.id).members[0]);
  expect(await git("rev-parse", "HEAD")).toBe(committed);
  expect(readBatch(batch.id).members[0].artifact?.fingerprint).toBe(fingerprint);
  expect(readBatch(batch.id).members[0].terminal).toBe("published");
  expect(vi.mocked(execGh).mock.calls.every(([args]) => args[0] === "api")).toBe(true);
});
