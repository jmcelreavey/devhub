import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { POST } from "../../http/routes/tasks/workflow/route";
import * as background from "../../http/background";
import { addTask } from "../../domains/tasks/storage";
import { upsertTaskAgentRun } from "../../domains/tasks/task-agent-runs";
import { createAgentRun, newAgentRunId } from "../agent-runs/store";
import { writeRunStatus } from "../agent-runs/run-files";
import { execExternal } from "../exec-external";
import { batchWorkSlots } from "./capacity";
import { mutateBatchLedger, readBatch, readBatchLedger } from "./store";
import { activeHeavyJobCount } from "../storyboard/heavy-jobs";
import type { OrchestrationBatch } from "../../../../../packages/shared/ui-lib/storyboard/batches";
import { worktreeFingerprint } from "../workflows/fingerprint";
import { readWorkflow, updateWorkflow } from "../workflows/store";

let root: string, cwd: string, taskId: string, runId: string, fingerprint: string;
beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.homedir(), ".devhub-workflow-verify-"));
  cwd = path.join(root, "repo"); fs.mkdirSync(cwd);
  for (const [key, value] of Object.entries({ NOTES_DIR: path.join(root, "notes"), TASKS_DIR: path.join(root, "tasks"), DEVHUB_CONFIG_DIR: path.join(root, "config"), DEVHUB_AGENT_RUNS_DIR: path.join(root, "runs"), DEVHUB_AGENT_ALLOWED_ROOTS: root, DEVHUB_STORAGE_SQLITE: "0" })) vi.stubEnv(key, value);
  await execExternal("git", ["init", "-b", "main"], { cwd });
  await execExternal("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "--allow-empty", "-m", "chore: fixture"], { cwd });
  taskId = (await addTask("Verify ownership fixture", "2026-11-09")).id;
  runId = newAgentRunId();
  const run = createAgentRun({ id: runId, provider: "fixture", providerLabel: "Fixture", bin: "fixture", args: [], format: "text", cwd, title: "Fixture", prompt: "", depth: 0, createdAt: Date.now() });
  writeRunStatus(run.dir, { state: "completed", updatedAt: Date.now(), eventCount: 0 });
  await upsertTaskAgentRun({ taskId, runId, role: "implement", status: "done" });
  fingerprint = await worktreeFingerprint(cwd);
  // Exercise the real public writer and durable stores without executing accepted commands.
  vi.spyOn(background, "runBackground").mockImplementation(() => undefined);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true }); });

function verify() {
  return POST(new Request("http://127.0.0.1:1667/api/tasks/workflow", { method: "POST", headers: { "Content-Type": "application/json", Origin: "http://127.0.0.1:1667", Host: "127.0.0.1:1667" }, body: JSON.stringify({ taskId, revision: readWorkflow(taskId).revision, action: "verify" }) }));
}

it.each([
  { state: "live twelve-minute command", executionStarted: true, ownerPid: process.pid },
  { state: "restarted launch-unknown command", executionStarted: true, ownerPid: 2_000_000_000 },
  { state: "restarted queued command", executionStarted: false, ownerPid: 2_000_000_000 },
])("normal Verify preserves the batch owner of a $state", async ({ executionStarted, ownerPid }) => {
  const now = new Date().toISOString(), batchId = randomUUID(), role = { provider: "codex", model: "gpt-6.1-sol", effort: "high" };
  const batch: OrchestrationBatch = {
    version: 1, id: batchId, requestId: randomUUID(), profile: "legacy", revision: 0, state: "running", createdAt: now, updatedAt: now, origin: "http://127.0.0.1:1667",
    settings: { roles: { orchestrator: role, implementer: role, reviewer: role }, concurrency: 1, endpoint: "ready-for-pr", openCursor: false, agentJudgement: true, localBuilds: true, pauseAfterPlan: false, pauseBeforePublication: false },
    selections: [{ kind: "task", id: taskId }], duplicates: [], events: [], members: [{ taskId, date: "2026-11-09", title: "Fixture", mode: "implement", hasPlan: true, notePath: "task-notes/fixture", dependencies: [], operations: [], gaps: [], verification: { fingerprint, checkIds: ["owned"] } }],
  };
  await mutateBatchLedger((ledger) => { ledger.batches.push(batch); ledger.claims["legacy:" + taskId] = batchId; });
  await updateWorkflow(taskId, undefined, (state) => {
    state.checks.push({ id: "owned", runId, cwd, batchId, fingerprint, command: "npm run ci", startedAt: new Date(Date.now() - 12 * 60_000).toISOString(), timeoutMs: 900_000, ownerPid, executionStarted, exitCode: null, outcome: "running" });
    return "Owned batch command reserved";
  });
  const workflow = readWorkflow(taskId), ledger = readBatchLedger();
  expect(activeHeavyJobCount()).toBe(1);
  const response = await verify();
  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({ error: expect.stringMatching(/batch.*Work > Orchestrate/i) });
  expect(background.runBackground).not.toHaveBeenCalled();
  expect(readWorkflow(taskId)).toEqual(workflow);
  expect(readBatchLedger()).toEqual(ledger);
  expect(readBatch(batchId).members[0].verification?.checkIds).toEqual(["owned"]);
  expect(batchWorkSlots(readBatch(batchId))).toBe(1);
  expect(activeHeavyJobCount()).toBe(1);
});

it("keeps normal non-batch Verify available after completed batch evidence", async () => {
  await updateWorkflow(taskId, undefined, (state) => {
    state.checks.push({ id: "finished-batch", runId, cwd, batchId: randomUUID(), fingerprint, command: "npm run ci", startedAt: new Date().toISOString(), outcome: "passed", exitCode: 0 });
    return "Batch checks finished";
  });
  const response = await verify();
  expect(response.status).toBe(202);
  const workflow = readWorkflow(taskId);
  expect(workflow.checks).toHaveLength(2);
  expect(workflow.checks[0].outcome).toBe("passed");
  expect(workflow.checks[1]).toMatchObject({ command: "npm run verify", outcome: "running", runId, cwd });
  expect(workflow.checks[1].batchId).toBeUndefined();
  expect(background.runBackground).toHaveBeenCalledOnce();
});
