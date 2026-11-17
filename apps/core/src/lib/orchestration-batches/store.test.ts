import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { batchOperation, mutateBatchLedger, mutateBatch, readBatch, readBatchLedger } from "./store";
import { adoptTransientGithubWaits } from "./github-wait-resume";
import { BatchGithubWait, githubWaitIo, readGithubRateLimitReset } from "./github-wait";
import { activeTaskProfile } from "../../domains/tasks/profile-request";
import type { OrchestrationBatch } from "../../../../../packages/shared/ui-lib/storyboard/batches";

let notes: string;
export function fixtureBatch(): OrchestrationBatch {
  const now = new Date().toISOString();
  const role = { provider: "codex", model: "gpt-6.1-sol", effort: "high" };
  return { version: 1, id: randomUUID(), requestId: randomUUID(), profile: "legacy", revision: 0, state: "running", createdAt: now, updatedAt: now, origin: "http://127.0.0.1:1567", selections: [{ kind: "task", id: "task" }], duplicates: [], settings: { roles: { orchestrator: role, implementer: role, reviewer: { ...role, effort: "max" } }, concurrency: 2, endpoint: "ready-pr", openCursor: false, agentJudgement: true, pauseAfterPlan: false, pauseBeforePublication: false, localBuilds: true }, members: [{ taskId: "task", date: "2026-11-09", title: "Fixture", notePath: "task-notes/fixture", hasPlan: true, mode: "implement", operations: [], dependencies: [], gaps: [] }], events: [] };
}
beforeEach(() => { notes = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-batch-")); });
afterEach(() => {
  githubWaitIo.readRateLimitReset = readGithubRateLimitReset;
  fs.rmSync(notes, { recursive: true, force: true });
});
it("claims an operation across concurrent entry paths and restores its single receipt", async () => {
  const batch = fixtureBatch();
  await mutateBatchLedger((ledger) => { ledger.batches.push(batch); }, notes);
  const execute = vi.fn(async () => { await new Promise((resolve) => setTimeout(resolve, 40)); return "destination-id"; });
  const results = await Promise.all(Array.from({ length: 8 }, () => batchOperation(batch.id, "task", "publish", async () => null, execute, notes)));
  expect(execute).toHaveBeenCalledTimes(1);
  expect(results).toEqual(Array(8).fill("destination-id"));
  expect(readBatch(batch.id, notes).members[0].operations).toMatchObject([{ state: "succeeded", value: "destination-id" }]);
});
it("reconciles a crash after an external write without duplicating it, and never guesses at an unknown outcome", async () => {
  const batch = fixtureBatch();
  await mutateBatchLedger((ledger) => { ledger.batches.push(batch); }, notes);
  let remote: string | null = null;
  const execute = vi.fn(async () => { remote = "pr-1"; throw new Error("connection lost after create"); });
  await expect(batchOperation(batch.id, "task", "pr", async () => remote, execute, notes)).rejects.toThrow("connection lost");
  expect(await batchOperation(batch.id, "task", "pr", async () => remote, execute, notes)).toBe("pr-1");
  expect(execute).toHaveBeenCalledTimes(1);
  await expect(batchOperation(batch.id, "task", "uncertain", async () => null, async () => { throw new Error("lost"); }, notes)).rejects.toThrow();
  const duplicate = vi.fn(async () => "duplicate");
  await expect(batchOperation(batch.id, "task", "uncertain", async () => null, duplicate, notes)).rejects.toThrow("outcome unknown");
  expect(duplicate).not.toHaveBeenCalled();
});
it("refuses corrupt persisted membership instead of overwriting it", async () => {
  await mutateBatchLedger(() => undefined, notes);
  const file = path.join(notes, ".config/orchestration-batches/ledger.json");
  const corrupt = '{"version":1,"batches":[{"id":"bad"}],"claims":{}}';
  fs.writeFileSync(file, corrupt);
  expect(() => readBatchLedger(notes)).toThrow();
  await expect(mutateBatchLedger(() => undefined, notes)).rejects.toThrow();
  expect(fs.readFileSync(file, "utf8")).toBe(corrupt);
});
it("rejects malformed optional publication evidence without discarding persisted members", async () => {
  const batch = fixtureBatch();
  await mutateBatchLedger((ledger) => { ledger.batches.push(batch); }, notes);
  const file = path.join(notes, ".config/orchestration-batches/ledger.json");
  const corrupted = JSON.parse(fs.readFileSync(file, "utf8"));
  corrupted.batches[0].members[0].artifact = { cwd: 42, fingerprint: "reviewed" };
  const raw = JSON.stringify(corrupted); fs.writeFileSync(file, raw);
  await expect(mutateBatchLedger(() => undefined, notes)).rejects.toThrow();
  expect(fs.readFileSync(file, "utf8")).toBe(raw);
});
it("retries only a confirmed-absent operation after failure and preserves successful receipts", async () => {
  const batch = fixtureBatch();
  await mutateBatchLedger((ledger) => { ledger.batches.push(batch); }, notes);
  await batchOperation(batch.id, "task", "prior", async () => null, async () => "existing", notes);
  await expect(batchOperation(batch.id, "task", "commit", async () => null, async () => { throw new Error("hook failed before commit"); }, notes)).rejects.toThrow("hook");
  const retry = vi.fn(async () => "new-commit");
  expect(await batchOperation(batch.id, "task", "commit", async () => null, retry, notes, true)).toBe("new-commit");
  expect(readBatch(batch.id, notes).members[0].operations).toMatchObject([{ key: "prior", value: "existing" }, { key: "commit", value: "new-commit" }]);
  expect(retry).toHaveBeenCalledTimes(1);
});

it("parks a rate-limit failure as waiting instead of needs-you, with retryAt", async () => {
  const batch = fixtureBatch();
  await mutateBatchLedger((ledger) => { ledger.batches.push(batch); }, notes);
  const reset = Date.now() + 10 * 60_000;
  githubWaitIo.readRateLimitReset = vi.fn(async () => reset);
  const execute = vi.fn(async () => { throw new Error("GraphQL: API rate limit already exceeded for user ID 6317960."); });
  const reconcile = vi.fn(async () => null);
  await expect(batchOperation(batch.id, "task", "draft-pr:repo", reconcile, execute, notes, true)).rejects.toBeInstanceOf(BatchGithubWait);
  const operation = readBatch(batch.id, notes).members[0].operations[0];
  expect(operation).toMatchObject({ state: "waiting", retryAt: new Date(reset).toISOString() });
  expect(operation.detail).toContain("rate limit");
  const again = vi.fn(async () => "https://github.com/fixture/app/pull/1");
  await expect(batchOperation(batch.id, "task", "draft-pr:repo", again, execute, notes, true)).rejects.toBeInstanceOf(BatchGithubWait);
  expect(again).not.toHaveBeenCalled();
});

it("resumes a due GitHub wait by reconciling first so a found PR is not created again", async () => {
  const batch = fixtureBatch();
  await mutateBatchLedger((ledger) => { ledger.batches.push(batch); }, notes);
  await mutateBatch(batch.id, (current) => {
    current.members[0].operations.push({
      key: "draft-pr:repo", state: "waiting", at: new Date().toISOString(),
      detail: "GraphQL: API rate limit already exceeded for user ID 6317960.",
      retryAt: new Date(Date.now() - 1000).toISOString(), waitStartedAt: new Date().toISOString(), waitAttempt: 1,
    });
  }, notes);
  const execute = vi.fn(async () => "https://github.com/fixture/app/pull/2");
  const reconcile = vi.fn(async () => "https://github.com/fixture/app/pull/1");
  expect(await batchOperation(batch.id, "task", "draft-pr:repo", reconcile, execute, notes, true)).toBe("https://github.com/fixture/app/pull/1");
  expect(execute).not.toHaveBeenCalled();
  expect(readBatch(batch.id, notes).members[0].operations).toMatchObject([{ state: "succeeded", value: "https://github.com/fixture/app/pull/1" }]);
});

it("still escalates a non-transient failure as outcome-unknown", async () => {
  const batch = fixtureBatch();
  await mutateBatchLedger((ledger) => { ledger.batches.push(batch); }, notes);
  const execute = vi.fn(async () => { throw new Error("Multiple matching PRs need manual reconciliation."); });
  await expect(batchOperation(batch.id, "task", "draft-pr:repo", async () => null, execute, notes, true)).rejects.toThrow("Multiple matching PRs");
  expect(readBatch(batch.id, notes).members[0].operations[0].state).toBe("failed");
});

it("adopts a stored outcome-unknown rate-limit row so the scheduler can resume it", async () => {
  const batch = fixtureBatch();
  batch.profile = activeTaskProfile();
  await mutateBatchLedger((ledger) => { ledger.batches.push(batch); }, notes);
  await mutateBatch(batch.id, (current) => {
    current.members[0].blocker = "Command failed: gh pr list --repo fixture/app --head feat\nGraphQL: API rate limit already exceeded for user ID 6317960.\n";
    current.members[0].operations.push({
      key: "draft-pr:fixture/app:feat", state: "outcome-unknown", at: "2026-11-10T15:33:32.337Z",
      detail: "Command failed: gh pr list --repo fixture/app --head feat\nGraphQL: API rate limit already exceeded for user ID 6317960.\n",
    });
  }, notes);
  await adoptTransientGithubWaits(notes, Date.parse("2026-11-10T16:36:00.000Z"));
  const member = readBatch(batch.id, notes).members[0];
  expect(member.blocker).toBeUndefined();
  expect(member.operations.at(-1)).toMatchObject({ state: "waiting", retryAt: "2026-11-10T16:36:00.000Z" });
});
it("leaves the ledger file untouched when a mutation changes nothing", async () => {
  // The coordinator mutates every tick; rewriting identical bytes kept every dashboard refetching.
  await mutateBatchLedger((ledger) => { ledger.batches.push(fixtureBatch()); }, notes);
  const ledgerFile = path.join(notes, ".config", "orchestration-batches", "ledger.json");
  const past = new Date(Date.now() - 60_000);
  fs.utimesSync(ledgerFile, past, past);
  await mutateBatchLedger(() => undefined, notes);
  // mtimeMs is a float built from nanoseconds, so it can land a hair under the whole millisecond.
  expect(Math.round(fs.statSync(ledgerFile).mtimeMs)).toBe(past.getTime());
});
