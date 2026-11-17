import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { z } from "zod";
import { batchSettingsSchema, batchSelectionSchema, batchRoleSchema, nativePolicySchema } from "../../../../../packages/shared/actions/orchestration-batches";
import { writeAtomicNow } from "../atomic-write";
import { withPluginMutationLock } from "../plugins/lock";
import { getNotesDir } from "../notes/dir";
import type { OrchestrationBatch } from "../../../../../packages/shared/ui-lib/storyboard/batches";
import { BatchGithubWait, githubWaitSummary, isGithubWaitCapExceeded, isTransientGithubError, resolveGithubRetryAt } from "./github-wait";

interface Ledger { version: 1; batches: OrchestrationBatch[]; claims: Record<string, string> }
const ledgerSchema = z.object({
  version: z.literal(1), claims: z.record(z.string(), z.string().uuid()),
  batches: z.array(z.object({
    version: z.literal(1), id: z.string().uuid(), requestId: z.string().uuid(), profile: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/),
    revision: z.number().int().nonnegative(), state: z.enum(["prepared", "running", "paused", "cancelled", "settled"]),
    createdAt: z.string().datetime(), updatedAt: z.string().datetime(), origin: z.string().url(),
    settings: batchSettingsSchema, selections: z.array(batchSelectionSchema).max(50), duplicates: z.array(z.string()),
    members: z.array(z.object({
      taskId: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), title: z.string(),
      mode: z.enum(["plan-only", "implement"]), notePath: z.string(), hasPlan: z.boolean(), dependencies: z.array(z.string()), gaps: z.array(z.string()),
      repo: z.object({ name: z.string(), cwd: z.string().min(1), remote: z.string().min(1), branch: z.string().min(1), sha: z.string().min(1), fetchedAt: z.string().datetime(), destination: z.string().min(1), native: nativePolicySchema.optional() }).optional(),
      jira: z.object({ key: z.string().regex(/^[A-Z][A-Z0-9_]*-\d+$/), status: z.string(), kickoff: z.object({ id: z.string(), to: z.string() }).optional(), publication: z.object({ id: z.string(), to: z.string() }).optional(), transitions: z.array(z.object({ id: z.string(), name: z.string(), to: z.string(), statusCategory: z.string().optional() })).optional() }).optional(),
      sourceRevision: z.string().optional(), briefRevision: z.string().optional(), childId: z.string().optional(), workflowId: z.string().optional(), blocker: z.string().optional(),
      planApproved: z.boolean().optional(), publicationApproved: z.string().optional(),
      planInput: z.object({ sourceRevision: z.string(), briefRevision: z.string(), outsidePlan: z.string() }).optional(), planApprovalRevision: z.string().optional(),
      artifact: z.object({ fingerprint: z.string(), content: z.string(), cwd: z.string(), base: z.string(), head: z.string() }).optional(),
      actualRoles: z.object({ orchestrator: batchRoleSchema.extend({ runId: z.string(), conversationId: z.string(), at: z.string().datetime() }).optional(), implementer: batchRoleSchema.extend({ runId: z.string(), conversationId: z.string(), at: z.string().datetime() }).optional(), reviewer: batchRoleSchema.extend({ runId: z.string(), conversationId: z.string(), at: z.string().datetime() }).optional() }).optional(),
      review: z.object({ runId: z.string(), fingerprint: z.string(), verdict: z.enum(["pass", "changes-requested"]), findings: z.string(), notePath: z.string(), fixed: z.string().optional(), fixedFrom: z.string().optional() }).optional(),
      pr: z.object({ url: z.string().url(), head: z.string(), base: z.string(), state: z.string(), checks: z.string(), checkedAt: z.string().datetime().optional(), isDraft: z.boolean().optional(), pipelineFirst: z.boolean().optional(), ciUnreportedSince: z.string().datetime().optional() }).optional(),
      cleanup: z.string().optional(), terminal: z.enum(["plan-ready", "ready-for-pr", "published"]).optional(),
      closeout: z.object({ generation: z.string(), receipts: z.array(z.string()), completedAt: z.string().datetime().optional() }).optional(),
      decisions: z.array(z.object({ key: z.string(), runId: z.string(), notePath: z.string(), verdict: z.enum(["proceed", "wait"]).optional(), reason: z.string().optional() })).optional(),
      lastWait: z.object({ key: z.string(), context: z.string(), reason: z.string() }).optional(),
      verification: z.object({ fingerprint: z.string(), checkIds: z.array(z.string()) }).optional(),
      publicationDraft: z.object({ title: z.string(), body: z.string(), commitMessage: z.string(), fingerprint: z.string() }).optional(), decisionAttempt: z.number().int().nonnegative().optional(),
      operations: z.array(z.object({ key: z.string(), state: z.enum(["intent", "succeeded", "failed", "outcome-unknown", "waiting"]), at: z.string().datetime(), detail: z.string().optional(), value: z.string().optional(), retryAt: z.string().datetime().optional(), waitStartedAt: z.string().datetime().optional(), waitAttempt: z.number().int().nonnegative().optional() })),
    }).passthrough()).max(50),
    events: z.array(z.object({ at: z.string().datetime(), text: z.string() })),
    grant: z.object({ at: z.string().datetime(), expiresAt: z.string().datetime(), digest: z.string() }).optional(),
  }).passthrough()),
});
const directory = (notesDir: string) => path.join(notesDir, ".config", "orchestration-batches");
const file = (notesDir: string) => path.join(directory(notesDir), "ledger.json");
// This is execution liveness, not persisted progress: a restarted intent remains unknown.
const activeOperations = new Set<string>();
const operationIdentity = (notesDir: string, batchId: string, taskId: string, key: string) => JSON.stringify([path.resolve(notesDir), batchId, taskId, key]);
export const batchOperationActive = (batchId: string, taskId: string, key: string) => activeOperations.has(operationIdentity(getNotesDir(), batchId, taskId, key));
export const claimKey = (profile: string, taskId: string) => `${profile}:${taskId}`;

export function readBatchLedger(notesDir = getNotesDir()): Ledger {
  try {
    const ledger = ledgerSchema.parse(JSON.parse(fs.readFileSync(file(notesDir), "utf8"))) as Ledger;
    return ledger;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { version: 1, batches: [], claims: {} };
    throw error;
  }
}
export function batchClaim(profile: string, taskId: string, notesDir = getNotesDir()): string | undefined {
  return readBatchLedger(notesDir).claims[claimKey(profile, taskId)];
}
export async function mutateBatchLedger<T>(change: (ledger: Ledger) => T | Promise<T>, notesDir = getNotesDir()): Promise<T> {
  return withPluginMutationLock(directory(notesDir), async () => {
    const ledger = readBatchLedger(notesDir);
    const before = JSON.stringify(ledger);
    const result = await change(ledger);
    ledgerSchema.parse(ledger);
    const after = JSON.stringify(ledger);
    // The coordinator mutates on every tick; rewriting identical bytes still fires every file watcher.
    if (after !== before) writeAtomicNow(file(notesDir), after);
    return result;
  });
}
export async function mutateBatch(id: string, change: (batch: OrchestrationBatch) => void, notesDir = getNotesDir()): Promise<OrchestrationBatch> {
  return mutateBatchLedger((ledger) => {
    const batch = ledger.batches.find((item) => item.id === id);
    if (!batch) throw new Error("Batch not found.");
    change(batch);
    batch.revision++;
    batch.updatedAt = new Date().toISOString();
    batch.events = batch.events.slice(-100);
    return structuredClone(batch);
  }, notesDir);
}
export function readBatch(id: string, notesDir = getNotesDir()): OrchestrationBatch {
  const batch = readBatchLedger(notesDir).batches.find((item) => item.id === id);
  if (!batch) throw new Error("Batch not found.");
  return batch;
}
export async function batchOperation<T extends string>(batchId: string, taskId: string, key: string, reconcile: () => Promise<T | null>, execute: () => Promise<T>, notesDir = getNotesDir(), absenceIsDefinitive = false): Promise<T> {
  const lockId = createHash("sha256").update(JSON.stringify([batchId, taskId, key])).digest("hex");
  return withPluginMutationLock(path.join(directory(notesDir), "operations", lockId), async () => {
    const identity = operationIdentity(notesDir, batchId, taskId, key);
    activeOperations.add(identity);
    try { return await runBatchOperation(batchId, taskId, key, reconcile, execute, notesDir, absenceIsDefinitive); }
    finally { activeOperations.delete(identity); }
  });
}
async function runBatchOperation<T extends string>(batchId: string, taskId: string, key: string, reconcile: () => Promise<T | null>, execute: () => Promise<T>, notesDir: string, absenceIsDefinitive: boolean): Promise<T> {
  const saved = readBatch(batchId, notesDir).members.find((item) => item.taskId === taskId)?.operations.find((op) => op.key === key);
  if (saved?.state === "succeeded") return saved.value as T;
  if (saved) {
    if (saved.state === "waiting" && saved.retryAt && Date.parse(saved.retryAt) > Date.now()) throw new BatchGithubWait(githubWaitSummary(saved), saved.retryAt);
    try {
      const result = await reconcile();
      if (result !== null) { await operationReceipt(batchId, taskId, key, result, notesDir); return result; }
      if (!absenceIsDefinitive && (saved.state === "outcome-unknown" || saved.state === "intent" || saved.state === "waiting")) throw new Error(`${key}: outcome unknown. Inspect the destination before retrying.`);
    } catch (error) {
      if (error instanceof Error && error.message.includes("outcome unknown. Inspect the destination")) throw error;
      if (await parkTransientGithubWait(batchId, taskId, key, error, saved, notesDir)) {
        throw parkedGithubWait(batchId, taskId, key, error, notesDir);
      }
      throw error;
    }
  }
  await mutateBatch(batchId, (batch) => {
    const member = batch.members.find((item) => item.taskId === taskId)!;
    const previous = member.operations.find((op) => op.key === key);
    member.operations = member.operations.filter((op) => op.key !== key);
    member.operations.push({ key, state: "intent", at: new Date().toISOString(), waitStartedAt: previous?.waitStartedAt, waitAttempt: previous?.waitAttempt });
  }, notesDir);
  try {
    const result = await execute();
    await operationReceipt(batchId, taskId, key, result, notesDir);
    return result;
  } catch (error) {
    const parked = readBatch(batchId, notesDir).members.find((item) => item.taskId === taskId)?.operations.find((op) => op.key === key);
    if (await parkTransientGithubWait(batchId, taskId, key, error, parked, notesDir)) {
      throw parkedGithubWait(batchId, taskId, key, error, notesDir);
    }
    let state: "failed" | "outcome-unknown" = "outcome-unknown";
    if (absenceIsDefinitive) {
      try { if (await reconcile() === null) state = "failed"; } catch { /* An unavailable destination cannot prove failure. */ }
    }
    await mutateBatch(batchId, (batch) => {
      const op = batch.members.find((item) => item.taskId === taskId)!.operations.find((item) => item.key === key)!;
      op.state = state;
      op.detail = error instanceof Error ? error.message : String(error);
    }, notesDir);
    throw error;
  }
}
async function parkTransientGithubWait(batchId: string, taskId: string, key: string, error: unknown, saved: { retryAt?: string; waitStartedAt?: string; waitAttempt?: number; detail?: string } | undefined, notesDir: string): Promise<boolean> {
  if (!isTransientGithubError(error)) return false;
  const now = Date.now();
  if (isGithubWaitCapExceeded(saved, error, now)) {
    await mutateBatch(batchId, (batch) => {
      const member = batch.members.find((item) => item.taskId === taskId)!;
      let op = member.operations.find((item) => item.key === key);
      if (!op) { op = { key, state: "outcome-unknown", at: new Date(now).toISOString() }; member.operations.push(op); }
      op.state = "outcome-unknown";
      op.at = new Date(now).toISOString();
      op.detail = error instanceof Error ? error.message : String(error);
      delete op.retryAt;
    }, notesDir);
    return false;
  }
  const retryAt = await resolveGithubRetryAt(error, saved, now);
  const waitStartedAt = saved?.waitStartedAt ?? new Date(now).toISOString();
  const waitAttempt = (saved?.waitAttempt ?? 0) + 1;
  const detail = error instanceof Error ? error.message : String(error);
  await mutateBatch(batchId, (batch) => {
    const member = batch.members.find((item) => item.taskId === taskId)!;
    let op = member.operations.find((item) => item.key === key);
    if (!op) { op = { key, state: "waiting", at: new Date(now).toISOString() }; member.operations.push(op); }
    Object.assign(op, { state: "waiting", at: new Date(now).toISOString(), detail, retryAt, waitStartedAt, waitAttempt });
  }, notesDir);
  return true;
}
function parkedGithubWait(batchId: string, taskId: string, key: string, error: unknown, notesDir: string): BatchGithubWait {
  const parked = readBatch(batchId, notesDir).members.find((item) => item.taskId === taskId)?.operations.find((op) => op.key === key);
  return new BatchGithubWait(githubWaitSummary(parked ?? { detail: error instanceof Error ? error.message : String(error) }), parked?.retryAt ?? new Date().toISOString());
}
async function operationReceipt(batchId: string, taskId: string, key: string, value: string, notesDir: string) {
  await mutateBatch(batchId, (batch) => {
    const op = batch.members.find((item) => item.taskId === taskId)!.operations.find((item) => item.key === key)!;
    Object.assign(op, { state: "succeeded", value });
  }, notesDir);
}
