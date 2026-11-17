import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import type { OrchestrationBatch } from "../../../../../packages/shared/ui-lib/storyboard/batches";
import { execExternal } from "../exec-external";
import { readWorkflow, updateWorkflow } from "../workflows/store";
import { refreshWorkflowEvidence } from "../workflows/service";
import { worktreeFingerprint } from "../workflows/fingerprint";
import { mutateBatch, mutateBatchLedger, readBatch } from "./store";
import { ensureBatchChecks, cancelBatchChecks, recoverBatchChecks } from "./evidence";
import { commandProcessIdentity } from "./command-process";
import { controlBatch, reconcileBatches } from "./service";
import { batchWorkSlots } from "./capacity";
import { activeHeavyJobCount } from "../storyboard/heavy-jobs";
import { dispatchAgentRun } from "../agent-runs/dispatch";
import { prepareQaRun, cancelQaRun } from "../qa/service";
import { saveScenario, writeRun, readRun } from "../qa/store";
import { ScenarioSchema } from "../qa/schema";
import { repositoryRuntime } from "./runtime";

vi.mock("../paseo/providers", () => ({ listPaseoProviders: async () => [{ id: "codex", ready: true, models: ["fixture"] }] }));
vi.mock("../paseo/client", async (original) => ({ ...await original<typeof import("../paseo/client")>(), paseoUrl: () => "http://fixture.invalid" }));
vi.mock("../paseo/launch", () => ({ resolvePaseoLaunch: () => ({ provider: "codex", model: "fixture", config: { provider: "codex", thinkingOptionId: "high" }, env: {} }) }));

let root: string, batch: OrchestrationBatch;
afterEach(async () => {
  if (batch) cancelBatchChecks(batch.id);
  vi.unstubAllEnvs();
  if (root) fs.rmSync(root, { recursive: true, force: true });
});
async function fixture(scripts: Record<string, string>) {
  root = fs.mkdtempSync(path.join(os.homedir(), ".devhub-check-ownership-"));
  const cwd = path.join(root, "repo"); fs.mkdirSync(cwd);
  for (const [key, value] of Object.entries({ NOTES_DIR: path.join(root, "notes"), TASKS_DIR: path.join(root, "tasks"), DEVHUB_AGENT_RUNS_DIR: path.join(root, "runs"), DEVHUB_CONFIG_DIR: path.join(root, "config"), DEVHUB_STORAGE_SQLITE: "0", DEVHUB_CHECK_FIXTURE: path.join(root, "commands") })) vi.stubEnv(key, value);
  const git = async (...args: string[]) => (await execExternal("git", args, { cwd })).stdout.trim();
  await git("init", "-b", "main"); await git("config", "user.name", "Fixture"); await git("config", "user.email", "fixture@example.invalid");
  fs.writeFileSync(path.join(cwd, "package.json"), JSON.stringify({ scripts }));
  fs.writeFileSync(path.join(cwd, ".nvmrc"), process.versions.node);
  await git("add", "."); await git("commit", "-m", "chore: fixture");
  const base = await git("rev-parse", "HEAD"), now = new Date().toISOString(), role = { provider: "codex", model: "gpt-6.1-sol", effort: "high" };
  batch = { version: 1, id: randomUUID(), requestId: randomUUID(), profile: "legacy", revision: 0, state: "running", createdAt: now, updatedAt: now, origin: "http://127.0.0.1:1667", selections: [{ kind: "task", id: "task" }], duplicates: [], events: [], settings: { roles: { orchestrator: role, implementer: role, reviewer: role }, concurrency: 1, endpoint: "ready-for-pr", openCursor: false, agentJudgement: true, localBuilds: true, pauseAfterPlan: false, pauseBeforePublication: false }, members: [{ taskId: "task", date: "2026-11-09", title: "Fixture", mode: "implement", notePath: "task-notes/fixture", hasPlan: true, dependencies: [], operations: [], gaps: [], repo: { cwd, sha: base, remote: "https://github.com/fixture/app.git", branch: "main", name: "fixture", destination: "fixture/app", fetchedAt: now } }] };
  await mutateBatchLedger((ledger) => { ledger.batches.push(batch); ledger.claims["legacy:task"] = batch.id; });
  return cwd;
}
const command = (name: string) => `node -e "require('fs').appendFileSync(process.env.DEVHUB_CHECK_FIXTURE, '${name}\\n')"`;

it("claims one owned check worker, records actual runtime/start/log/exit, and reuses unchanged passing receipts", async () => {
  const cwd = await fixture({ ci: command("ci"), typecheck: command("typecheck") });
  const attempts = await Promise.allSettled(Array.from({ length: 3 }, () => ensureBatchChecks(batch.id, batch.members[0], cwd, "run-fixture")));
  expect(attempts.some((item) => item.status === "fulfilled")).toBe(true);
  expect(batchWorkSlots(readBatch(batch.id))).toBeLessThanOrEqual(1);
  await vi.waitFor(() => expect(readWorkflow("task").checks.map((check) => check.outcome)).toEqual(["passed", "passed"]), { timeout: 20000 });
  const checks = readWorkflow("task").checks;
  expect(checks.every((check) => check.executionStarted && check.exitCode === 0 && check.runtime?.includes(process.versions.node) && check.logPath && fs.existsSync(check.logPath))).toBe(true);
  expect(Date.parse(checks[1].startedAt)).toBeGreaterThanOrEqual(Date.parse(checks[0].finishedAt!));
  expect(fs.readFileSync(path.join(root, "commands"), "utf8")).toBe("ci\ntypecheck\n");
  expect(await ensureBatchChecks(batch.id, readBatch(batch.id).members[0], cwd, "run-fixture")).toBe(true);
  expect(readWorkflow("task").checks).toHaveLength(2);
  expect(batchWorkSlots(readBatch(batch.id))).toBe(0);
});
it.each(["pnpm", "corepack"])("runs installed %s with the pinned Node and records manager-specific reusable receipts", async (manager) => {
  const cwd = await fixture({ ci: command("ci") });
  const bin = path.join(root, "bin"); fs.mkdirSync(bin);
  const launcher = path.join(bin, manager + ".cjs");
  fs.writeFileSync(launcher, `#!/usr/bin/env node
const fs = require('node:fs');
${manager === "corepack" ? "if (process.argv[2] !== 'pnpm@11.21.0') process.exit(4);" : ""}
const args = process.argv.slice(${manager === "corepack" ? 3 : 2});
if (args[0] === '--version') { console.log('11.21.0'); process.exit(0); }
if (JSON.stringify(args) !== JSON.stringify(['run', 'ci'])) process.exit(2);
if (process.env.COREPACK_ENABLE_NETWORK !== '0' || process.env.npm_config_manage_package_manager_versions !== 'false') process.exit(3);
fs.appendFileSync(process.env.DEVHUB_CHECK_FIXTURE, process.version + ' pnpm ci\\n');
`, { mode: 0o755 });
  fs.symlinkSync(launcher, path.join(bin, manager));
  vi.stubEnv("PATH", [bin, path.dirname(process.execPath), "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(path.delimiter));
  fs.writeFileSync(path.join(cwd, "package.json"), JSON.stringify({ packageManager: "pnpm@11.21.0", scripts: { ci: command("ci") } }));
  await ensureBatchChecks(batch.id, batch.members[0], cwd, "pnpm-run");
  await vi.waitFor(() => {
    const check = readWorkflow("task").checks[0];
    expect(check?.outcome, check?.detail ?? (check?.logPath && fs.readFileSync(check.logPath, "utf8"))).toBe("passed");
  }, { timeout: 5000 });
  expect(readWorkflow("task").checks[0]).toMatchObject({ command: "pnpm run ci", runtime: `Node ${process.version} / pnpm 11.21.0`, exitCode: 0 });
  expect(fs.readFileSync(path.join(root, "commands"), "utf8")).toBe(`${process.version} pnpm ci\n`);
  expect(await ensureBatchChecks(batch.id, readBatch(batch.id).members[0], cwd, "pnpm-run")).toBe(true);
  expect(readWorkflow("task").checks).toHaveLength(1);
  fs.writeFileSync(launcher, "console.log('11.20.0')\n");
  await expect(repositoryRuntime(cwd)).rejects.toThrow("does not match declared pnpm@11.21.0");
});
it("reruns settled failed checks after a repair run even when tracked bytes are unchanged", async () => {
  const cwd = await fixture({ ci: command("ci") });
  const fingerprint = await worktreeFingerprint(cwd);
  await updateWorkflow("task", undefined, (workflow) => { workflow.checks.push({ id: "failed", batchId: batch.id, runId: "original", cwd, fingerprint, command: "npm run ci", startedAt: batch.createdAt, exitCode: 1, outcome: "failed", logPath: path.join(root, "old.log") }); return "Prior check failed"; });
  await mutateBatch(batch.id, (current) => { current.members[0].verification = { fingerprint, checkIds: ["failed"] }; });
  await expect(ensureBatchChecks(batch.id, readBatch(batch.id).members[0], cwd, "original")).rejects.toMatchObject({ findings: [expect.stringContaining("old.log")] });
  expect(await ensureBatchChecks(batch.id, readBatch(batch.id).members[0], cwd, "repair")).toBe(false);
  await vi.waitFor(() => expect(readWorkflow("task").checks.map((check) => check.outcome)).toEqual(["failed", "passed"]), { timeout: 20000 });
  expect(await ensureBatchChecks(batch.id, readBatch(batch.id).members[0], cwd, "repair")).toBe(true);
  expect(fs.readFileSync(path.join(root, "commands"), "utf8")).toBe("ci\n");
});
it("shares two command-group reservations with interactive heavy admission and recovers dead foreign QA owners", async () => {
  const cwd = await fixture({ ci: "node -e \"setInterval(()=>{}, 1000)\"" });
  const second = structuredClone(batch); second.id = randomUUID(); second.requestId = randomUUID(); second.members[0].taskId = "other";
  await mutateBatchLedger((ledger) => { ledger.batches.push(second); ledger.claims["legacy:other"] = second.id; });
  await ensureBatchChecks(batch.id, batch.members[0], cwd, "run-fixture");
  await ensureBatchChecks(second.id, second.members[0], cwd, "run-other");
  expect(activeHeavyJobCount()).toBe(2);
  await expect(dispatchAgentRun({ provider: "codex", model: "fixture", prompt: "Owned fixture", cwd, depth: 0, worktree: false, activity: { source: "interactive", action: "implement", taskId: "interactive" } })).rejects.toThrow("shared heavy-job pool");
  cancelBatchChecks(batch.id); cancelBatchChecks(second.id);
  await vi.waitFor(() => expect(activeHeavyJobCount()).toBe(0), { timeout: 10000 });
  const stale = { id: randomUUID(), requestId: randomUUID(), scenarioId: "fixture", taskId: "unrelated-task", ownerPid: 2_000_000_000, state: "running" as const, createdAt: new Date().toISOString() };
  writeRun(stale);
  saveScenario(ScenarioSchema.parse({ id: "fixture", title: "Fixture", surface: "dom", url: "http://fixture.invalid", goals: [{ id: "text", description: "Text", assertion: "text", expected: "Fixture" }] }));
  expect(activeHeavyJobCount()).toBe(1);
  const prepared = await prepareQaRun({ scenarioId: "fixture", requestId: randomUUID() });
  expect(readRun(stale.id)).toMatchObject({ state: "finished", receipt: { status: "blocked", stopReason: "DevHub restarted before QA finished." } });
  expect(activeHeavyJobCount()).toBe(1);
  try {
    await expect(ensureBatchChecks(batch.id, readBatch(batch.id).members[0], cwd, "run-fixture")).rejects.toThrow("Verification failed");
  } finally { cancelQaRun(prepared.run.id); await prepared.execute!(); }
  expect(activeHeavyJobCount()).toBe(0);
});
it("cancels only the owned command group and closes queued commands without claiming they started", async () => {
  const cwd = await fixture({ ci: "node -e \"setInterval(()=>{}, 1000)\"", typecheck: command("must-not-start") });
  await ensureBatchChecks(batch.id, batch.members[0], cwd, "run-fixture");
  await vi.waitFor(() => expect(readWorkflow("task").checks[0]?.executionStarted).toBe(true));
  expect(readWorkflow("task").checks[1].executionStarted).toBe(false);
  await vi.waitFor(() => expect(readWorkflow("task").checks[0].commandProcess).toMatchObject({ pid: expect.any(Number), group: expect.any(Number), start: expect.any(String), cwd: fs.realpathSync(cwd) }));
  const running = readWorkflow("task").checks[0];
  expect(running.commandProcess!.pid).toBe(running.commandPid);
  expect(running.commandProcess!.group).toBe(running.commandPid);
  cancelBatchChecks("unrelated-batch");
  expect(batchWorkSlots(readBatch(batch.id))).toBe(1);
  cancelBatchChecks(batch.id);
  await vi.waitFor(() => expect(readWorkflow("task").checks.map((check) => check.outcome)).toEqual(["interrupted", "interrupted"]), { timeout: 10000 });
  expect(readWorkflow("task").checks[1].executionStarted).toBe(false);
  expect(fs.existsSync(path.join(root, "commands"))).toBe(false);
  expect(batchWorkSlots(readBatch(batch.id))).toBe(0);
});

it("recovers a surviving ordinary check through durable identity, refuses Retry and safely cancels after simulated host death", async () => {
  const cwd = await fixture({ ci: command("must-not-duplicate") });
  const controller = new AbortController();
  let pid = 0;
  const running = execExternal(process.execPath, ["-e", "setInterval(()=>{},1000)"], { cwd, signal: controller.signal, timeoutMs: 15000, managedService: true, onSpawn: (value) => { pid = value; } });
  const outcome = running.catch((error: unknown) => error);
  try {
    await vi.waitFor(() => expect(pid).toBeGreaterThan(0));
    const identity = await commandProcessIdentity(pid);
    expect(identity).toMatchObject({ pid, group: pid, cwd: fs.realpathSync(cwd) });
    const fingerprint = await worktreeFingerprint(cwd);
    await updateWorkflow("task", undefined, (workflow) => { workflow.checks.push({ id: "orphan", batchId: batch.id, runId: "old-host", cwd, fingerprint, command: "npm run ci", startedAt: new Date(Date.now() - 3600_000).toISOString(), ownerPid: 2_000_000_000, commandPid: pid, commandProcess: { ...identity!, start: "foreign-start" }, executionStarted: true, outcome: "running", exitCode: null }); return "Restored durable ordinary command receipt"; });
    await mutateBatch(batch.id, (saved) => { saved.members[0].verification = { fingerprint, checkIds: ["orphan"] }; });
    expect(batchWorkSlots(readBatch(batch.id))).toBe(1);
    expect(activeHeavyJobCount()).toBe(1);
    await expect(recoverBatchChecks(batch.id, readBatch(batch.id).members[0], true)).rejects.toThrow("identity changed");
    expect(() => process.kill(pid, 0)).not.toThrow();
    expect(readWorkflow("task").checks[0].outcome).toBe("running");
    await updateWorkflow("task", undefined, (workflow) => { workflow.checks[0].commandProcess = identity!; return "Restored exact kernel identity"; });
    await refreshWorkflowEvidence("task");
    expect(readWorkflow("task").checks[0].outcome).toBe("running");
    await expect(ensureBatchChecks(batch.id, readBatch(batch.id).members[0], cwd, "new-host")).rejects.toThrow("orphaned owned command");
    await expect(controlBatch({ profile: "legacy", batchId: batch.id, revision: readBatch(batch.id).revision, action: "retry", taskId: "task", interruptOwned: false })).rejects.toThrow("orphaned owned command");
    expect(readWorkflow("task").checks).toHaveLength(1);
    expect(fs.existsSync(path.join(root, "commands"))).toBe(false);
    await controlBatch({ profile: "legacy", batchId: batch.id, revision: readBatch(batch.id).revision, action: "cancel", interruptOwned: true });
    await outcome;
    await recoverBatchChecks(batch.id, readBatch(batch.id).members[0]);
    expect(readWorkflow("task").checks[0].outcome).toBe("interrupted");
    expect(() => process.kill(pid, 0)).toThrow();
    await reconcileBatches();
    expect(batchWorkSlots(readBatch(batch.id))).toBe(0);
    expect(activeHeavyJobCount()).toBe(0);
    expect(readBatch(batch.id).members[0].verification?.checkIds).toEqual(["orphan"]);
  } finally { controller.abort(); await outcome; }
});

it("retains a running sequence across artifact edits, then checks the changed artifact after owned cancellation", async () => {
  const blocking = "node -e \"const fs=require('fs');fs.appendFileSync(process.env.DEVHUB_CHECK_FIXTURE, 'ci\\n');const timer=setInterval(()=>{if(fs.existsSync(process.env.DEVHUB_CHECK_FIXTURE+'.release'))clearInterval(timer)},20)\"";
  const cwd = await fixture({ ci: blocking, typecheck: command("typecheck") });
  await mutateBatch(batch.id, (current) => { current.settings.concurrency = 2; });
  await ensureBatchChecks(batch.id, batch.members[0], cwd, "run-fixture");
  await vi.waitFor(() => expect(fs.existsSync(path.join(root, "commands"))).toBe(true), { timeout: 10000 });
  const original = readBatch(batch.id).members[0].verification!;
  fs.writeFileSync(path.join(cwd, "changed"), "new artifact");
  const attempts = await Promise.all(Array.from({ length: 3 }, () => ensureBatchChecks(batch.id, batch.members[0], cwd, "run-fixture")));
  expect(attempts).toEqual([false, false, false]);
  expect(readBatch(batch.id).members[0].verification).toEqual(original);
  expect(readWorkflow("task").checks).toHaveLength(2);
  expect(batchWorkSlots(readBatch(batch.id))).toBe(1);
  cancelBatchChecks(batch.id);
  await vi.waitFor(() => expect(readWorkflow("task").checks.map((check) => check.outcome)).toEqual(["interrupted", "interrupted"]), { timeout: 10000 });
  expect(fs.readFileSync(path.join(root, "commands"), "utf8")).toBe("ci\n");
  expect(batchWorkSlots(readBatch(batch.id))).toBe(0);
  fs.writeFileSync(path.join(root, "commands.release"), "release next sequence");
  await ensureBatchChecks(batch.id, readBatch(batch.id).members[0], cwd, "run-fixture");
  await vi.waitFor(() => expect(readWorkflow("task").checks.map((check) => check.outcome)).toEqual(["interrupted", "interrupted", "passed", "passed"]), { timeout: 20000 });
  expect(fs.readFileSync(path.join(root, "commands"), "utf8")).toBe("ci\nci\ntypecheck\n");
  expect(readBatch(batch.id).members[0].verification!.fingerprint).not.toBe(original.fingerprint);
});
