"use client";

import { mutate } from "swr";
import { createPr, decidePlan, clearRun, retryWork, startAuto, reopenCard } from "@/app/storyboard/board-actions";
import { useToast } from "@/lib/hooks/use-toast";
import type { BoardCard } from "../../../../packages/shared/ui-lib/storyboard/notes-board-shared";
import type { NextAction } from "../../../../packages/shared/ui-lib/storyboard/next-action";
import { requestStartOnAuto } from "@/lib/storyboard/start-on-auto-request";
import { useTaskCompletion } from "./useTaskCompletion";
import { useLive } from "@/lib/hooks/use-fetch";
import type { BatchView } from "@shared/ui-lib/storyboard/batches";

export function useWorkAction(profile?: string) {
  const complete = useTaskCompletion(profile);
  const toast = useToast();
  const batches = useLive<{ batches: BatchView[] }>(profile ? `/api/work/orchestrations?profile=${encodeURIComponent(profile)}` : null, { refreshInterval: 5000, keepPreviousData: true });
  return async (card: BoardCard, action: NextAction) => {
    if (action.kind === "finish" || action.kind === "done") return complete(card);
    // Start on auto opens the launch sheet (Run on auto checked) so the model, instructions and worktree can change first.
    if (action.kind === "start-auto" && requestStartOnAuto(card)) return { ok: true };
    const result = ["reopen", "reopen-feedback", "follow-up"].includes(action.kind) ? await reopenCard(card, action.kind as "reopen" | "reopen-feedback" | "follow-up", profile)
      : action.kind === "approve-plan" ? await decidePlan(card, "approve", profile)
      : action.kind === "create-pr" ? await createPr(card, profile)
      : action.kind === "start-auto" ? await startAuto(card, { pauseAfterPlan: action.pauseAfterPlan ?? true }, profile)
      : action.kind === "retry" || action.kind === "auto-retry" ? await retryWork(card, action.kind, profile, batches.data?.batches)
      : action.kind === "clear" && action.attention.action.kind === "clear" ? await clearRun(card.taskId, action.attention.action.runId, profile)
      : { ok: false, error: "Open the task details to continue." };
    if (result.ok) toast.success(action.kind === "create-pr" ? "Opening the PR. It is tagged on the task when it opens." : action.kind === "follow-up" ? "Follow-up task created." : action.kind === "reopen-feedback" ? "Task reopened. Addressing feedback." : action.kind === "reopen" ? "Task reopened." : action.kind === "start-auto" ? "On auto." : action.label === "One more round" ? "One more fix round." : "Task updated.");
    else toast.error(result.error ?? "Couldn't update the task.");
    void mutate((key) => typeof key === "string" && (key.startsWith("/api/storyboard") || key.startsWith("/api/tasks/workflow") || key.startsWith("/api/sidebar/counts")));
    return result;
  };
}
