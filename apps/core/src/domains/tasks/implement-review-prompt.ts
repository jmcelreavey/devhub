import { TASK_STATUS_UPDATE_INSTRUCTION } from "../../../../../packages/shared/task-note/status-update.ts";
import { OWNER_NOTES_INSTRUCTION } from "../../../../../packages/shared/ui-lib/tasks/owner-notes";
import { taskImplementPlanUrl, TASK_REVIEW_TEST_INSTRUCTION } from "../../../../../packages/shared/ui-lib/tasks/implement-prompt";

/** The reviewer is read-only on code, but the task note is how its verdict reaches the board. */
export const REVIEW_TASK_NOTE_LINE =
  OWNER_NOTES_INSTRUCTION + " " +
  TASK_STATUS_UPDATE_INSTRUCTION + " " +
  "Task note: record the review on it with the task_note_update MCP tool as you go: add_bug for each must-fix finding (with severity and file:line in details), set_bug_status fixed for earlier bugs this diff resolves, add_decision for any trade-off you accept, and append_log with the verdict. Tidy what you touch (remove_item for duplicate or stale bugs). Keep the workflow column unchanged; update the structured status summary with your verdict and next step.";

/** The fixing reviewer records what it changed and leaves open only what it could not fix. */
const REVIEW_FIX_TASK_NOTE_LINE =
  OWNER_NOTES_INSTRUCTION + " " +
  TASK_STATUS_UPDATE_INSTRUCTION + " " +
  "Task note: record the review on it with the task_note_update MCP tool as you go. For each finding you fix, add_bug and then set_bug_status fixed with a one-sentence resolution (what changed, file:line); set_bug_status fixed for earlier bugs that are now resolved. add_bug and leave open only the findings you cannot fix, saying why. add_decision for any trade-off you accept, and append_log with the verdict. Tidy what you touch (remove_item for duplicate or stale bugs). Keep the workflow column unchanged; update the structured status summary with your verdict and next step.";

export interface ImplementReviewPromptInput {
  /** Dashboard origin, e.g. http://localhost:1337. */
  origin: string;
  taskId: string;
  date: string;
  taskText: string;
  /** The implementation checkout or worktree. */
  cwd: string;
  /** Where the review is saved, e.g. `pr-reviews/payments-api-pay-482`. */
  notePath: string;
  repoName?: string;
  jiraKey?: string;
  branch?: string;
  base?: string;
  /**
   * Auto and batch reviews fix what they find in the same run instead of handing it back to the implementer.
   * `commit-push`: a PR is open, so commit and push to the same branch. `uncommitted`: leave edits for the host or
   * a local review. Omitted: the manual assigned reviewer stays read-only and the implementer fixes.
   */
  fix?: "commit-push" | "uncommitted";
}

/**
 * Prompt for the assistant that reviews another agent's finished implementation.
 * With `fix`, the reviewer repairs its own findings in the same checkout; otherwise it
 * reads and writes a note and leaves the code to the implementer.
 */
export function buildImplementReviewPrompt(input: ImplementReviewPromptInput): string {
  const planUrl = taskImplementPlanUrl({
    origin: input.origin,
    taskId: input.taskId,
    date: input.date,
    repoName: input.repoName,
  });
  const lines = [
    "Use the pr-explain-review skill in local pre-PR mode to review an implementation that another agent has just finished. You are the reviewer, not the implementer.",
    `Task: ${input.taskText}${input.jiraKey ? ` (${input.jiraKey})` : ""}.`,
    `Plan URL (curl it first - task, Jira ticket, linked notes): ${planUrl}`,
    input.fix
      ? `Checkout under review: ${input.cwd}. Review it, then fix every must-fix finding yourself in this checkout, on the branch it is on: you are the reviewer and the fixer, and nothing is handed back to the implementer. Keep fixes within the task's scope, run the checks the fix affects, and ${input.fix === "commit-push" ? "commit them with a clear message (hooks enabled) and push to the same branch so the open PR updates" : "leave them uncommitted: do not stage or commit"}. Do not stash, reset, rebase or switch branches, and do not post anything to GitHub or Jira.`
      : `Checkout under review: ${input.cwd}. Read it, and run read-only git commands there. Do not edit files, stage, commit, push, stash or switch branches, and do not post anything to GitHub or Jira.`,
  ];
  if (input.branch) lines.push(`Implementation branch: ${input.branch}.`);
  if (input.base) lines.push(`Intended remote base: ${input.base}.`);
  lines.push(
    `Save the review as the DevHub note ${input.notePath} (create it, or replace its body if it exists). Its ## Links section must carry a **Repo:** backlink to the local clone folder and a **Task:** backlink for task id ${input.taskId} dated ${input.date}.`,
    "Also follow the code-review skill on this same diff. The spec is this task and its Jira ticket. Put its reports in this same note under ## Standards and ## Spec, and leave those two sections separate from the other findings.",
    `${input.fix ? REVIEW_FIX_TASK_NOTE_LINE : REVIEW_TASK_NOTE_LINE} Task id ${input.taskId}, date ${input.date}.`,
    TASK_REVIEW_TEST_INSTRUCTION,
    "Read the existing review note and implementation handoff first. Reuse passing checks and UI evidence for the same code and scenario; do not repeat tests or screenshots merely because this is a review stage. Investigate a specific missing check or suspected defect when needed, and retain unresolved manual checks. On a fix round, review the changed code and recheck earlier findings; broaden to a full review if the base changed or the delta cannot be established. Update the same note and preserve its backlinks.",
    input.fix
      ? "Finish by replying with the verdict: pass (nothing to change), pass after fixes (list what you changed, with file and line), or fail with a numbered list of the findings you could not fix and why (they need the user or fall outside the task). Leave a bug open only for those."
      : "Finish by replying with the verdict and a numbered list of must-fix findings, each with a file and line. If there are none, say so.",
  );
  return lines.join("\n");
}
