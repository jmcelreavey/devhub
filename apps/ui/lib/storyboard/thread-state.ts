import type { BatchView } from "@shared/ui-lib/storyboard/batches";
import type { BoardCard } from "@shared/ui-lib/storyboard/notes-board-shared";
import { hasLiveWork } from "@shared/ui-lib/storyboard/next-action";
import { resolveWorkPresentation } from "@shared/ui-lib/storyboard/work-summary";
import type { TaskWorkflow } from "@shared/ui-lib/workflows/types";

export type ThreadState = "needs-you" | "blocked" | "running" | "queued" | "idle" | "done";

/** The live batch that owns a card, if any. */
export function batchForCard(card: Pick<BoardCard, "taskId">, batches?: readonly BatchView[]): BatchView | undefined {
  return batches?.find((item) => ["running", "paused"].includes(item.state) && item.members.some((member) => member.taskId === card.taskId && !member.terminal));
}

export interface BatchRetryTarget {
  batchId: string;
  taskId: string;
  revision: number;
}

/** Retry for a live batch member must go through batch control, not single-task auto mode. */
export function batchRetryTarget(card: Pick<BoardCard, "taskId">, batches?: readonly BatchView[]): BatchRetryTarget | undefined {
  const batch = batchForCard(card, batches);
  return batch ? { batchId: batch.id, taskId: card.taskId, revision: batch.revision } : undefined;
}

/** One answer for "where does this task sit": the Threads groups and the Auto pill both read it, so they cannot disagree. */
export function threadState(card: BoardCard, batch: BatchView | undefined, workflow: TaskWorkflow | undefined, now: number): ThreadState {
  const activity = batch?.activity?.items[card.taskId];
  if (activity) return ({ active: "running", waiting: "needs-you", queued: "queued", idle: "idle", complete: "done" } as const)[activity.state];
  const needsYou = resolveWorkPresentation(card, workflow, now).needsYou;
  // A card in Done waits for you only when the work finished but the task was never ticked off.
  // A ticked task stays done: a stale needs-you record does not count, and neither does new PR
  // feedback, which is often an approval on a merged PR and would flood the waiting list.
  return card.status === "done" ? (needsYou && !card.taskDone ? "needs-you" : "done")
    : card.status === "blocked" ? "blocked"
    : card.status === "needs-you" || needsYou ? "needs-you"
    : hasLiveWork(card) ? "running" : "idle";
}
