import fs from "node:fs";
import { getNotesDir } from "../content/dirs";
import { runGitRepoAsync } from "../git/repo-local";
import { cleanupWorktrees, removeEmptyWorktreeRoots } from "../repos/worktree-maintenance";
import { readBatchLedger } from "../orchestration-batches/store";
import type { OrchestrationRecord } from "../../../../../packages/shared/ui-lib/storyboard/types";
import { listOrchestrations, mutateOrchestration, readOrchestration, withOrchestrationMutationLock, withOrchestrationWorkLock } from "./orchestration-store";

/** Is the task done with its checkout? Review/fix checkouts stay until verification finishes; a batch member's until its batch closed it out. */
function releasable(record: OrchestrationRecord, notesDir: string): boolean {
  const auto = record.auto;
  if (record.batchId) {
    const batch = readBatchLedger(notesDir).batches.find((item) => item.id === record.batchId);
    const member = batch?.members.find((item) => item.taskId === record.taskId);
    return !batch || batch.state === "cancelled" || batch.state === "settled" || Boolean(member?.terminal && member.closeout?.completedAt);
  }
  if (record.status === "ready-for-review") {
    return auto?.phase === "ready" && Boolean(auto.verify?.reviewDone) && Boolean(auto.verify?.qaDone || auto.verify?.qaSkipped);
  }
  // Failed, stopped, closed (done/abandoned) or reset: nothing will run in it again until a Resume, which restores it from its branch.
  return record.status === "stopped" || (record.status === "paused" && Boolean(record.lastError)) ||
    (record.status === "needs-you" && auto?.waiting?.kind === "failure");
}

/** Remove a finished task's DevHub-created worktree once its work is pushed or merged; otherwise keep it and say why on the task. Never forced; branches and evidence survive. */
export async function cleanupFinishedAutoWork(
  taskId: string,
  notesDir = getNotesDir(),
  emit: (line: string) => void = (line) => console.info("[storyboard-cleanup]", line),
  dryRun = false,
): Promise<void> {
  await withOrchestrationWorkLock(taskId, notesDir, () =>
    withOrchestrationMutationLock(taskId, notesDir, async () => {
      const record = readOrchestration(taskId, notesDir);
      const tree = record?.auto?.work?.worktree;
      if (!record || !tree || !fs.existsSync(tree.path) || !releasable(record, notesDir)) return;
      const branch = await runGitRepoAsync(tree.path, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
      if (branch.status !== 0 || !branch.stdout.trim()) throw new Error("Could not verify the checkout branch; kept");
      // Older agents renamed their branch. Save the actual branch before removing its checkout,
      // so Resume/Run verification can restore the same commits.
      const actualBranch = branch.stdout.trim();
      if (!dryRun && actualBranch !== tree.branch) {
        await mutateOrchestration(taskId, null, (current) => {
          if (!current?.auto?.work?.worktree) return null;
          current.auto.work.worktree.branch = actualBranch;
          return current;
        }, notesDir);
      }
      const result = await cleanupWorktrees(emit, { dryRun, release: { ...tree, branch: actualBranch, taskId } });
      const kept = [...result.errors, ...result.kept].join("; ");
      if (!dryRun && kept && fs.existsSync(tree.path)) await flagKept(taskId, tree.path, kept, notesDir);
      if (result.errors.length) throw new Error(result.errors.join("; "));
    }));
}

async function flagKept(taskId: string, treePath: string, reason: string, notesDir: string): Promise<void> {
  const note = `Kept its worktree ${treePath}: ${reason.replaceAll(`${treePath}: `, "")}`;
  await mutateOrchestration(taskId, null, (current) => {
    const worktree = current?.auto?.work?.worktree;
    if (!current || !worktree || worktree.kept === note) return null;
    worktree.kept = note;
    // Failed/stopped/closed tasks already show lastError; a task waiting for review keeps its clean state.
    if (current.status !== "ready-for-review" && !current.lastError?.includes("Kept its worktree")) {
      current.lastError = current.lastError ? `${current.lastError} ${note}` : note;
    }
    return current;
  }, notesDir);
}

/** Also retries cleanup skipped at completion because a terminal or service was still using the tree. */
export async function cleanupFinishedAutoWorktrees(emit: (line: string) => void, dryRun = false): Promise<string[]> {
  const { records, errors } = listOrchestrations();
  const failures = [...errors];
  for (const record of records.filter((item) => item.auto?.work?.worktree)) {
    try { await cleanupFinishedAutoWork(record.taskId, undefined, emit, dryRun); }
    catch (error) {
      const message = `${record.taskId}: ${error instanceof Error ? error.message : "Cleanup failed"}`;
      failures.push(message);
      emit(message);
    }
  }
  return failures;
}

/** Once, shortly after core starts: give back finished tasks' worktrees the stop path missed, and drop empty worktree roots. */
export function startWorktreeSweep(delayMs = 120_000): void {
  const emit = (line: string) => console.info("[worktree-sweep]", line);
  setTimeout(() => {
    void (async () => {
      removeEmptyWorktreeRoots();
      await cleanupFinishedAutoWorktrees(emit);
    })().catch((error: unknown) => console.warn("[worktree-sweep] failed", error));
  }, delayMs).unref?.();
}
