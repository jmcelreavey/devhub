import { activeTaskProfile } from "../../domains/tasks/profile-request";
import { mutateOrchestration, readOrchestration } from "../storyboard/orchestration-store";
import { mutateBatch, readBatch, readBatchLedger } from "./store";
import { getNotesDir } from "../notes/dir";
import { isTransientGithubError } from "./github-wait";

/** Lift a needs-you hold that only exists because of a transient GitHub error, and adopt legacy outcome-unknown rows. */
export async function adoptTransientGithubWaits(notesDir = getNotesDir(), now = Date.now()): Promise<void> {
  const profile = activeTaskProfile();
  for (const batch of readBatchLedger(notesDir).batches) {
    if (batch.profile !== profile || batch.state !== "running") continue;
    for (const member of batch.members) {
      const operation = member.operations.findLast((item) => ["waiting", "outcome-unknown", "intent"].includes(item.state));
      if (!operation) continue;
      const detail = operation.detail ?? member.blocker;
      const stuckUnknown = (operation.state === "outcome-unknown" || operation.state === "intent") && isTransientGithubError(detail);
      if (operation.state !== "waiting" && !stuckUnknown) continue;
      if (stuckUnknown) {
        const at = new Date(now).toISOString();
        await mutateBatch(batch.id, (current) => {
          const item = current.members.find((entry) => entry.taskId === member.taskId);
          const op = item?.operations.find((entry) => entry.key === operation.key);
          if (!item || !op) return;
          Object.assign(op, { state: "waiting", at, retryAt: at, waitStartedAt: at, waitAttempt: op.waitAttempt ?? 0, detail: op.detail ?? detail });
          if (item.blocker && isTransientGithubError(item.blocker)) delete item.blocker;
        }, notesDir);
      }
      await releaseGithubWaitHold(batch.id, member.taskId, notesDir);
    }
  }
}

async function releaseGithubWaitHold(batchId: string, taskId: string, notesDir: string): Promise<void> {
  const member = readBatch(batchId, notesDir).members.find((entry) => entry.taskId === taskId);
  if (member?.blocker && isTransientGithubError(member.blocker)) {
    await mutateBatch(batchId, (current) => {
      const item = current.members.find((entry) => entry.taskId === taskId);
      if (item?.blocker && isTransientGithubError(item.blocker)) delete item.blocker;
    }, notesDir);
  }
  const current = readOrchestration(taskId, notesDir);
  if (current?.batchId !== batchId || current.status !== "needs-you") return;
  const reason = current.lastError ?? current.auto?.waiting?.reason;
  if (reason && !isTransientGithubError(reason)) return;
  await mutateOrchestration(taskId, null, (child) => {
    if (child?.batchId !== batchId || child.status !== "needs-you") return null;
    const held = child.lastError ?? child.auto?.waiting?.reason;
    if (held && !isTransientGithubError(held)) return null;
    child.status = "starting";
    delete child.lastError;
    if (child.auto) delete child.auto.waiting;
    return child;
  }, notesDir);
}
