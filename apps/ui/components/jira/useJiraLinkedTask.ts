"use client";

import { useRouter } from "@/lib/navigation";
import { useLive } from "@/lib/hooks/use-fetch";
import { useTaskDetail } from "@/components/storyboard/TaskDetailProvider";
import type { JiraLinkedTask } from "../../../core/src/domains/tasks/jira-intake";
import type { TaskProfileOverview } from "@shared/tasks/profile-types";
import { jiraTaskHref, prWorkLink } from "@/lib/jira/linked-task";
import { TASK_NOTE_STATUS_LABEL } from "@shared/task-note/meta";

const INTAKE_KEY = "/api/tasks/jira-intake";

/** Reuses GET /api/tasks/jira-intake (same map as Add to board) plus the board card's PR, when present. */
export function useJiraLinkedTask(ticketKey: string) {
  const router = useRouter();
  const detail = useTaskDetail();
  const profile = useLive<TaskProfileOverview>("/api/tasks/profiles");
  const profileId = profile.data ? profile.data.active ?? "legacy" : undefined;
  const linked = useLive<{ profile: string; linked: Record<string, JiraLinkedTask> }>(INTAKE_KEY);
  const current = linked.data?.profile === profileId ? linked.data : undefined;
  const task = current?.linked[ticketKey] ?? null;
  const card = task ? detail?.board?.cards.find((item) => item.taskId === task.taskId) : undefined;
  const pr = card?.prUrl ? prWorkLink(card.prUrl, card.prState) : null;
  // Where the task sits on the board, so the Jira row says more than "linked". Absent for tasks the board no longer loads.
  const boardStatus = card ? TASK_NOTE_STATUS_LABEL[card.status] : undefined;
  const href = task ? (detail?.hrefForTask(task.taskId) ?? jiraTaskHref(task.taskId)) : null;
  const openTask = () => {
    if (!task) return;
    if (detail) detail.openTask(task.taskId);
    else router.push(href ?? jiraTaskHref(task.taskId));
  };
  return { task, pr, boardStatus, href, openTask, profileId, profileError: !!profile.error };
}
