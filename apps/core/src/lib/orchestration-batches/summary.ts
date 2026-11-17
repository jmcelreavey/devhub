import type { OrchestrationRecord } from "../../../../../packages/shared/ui-lib/storyboard/types";
import { summariseOrchestration } from "../../../../../packages/shared/ui-lib/storyboard/orchestration";
import { readBatchLedger } from "./store";

/** Board and orchestration endpoints must expose the same parent-owned stop reason. */
export function batchChildSummary(record: OrchestrationRecord, latest?: Parameters<typeof summariseOrchestration>[1], notesDir?: string) {
  if (record.batchId) {
    const batch = readBatchLedger(notesDir).batches.find((item) => item.id === record.batchId);
    const member = batch?.members.find((item) => item.taskId === record.taskId);
    if (member?.blocker && !member.terminal) {
      return summariseOrchestration({ ...record, status: "needs-you", lastError: member.blocker, auto: record.auto ? { ...record.auto, waiting: { kind: "failure", reason: member.blocker, at: batch!.updatedAt } } : undefined }, latest);
    }
    if (batch?.state === "paused" && member && !member.terminal && (record.status === "starting" || record.status === "running")) {
      return summariseOrchestration({ ...record, status: "paused", lastError: record.auto?.waiting?.kind === "queued" ? undefined : record.lastError, auto: record.auto ? { ...record.auto, waiting: record.auto.waiting?.kind === "queued" ? undefined : record.auto.waiting } : undefined }, latest);
    }
  }
  return summariseOrchestration(record, latest);
}
