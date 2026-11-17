"use client";

/**
 * The glanceable rail shared by Work > Tasks rows and Board thread rows:
 * stage / CI failing, one repo pill, the PR state pill, note glyph, and
 * link count. Callers keep their own title, Jira chips, and primary action.
 */
import { FileText, Link2 } from "lucide-react";
import { useState } from "react";
import { mutate } from "swr";
import type { Task } from "@shared/tasks/types";
import { SharedEntityChips, isRedundantChip } from "@/components/EntityLinkChips";
import { LinkedPrPills } from "@/components/github/LinkedPrPills";
import { PipelinePill } from "@/components/github/PipelinePill";
import { JiraStatusPill } from "@/components/jira/JiraStatusPill";
import { TaskLinkButton } from "@/components/TaskLinkButton";
import { useVaultNoteExists } from "@/components/EntityNoteAction";
import { HoverTip } from "@/components/ui/HoverTip";
import { useTaskAgentActions } from "@/components/tasks/useTaskAgentActions";
import type { EntityRef } from "../../../../packages/shared/ui-lib/entity-note";
import { collectLinkedPrs } from "../../../../packages/shared/ui-lib/github/pr-review-state";
import { dedupeRepoRefs } from "../../../../packages/shared/ui-lib/repos/repo-chip";
import { taskNotePath } from "../../../../packages/shared/ui-lib/task-note";

const REPO_CHIPS_IN_RAIL = 1;

export function TaskRowChrome({
  task,
  date,
  repoName,
  notePath,
  prUrl,
  prState,
  onOpenNote,
  jiraStatus,
  profile,
  onJiraChanged,
  pipeline = false,
  showAgentStatus = true,
}: {
  task: Task;
  date: string;
  repoName?: string;
  notePath?: string | null;
  prUrl?: string;
  prState?: "open" | "merged" | "closed";
  onOpenNote?: () => void;
  jiraStatus?: string;
  profile?: string;
  onJiraChanged?: () => void;
  /** Board threads give CI its own pill; task rows keep the dot on the PR pill. */
  pipeline?: boolean;
  showAgentStatus?: boolean;
}) {
  const linkedPrs = collectLinkedPrs({ links: task.links, prUrl });
  const rowLinks = ((task.links ?? []) as EntityRef[]).filter(
    (ref) => ref.kind !== "tag" && !isRedundantChip(ref, { suppressJiraKey: task.jiraKey }),
  );
  const repoLinks = dedupeRepoRefs(
    rowLinks.filter((ref) => ref.kind === "repo"),
    [...linkedPrs.map((pr) => pr.repo), repoName].filter((value): value is string => Boolean(value)),
  );
  const linkCount = rowLinks.length;
  const abandoned = Boolean(task.abandonedAt);
  const agent = useTaskAgentActions({
    task,
    date,
    repoName,
    enabled: !task.done && !abandoned,
    onComplete: () => {},
    onAbandon: () => {},
    hasLinkedPr: linkedPrs.length > 0,
  });
  const resolvedNotePath = notePath ?? taskNotePath({ ...task, date });
  const vaultNote = useVaultNoteExists(resolvedNotePath);
  const noteExists = Boolean(notePath) || vaultNote;
  const [linkOpen, setLinkOpen] = useState(false);

  return (
    <>
      {/* Each rail-cell is display: contents on a task row, and a fixed column on a board thread. */}
      <div className="task-row-actions">
        {showAgentStatus && agent.chip ? <span className="rail-cell" data-rail="state">{agent.chip}</span> : null}
        {task.jiraKey && jiraStatus ? (
          <span className="rail-cell" data-rail="jira">
            <JiraStatusPill ticketKey={task.jiraKey} status={jiraStatus} profile={profile} onChanged={onJiraChanged} />
          </span>
        ) : null}
        {repoLinks.length > 0 ? (
          <span className="rail-cell" data-rail="repo">
            <SharedEntityChips refs={repoLinks} label="Linked repos" max={REPO_CHIPS_IN_RAIL} />
          </span>
        ) : null}
        <span className="rail-cell" data-rail="pr">
          <LinkedPrPills links={task.links} prUrl={prUrl} prState={prState} />
        </span>
        {pipeline ? (
          <span className="rail-cell" data-rail="pipeline">
            <PipelinePill links={task.links} prUrl={prUrl} prState={prState} />
          </span>
        ) : null}
        <span className="rail-cell" data-rail="links">
        {noteExists ? (
          <HoverTip label="Open note">
            <button
              type="button"
              className="row-note-glyph"
              aria-label="Open note"
              onPointerDown={(event) => event.stopPropagation()}
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                onOpenNote?.();
              }}
            >
              <FileText size={14} aria-hidden />
            </button>
          </HoverTip>
        ) : null}
        <HoverTip label={linkCount > 0 ? `${linkCount} linked` : "Links"}>
          <button
            type="button"
            className="row-menu-kebab task-links-btn shrink-0"
            aria-label={linkCount > 0 ? `View ${linkCount} linked items` : "View links"}
            aria-haspopup="dialog"
            data-linked={linkCount > 0 ? "true" : undefined}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              setLinkOpen(true);
            }}
          >
            <Link2 size={14} aria-hidden />
            {linkCount > 0 ? (
              <span className="task-links-count" aria-hidden>
                {linkCount > 9 ? "9+" : linkCount}
              </span>
            ) : null}
          </button>
        </HoverTip>
        </span>
      </div>
      <TaskLinkButton
        taskId={task.id}
        date={date}
        existing={task.links}
        open={linkOpen}
        onOpenChange={setLinkOpen}
        showTrigger={false}
        onChanged={() => {
          void mutate("/api/tasks");
        }}
      />
      {agent.dialogs}
    </>
  );
}
