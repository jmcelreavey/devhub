"use client";
import { useState } from "react";
import { useRouter } from "@/lib/navigation";
import { mutate } from "swr";
import { Bot, CheckCircle2, Copy, ExternalLink, FilePen, FileText, Link2, ListPlus, MessageSquare, RefreshCw } from "lucide-react";
import { chatAboutTicket } from "@/lib/agent/chat-about";
import type { JiraTicket } from "../../../core/src/lib/jira/client";
import { copyTextAndToast } from "@/lib/pr-slack";
import { createOrOpenVaultNote } from "@/lib/create-vault-note";
import { openInBrowser } from "@/lib/desktop/bridge";
import { PersonChip } from "@/components/PersonChip";
import { JiraStatusPill } from "@/components/jira/JiraStatusPill";
import { JiraParentChip } from "@/components/jira/JiraKeyChip";
import { JiraTransitionModal } from "@/components/jira/JiraTransitionModal";
import { useVaultNoteExists } from "@/components/EntityNoteAction";
import {
  ContextMenu,
  RowMenuKebab,
  useContextMenu,
  type ContextMenuGroup,
} from "@/components/shell/ContextMenu";
import styles from "./JiraTicketRow.module.css";
import { useTagMenuGroup, withTagsGroup } from "@/lib/hooks/use-tag-menu";
import { useToast } from "@/lib/hooks/use-toast";
import { useJiraTransition } from "@/lib/hooks/use-jira-transition";
import { ImplementTaskDialog } from "@/components/tasks/ImplementTaskDialog";
import { PlanTaskDialog } from "@/components/tasks/PlanTaskDialog";
import type { Task } from "@shared/tasks/types";
import { todayISO } from "@/lib/utils";
import { JiraBoardAction } from "./JiraBoardAction";
import { useTaskDetail } from "@/components/storyboard/TaskDetailProvider";
import { useLive } from "@/lib/hooks/use-fetch";
import type { TaskProfileOverview } from "@shared/tasks/profile-types";
import { useJiraLinkedTask } from "@/components/jira/useJiraLinkedTask";
import { openNoteInPanel } from "@/lib/notes/open-in-panel";
import { LinkedPrPills } from "@/components/github/LinkedPrPills";

function ticketNotePath(key: string): string {
  return `tickets/${key}`;
}

function ticketNoteMarkdown(ticket: JiraTicket): string {
  return [`# ${ticket.key} ${ticket.summary}`, "", `**Jira:** [${ticket.key}](${ticket.url})`, ""].join("\n");
}

function formatUpdatedShort(iso: string): string {
  if (!iso) return "-";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "-";
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** Same actions as the wide Jira ticket row — compact QueueRow hosts this too. */
export function useJiraTicketMenu(ticket: JiraTicket, onTransitioned?: () => void, boardIntake = false, transitionProfile?: string) {
  const toast = useToast();
  const move = useJiraTransition();
  const router = useRouter();
  const detail = useTaskDetail();
  const linked = useJiraLinkedTask(ticket.key);
  const profile = useLive<TaskProfileOverview>("/api/tasks/profiles");
  const profileId = linked.profileId ?? (profile.data ? profile.data.active ?? "legacy" : undefined);
  const [transitionOpen, setTransitionOpen] = useState(false);
  const menu = useContextMenu<JiraTicket>();
  const notePath = ticketNotePath(ticket.key);
  const noteExists = useVaultNoteExists(notePath);
  const [creatingTask, setCreatingTask] = useState(false);
  const [taskAction, setTaskAction] = useState<{
    task: Task;
    date: string;
    action: "plan" | "implement";
  } | null>(null);

  const createTask = async (action: "create" | "plan" | "implement") => {
    if (creatingTask || !profileId || profile.error) return;
    setCreatingTask(true);
    try {
      const date = todayISO();
      const res = await fetch("/api/tasks/jira-intake", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: ticket.key, summary: ticket.summary, url: ticket.url, profile: profileId }),
      });
      if (!res.ok) throw new Error("Task creation failed");
      const body = (await res.json()) as Task | { task: Task; date: string; created?: boolean };
      const task = "task" in body ? body.task : body;
      const taskDate = "task" in body ? body.date : date;
      const alreadyLinked = "created" in body && body.created === false;
      void mutate((key) => typeof key === "string" && key.startsWith("/api/tasks"));
      void mutate("/api/sidebar/counts");
      if (boardIntake) void mutate((key) => typeof key === "string" && key.startsWith("/api/storyboard"));
      toast.success(alreadyLinked ? `${ticket.key} already has a task` : `Task created from ${ticket.key}`, {
        action: { label: "Open task", onClick: () => detail ? detail.openTask(task.id) : linked.openTask() },
      });
      if (action !== "create") setTaskAction({ task, date: taskDate, action });
    } catch {
      toast.error(`Couldn't create a task from ${ticket.key}.`);
    } finally {
      setCreatingTask(false);
    }
  };

  const openNote = async () => {
    try {
      const result = await createOrOpenVaultNote({
        path: notePath,
        markdown: ticketNoteMarkdown(ticket),
      });
      router.push(result.href);
    } catch {
      toast.error("Couldn't open ticket note.");
    }
  };

  const { group: tagsGroup, modal: tagsModal } = useTagMenuGroup({
    kind: "jira",
    id: ticket.key,
    label: ticket.summary,
    enabled: menu.target !== null,
  });

  const groups: ContextMenuGroup[] = withTagsGroup(
    [
      {
        id: "copy",
        label: "Copy",
        items: [
          {
            id: "copy-key",
            label: "Copy key",
            icon: <Copy size={12} />,
            onSelect: () => void copyTextAndToast(ticket.key, ticket.key, toast),
          },
          ...(ticket.parent ? [{
            id: "copy-parent-key",
            label: `Copy parent key (${ticket.parent.key})`,
            icon: <Copy size={12} aria-hidden />,
            onSelect: () => void copyTextAndToast(ticket.parent!.key, "parent key", toast),
          }] : []),
          {
            id: "copy-url",
            label: "Copy browse URL",
            icon: <Link2 size={12} />,
            onSelect: () => void copyTextAndToast(ticket.url, "browse URL", toast),
          },
        ],
      },
      {
        id: "ticket",
        label: "Ticket",
        items: [
          {
            id: "open-jira",
            label: "Open in Jira",
            icon: <ExternalLink size={12} />,
            onSelect: () => void openInBrowser(ticket.url),
          },
          {
            id: "update-state",
            label: "Update ticket state",
            icon: <RefreshCw size={12} />,
            onSelect: () => setTransitionOpen(true),
          },
          {
            id: "note",
            label: noteExists ? "Open note" : "Create note",
            icon: <FileText size={12} />,
            onSelect: () => void openNote(),
          },
          {
            id: "chat-ticket",
            label: "Chat about ticket…",
            icon: <MessageSquare size={12} aria-hidden />,
            onSelect: () => chatAboutTicket(ticket),
          },
        ],
      },
      {
        id: "task",
        label: "Task",
        items: linked.task ? [
          {
            id: "open-task",
            label: "Open task",
            icon: <ListPlus size={12} aria-hidden />,
            onSelect: () => linked.openTask(),
          },
        ] : [
          {
            id: "create-task",
            label: creatingTask ? "Creating task…" : boardIntake ? "Add to board" : "Create task",
            icon: <ListPlus size={12} aria-hidden />,
            disabled: creatingTask || !profileId || !!profile.error,
            onSelect: () => void createTask("create"),
          },
          {
            id: "plan-task",
            label: "Write plan with Agent…",
            description: "Create a task and open planning",
            icon: <FilePen size={12} aria-hidden />,
            disabled: creatingTask || !profileId || !!profile.error,
            onSelect: () => void createTask("plan"),
          },
          {
            id: "implement-task",
            label: "Implement with Agent…",
            description: "Create a task and open implementation",
            icon: <Bot size={12} aria-hidden />,
            disabled: creatingTask || !profileId || !!profile.error,
            onSelect: () => void createTask("implement"),
          },
        ],
      },
    ],
    tagsGroup,
  ).sort((left, right) => {
    const order: Record<string, number> = { ticket: 0, task: 1, copy: 2 };
    return (order[left.id] ?? 3) - (order[right.id] ?? 3);
  });

  const menuUi = (
    <>
      <ContextMenu
        open={menu.target !== null}
        position={menu.position}
        groups={groups}
        onClose={menu.close}
        label={`${ticket.key} actions`}
      />
      {tagsModal}
      {taskAction?.action === "plan" && (
        <PlanTaskDialog
          open
          task={taskAction.task}
          date={taskAction.date}
          onClose={() => setTaskAction(null)}
        />
      )}
      {taskAction?.action === "implement" && (
        <ImplementTaskDialog
          open
          task={taskAction.task}
          date={taskAction.date}
          onClose={() => setTaskAction(null)}
        />
      )}
      <JiraTransitionModal
        open={transitionOpen}
        jiraKey={ticket.key}
        title="Update Jira status"
        skipLabel="Cancel"
        suggest={ticket.status}
        onCancel={() => setTransitionOpen(false)}
        onConfirm={(transitionId, to) => {
          setTransitionOpen(false);
          if (transitionId) void move(ticket.key, { transitionId }, { to, onChanged: onTransitioned, profile: transitionProfile });
        }}
      />
    </>
  );

  return { menu, groups, noteExists, menuUi, linked };
}

/** Dashboard rows share the full ticket list's layout and actions. */
export function JiraTicketQueueRow({
  ticket,
  onTransitioned,
}: {
  ticket: JiraTicket;
  onTransitioned?: () => void;
}) {
  return <JiraTicketRow ticket={ticket} showAssignee={false} onTransitioned={onTransitioned} />;
}

export function JiraTicketRow({
  ticket,
  density = "compact",
  showUpdated = true,
  showAssignee = true,
  showDetails = false,
  onTransitioned,
  boardIntake = false,
  openOnRowClick = false,
}: {
  ticket: JiraTicket;
  density?: "compact" | "comfortable";
  showUpdated?: boolean;
  showAssignee?: boolean;
  showDetails?: boolean;
  onTransitioned?: () => void;
  boardIntake?: boolean;
  /** Clicking the row body opens the linked task, or the ticket's note, in the side panel. Links and buttons keep their own click. */
  openOnRowClick?: boolean;
}) {
  const { menu, noteExists, menuUi, linked } = useJiraTicketMenu(ticket, onTransitioned, boardIntake);
  const rowBind = menu.bindRow(ticket);
  const openRow = !openOnRowClick ? null : linked.task ? linked.openTask : noteExists ? () => openNoteInPanel(ticketNotePath(ticket.key)) : null;

  return (
    <div
      className={styles.row}
      data-density={density}
      data-openable={openRow ? true : undefined}
      role="listitem"
      {...rowBind}
      onClick={(event) => {
        rowBind.onClick(event);
        // A long-press that just opened the menu cancels this click.
        if (!openRow || event.defaultPrevented || (event.target as Element).closest("a, button")) return;
        openRow();
      }}
    >
      <a
        href={ticket.url}
        target="_blank"
        rel="noopener noreferrer"
        className={styles.title}
        title={ticket.summary}
        onClick={(e) => e.stopPropagation()}
        onContextMenu={(e) => e.preventDefault()}
      >
        {ticket.summary}
      </a>
      <div className={styles.actions}>
        {boardIntake ? <JiraBoardAction ticket={ticket} /> : null}
        {noteExists ? (
          <span className="row-note-glyph" title="Note exists" aria-hidden>
            <FileText size={12} />
          </span>
        ) : null}
        <RowMenuKebab
          label={`Actions for ${ticket.key}`}
          onOpen={(x, y) => menu.openAtPoint(x, y, ticket)}
        />
      </div>
      <div className={styles.meta}>
        <a
          href={ticket.url}
          target="_blank"
          rel="noopener noreferrer"
          className={styles.key}
          onClick={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.preventDefault()}
        >
          {ticket.key}
        </a>
        {ticket.parent ? <JiraParentChip parent={ticket.parent} /> : null}
        {showDetails ? (
          <span className={styles.details} title={`${ticket.project} (${ticket.projectKey}) · ${ticket.issuetype} · ${ticket.priority} priority`}>
            {ticket.issuetype} · {ticket.priority} priority
          </span>
        ) : null}
        {showAssignee && ticket.assignee ? (
          <PersonChip
            name={ticket.assignee.displayName}
            email={ticket.assignee.email}
            avatarUrl={ticket.assignee.avatarUrl}
            size={16}
            className={styles.assignee}
          />
        ) : null}
        {showUpdated && ticket.updatedAt ? (
          <time
            className={styles.updated}
            dateTime={ticket.updatedAt}
            title={`Updated ${new Date(ticket.updatedAt).toLocaleString()}`}
          >
            {formatUpdatedShort(ticket.updatedAt)}
          </time>
        ) : null}
        {linked.task ? (
          <a
            className={styles.workLink}
            data-done={linked.task.done || undefined}
            href={linked.href ?? undefined}
            title={linked.task.done ? "Open completed task" : "Open linked task"}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              linked.openTask();
            }}
          >
            {linked.task.done ? <CheckCircle2 size={10} aria-hidden /> : null}
            {linked.task.done ? "Task done" : linked.boardStatus ? `Task · ${linked.boardStatus}` : "Task linked"}
          </a>
        ) : null}
        <LinkedPrPills className={styles.prs} links={linked.task?.links} prUrl={linked.pr?.href} prState={linked.pr?.state} />
        <span className={styles.status}>
          <JiraStatusPill ticketKey={ticket.key} status={ticket.status} onChanged={onTransitioned} />
        </span>
      </div>
      {menuUi}
    </div>
  );
}
