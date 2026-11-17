/**
 * Server-side inputs for the implement-ready checklist.
 * Reuses the same task/note/repo neighbourhood as GET /api/tasks/implement/plan.
 */
import fs from "node:fs";
import path from "node:path";
import { getNotesDir } from "../../lib/content/dirs";
import { blocksToText } from "../../../../../packages/shared/ui-lib/markdown-convert";
import { adfToPlainText } from "../../lib/jira/adf";
import { getResolvedJiraEnv, authHeader, apiBase } from "../../lib/jira/env";

export { adfToPlainText };
import { resolveTaskNotePath } from "./task-notes";
import { readSourceContextIfPresent } from "./source-context";
import { readTaskNoteWithMigration } from "../../../../../packages/shared/task-note/sections";
import { existingNoteFilePath, parseNoteFile } from "../../../../../packages/shared/vault/note-codec";
import { currentTaskNode, loadTaskIndex, taskLineageIds, type TaskNode } from "./task-index";
export { resolveTaskNotePath } from "./task-notes";
import { isTaskOpen, type Task } from "../../../../../packages/shared/tasks/types";
import {
  evaluateImplementReady,
  taskTextHasPrerequisiteTag,
  type ImplementReadyResult,
  type OpenPrerequisiteBlocker,
} from "./implement-ready";

/** The note's file on disk: Markdown since notes moved to .md, legacy .json otherwise. Null outside the notes dir. */
function noteFilePath(relPath: string): string | null {
  const root = path.resolve(getNotesDir());
  const full = path.resolve(root, existingNoteFilePath(root, relPath));
  return full === root || full.startsWith(root + path.sep) ? full : null;
}

/** The note's blocks from either format, or null when it is missing or unreadable. */
function readNoteBlocks(relPath: string): unknown[] | null {
  const full = noteFilePath(relPath);
  if (!full || !fs.existsSync(full)) return null;
  try {
    const parsed = parseNoteFile(fs.readFileSync(full, "utf8"), full);
    const blocks = Array.isArray(parsed) ? parsed : (parsed as { content?: unknown })?.content;
    return Array.isArray(blocks) ? blocks : null;
  } catch {
    return null;
  }
}

/** Task note body as round-trip markdown, or null when missing. */
export function readTaskNoteMarkdown(notePath: string): string | null {
  const blocks = readNoteBlocks(notePath);
  return blocks ? blocksToText(blocks) : null;
}

/** Best-effort Jira description text; null when unconfigured / missing / error. */
export async function fetchJiraDescriptionText(key: string, signal?: AbortSignal): Promise<string | null> {
  const j = getResolvedJiraEnv();
  if (!j) return null;
  try {
    const res = await fetch(`${apiBase(j)}/issue/${encodeURIComponent(key)}?fields=description`, {
      signal,
      headers: {
        Authorization: authHeader(j),
        Accept: "application/json",
      },
      cache: "no-store",
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { fields?: { description?: unknown } };
    const text = adfToPlainText(data.fields?.description ?? null).trim();
    return text || null;
  } catch {
    return null;
  }
}

/**
 * Open tasks tagged #prerequisite / #prereq / #blocker that either this task
 * links to, or that link back to this task.
 */
export function collectOpenPrerequisiteBlockers(
  taskId: string,
  links: Task["links"] | undefined,
): OpenPrerequisiteBlocker[] {
  const index = loadTaskIndex();
  const aliases = taskLineageIds(index, taskId);
  const out = new Map<string, OpenPrerequisiteBlocker>();

  const consider = (node: TaskNode | undefined) => {
    if (!node) return;
    if (aliases.has(node.task.id)) return;
    if (node.task.movedAt) return;
    if (!isTaskOpen(node.task)) return;
    if (!taskTextHasPrerequisiteTag(node.task.text)) return;
    out.set(node.task.id, {
      id: node.task.id,
      text: node.task.text,
      date: node.date,
    });
  };

  for (const link of links ?? []) {
    if (link.kind !== "task") continue;
    consider(currentTaskNode(index, link.id) ?? undefined);
  }

  for (const candidate of index.byId.values()) {
    const node = currentTaskNode(index, candidate.task.id);
    if (!node) continue;
    if (node.task.movedAt) continue;
    const pointsHere = node.task.links?.some((l) => l.kind === "task" && aliases.has(l.id));
    if (!pointsHere) continue;
    consider(node);
  }

  return [...out.values()];
}

interface ImplementReadyOptions {
    selectedRepoId?: string | null;
    hubRepoId?: string | null;
    hardBlock: boolean;
    requirePlanSection?: boolean;
    resolvedPrerequisiteIds?: string[];
}
/** A read-only local projection also used by batch UI/MCP; it never fetches Jira per item. */
export function readTaskImplementReady(task: Task, date: string, opts: ImplementReadyOptions, jiraDescriptionText: string | null = null): ImplementReadyResult & { notePath: string; noteExists: boolean; repoIds: string[] } {
  const notePath = resolveTaskNotePath(task, date);
  const repoIds = (task.links ?? []).filter((l) => l.kind === "repo").map((l) => l.id);
  const noteMarkdown = readTaskNoteMarkdown(notePath);
  const blocks = readNoteBlocks(notePath);
  const questions = blocks ? readTaskNoteWithMigration(blocks).questions : [];
  const result = evaluateImplementReady({
    noteMarkdown,
    questions,
    jiraDescriptionText,
    hasJiraKey: Boolean(task.jiraKey),
    repoIds,
    selectedRepoId: opts.selectedRepoId ?? null,
    hubRepoId: opts.hubRepoId ?? null,
    openPrerequisiteBlockers: collectOpenPrerequisiteBlockers(task.id, task.links).filter((item) => !opts.resolvedPrerequisiteIds?.includes(item.id)),
    hardBlock: opts.hardBlock,
    requirePlanSection: opts.requirePlanSection,
    notePath,
    taskDate: date,
  });
  const context = readSourceContextIfPresent(task.id);
  if (context?.snapshot) {
    const sourceReady = !context.stale && !context.snapshot.source.truncated;
    result.items.push({ id: "source-context", ok: sourceReady, label: "Jira source context reviewed",
      detail: context.snapshot.source.truncated ? "Full required Jira context is missing. Refresh it before acknowledgement." : context.stale ? "The source or edited brief changed since the last context review." : "The reviewed source and brief revisions still match.",
      fixHref: `/storyboard?task=${encodeURIComponent(task.id)}`, fixLabel: "Review source context" });
    if (!sourceReady) { result.ok = false; result.blocked = opts.hardBlock; result.warn = !opts.hardBlock; }
  }
  return { ...result, notePath, noteExists: noteMarkdown !== null, repoIds };
}

/** Gather everything the launch checklist reads and evaluate through the same canonical owner. */
export async function checkTaskImplementReady(task: Task, date: string, opts: ImplementReadyOptions) {
  const source = readSourceContextIfPresent(task.id)?.snapshot?.source;
  const description = source && !source.truncated ? source.description : task.jiraKey ? await fetchJiraDescriptionText(task.jiraKey) : null;
  return readTaskImplementReady(task, date, opts, description);
}
