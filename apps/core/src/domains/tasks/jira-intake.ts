import path from "node:path";
import { parseJiraIssueKey } from "../../../../../packages/shared/entity-note/index.ts";
import { isTaskNotePath, readTaskNoteWithMigration } from "../../../../../packages/shared/task-note/sections.ts";
import type { TaskNoteLink } from "../../../../../packages/shared/task-note/meta.ts";
import { resolveActiveProfileId } from "../../../../../packages/shared/vault/task-profiles.ts";
import { getActiveTasksDir, getNotesDir, getTasksDir } from "../../lib/notes/dir";
import { withPluginMutationLock } from "../../lib/plugins/lock";
import { NotesStorage } from "../storage/notes";
import { captureDraftTask } from "./capture";
import { loadTaskIndex, type TaskNode } from "./task-index";
import { createTaskNoteResolver } from "./task-notes";
import { currentJiraKey, refreshMovedJiraKeys } from "./jira-moved-keys";
import { isTaskOpen, type Task } from "../../../../../packages/shared/tasks/types";

export interface JiraLinkedTask {
  taskId: string;
  date: string;
  done: boolean;
  links: TaskNoteLink[];
}

interface JiraLinkedTaskNode {
  node: TaskNode;
  links: TaskNoteLink[];
}

export const jiraIntakeProfile = () => resolveActiveProfileId(getTasksDir()) ?? "legacy";

function taskJiraKeys(task: Task, noteLinks: TaskNoteLink[]): string[] {
  return [...new Set([task.jiraKey ?? "", ...[...(task.links ?? []), ...noteLinks].filter((link) => link.kind === "jira").map((link) => link.id), ...(task.integrationRefs ?? []).filter((ref) => ref.provider === "jira").map((ref) => ref.id)].flatMap((raw) => {
    const key = parseJiraIssueKey(raw);
    return key && key !== task.parentKey ? [key] : [];
  }))];
}

function linkedTasks(): Map<string, JiraLinkedTaskNode> {
  const nodes = [...new Map([...loadTaskIndex().byId.values()].map((node) => [node.task.id, node])).values()]
    .sort((left, right) => Number(isTaskOpen(right.task)) - Number(isTaskOpen(left.task)) || right.task.createdAt.localeCompare(left.task.createdAt));
  const linked = new Map<string, JiraLinkedTaskNode>();
  const resolveNote = createTaskNoteResolver();
  const storage = new NotesStorage(getNotesDir());
  for (const node of nodes) {
    const notePath = resolveNote(node.task, node.date).notePath;
    if (!isTaskNotePath(notePath) || notePath.includes("..")) throw new Error("Couldn't check Jira links: a task has an invalid note path.");
    const note = storage.read(notePath);
    let links: TaskNoteLink[] = [];
    if (note) {
      const content = note.content;
      if (!Array.isArray(content)) throw new Error("Couldn't check Jira links: a task note couldn't be read.");
      links = readTaskNoteWithMigration(content).meta?.links ?? [];
    }
    const prLinks = [...(node.task.links ?? []), ...links]
      .filter((link) => link.kind === "pr")
      .map(({ kind, id, label, href }) => ({ kind, id, label, ...(href ? { href } : {}) }));
    for (const key of taskJiraKeys(node.task, links)) {
      if (!linked.has(key)) linked.set(key, { node, links: prLinks });
    }
  }
  // A ticket moved to another project is listed under its new key; the task still holds the old one.
  for (const [key, entry] of [...linked]) {
    const current = currentJiraKey(key);
    if (!linked.has(current)) linked.set(current, entry);
  }
  return linked;
}

/** Check Jira for moved tickets before matching, waiting at most `waitMs`. */
async function linkedTasksCurrent(waitMs: number): Promise<Map<string, JiraLinkedTaskNode>> {
  await refreshMovedJiraKeys(linkedTasks().keys(), waitMs);
  return linkedTasks();
}

function toLinkedRecord(linked: Map<string, JiraLinkedTaskNode>): Record<string, JiraLinkedTask> {
  return Object.fromEntries([...linked].map(([key, { node, links }]) => [key, {
    taskId: node.task.id,
    date: node.date,
    done: node.task.done,
    links,
  }]));
}

export function jiraLinkedTasks(): Record<string, JiraLinkedTask> {
  return toLinkedRecord(linkedTasks());
}

/** For the Jira list: a short wait keeps the page quick, and late lookups land on the next refresh. */
export async function jiraLinkedTasksCurrent(): Promise<Record<string, JiraLinkedTask>> {
  return toLinkedRecord(await linkedTasksCurrent(1_500));
}

export async function captureJiraTask(input: { key: string; summary: string; url: string; profile?: string }) {
  return withPluginMutationLock(path.join(getActiveTasksDir(), ".jira-intake", input.key), async () => {
    if (input.profile && input.profile !== jiraIntakeProfile()) return { profileChanged: true as const };
    // Worth a longer wait: missing a moved ticket here creates a second task for it.
    const existing = (await linkedTasksCurrent(8_000)).get(input.key)?.node;
    if (existing) return { task: existing.task, date: existing.date, created: false };
    const result = await captureDraftTask({ text: `${input.key} ${input.summary}`.slice(0, 500), links: [{ kind: "jira", id: input.key, label: input.key, href: input.url }] });
    return { task: result.task, date: result.date, created: true };
  });
}
