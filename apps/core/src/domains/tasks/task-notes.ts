import fs from "node:fs";
import path from "node:path";
import { existingNoteFilePath } from "../../../../../packages/shared/vault/note-codec";
import { getActiveTasksDir, getNotesDir } from "../../lib/content/dirs";
import { readItems } from "./store";
import { resolveStoredTaskNotes } from "../../../../../packages/shared/task-note/resolve";
import type { Task } from "../../../../../packages/shared/tasks/types";
import { buildTaskNoteMarkdown } from "../../../../../packages/shared/task-note/index.ts";
import { textToBlocks } from "../../../../../packages/shared/markdown-convert/index.ts";
import { createFileContentStorage } from "../../../../../packages/shared/storage/file-content";
import { ContentConflictError } from "../../../../../packages/shared/storage/content";
import { readNoteContent, writeNoteContent } from "../../../../../packages/shared/vault/note-content";
import { emitCoreEvent } from "../events/core-events";

/** One cache per read operation, so a day's tasks can share their ancestry reads. */
export function createTaskNoteResolver() {
  const tasksDir = getActiveTasksDir();
  const notesDir = getNotesDir();
  return (task: Task, date: string) => resolveStoredTaskNotes(task, date, {
    readTask: (_sourceDate, id) => readItems(tasksDir).find((item) => item.id === id || item.legacyIds?.includes(id)),
    noteExists: (notePath) => fs.existsSync(path.join(notesDir, existingNoteFilePath(notesDir, notePath))),
  });
}

export function resolveTaskNotePath(task: Task, date: string): string {
  return createTaskNoteResolver()(task, date).notePath;
}

/** Create the task's linked note from the standard template unless it already exists. Returns the note path. */
export async function ensureTaskNote(task: Task, date: string): Promise<string> {
  const notePath = resolveTaskNotePath(task, date);
  const storage = createFileContentStorage(getNotesDir());
  if (await readNoteContent(storage, notePath)) return notePath;
  const markdown = buildTaskNoteMarkdown({ id: task.id, date, text: task.text, jiraKey: task.jiraKey, notePath, related: task.links });
  try {
    await writeNoteContent(storage, notePath, textToBlocks(markdown), null);
  } catch (error) {
    if (!(error instanceof ContentConflictError)) throw error;
  }
  emitCoreEvent("notes");
  return notePath;
}
