import { ContentConflictError, type ContentStorage } from "../storage/content.ts";
import { noteFilePath, noteMarkdownCodec } from "./note-codec.ts";

export async function readNoteContent(storage: ContentStorage, path: string) {
  const target = noteFilePath(path);
  const file = await storage.read(target) ?? await storage.read(target.replace(/\.md$/, ".json"));
  return file ? { ...file, content: noteMarkdownCodec.parse(file.content.toString("utf8"), file.path) } : null;
}

export async function writeNoteContent(storage: ContentStorage, path: string, content: unknown, revision: string | null) {
  const existing = await readNoteContent(storage, path);
  const target = existing?.path ?? noteFilePath(path);
  return storage.write(target, noteMarkdownCodec.serialize(content, target), revision);
}

/**
 * Append blocks to a note, creating it when missing.
 * With `expectedRevision` (null = must not exist yet) the append is conditional and never retried;
 * without it, one retry absorbs a concurrent write.
 */
export async function appendNoteContent(storage: ContentStorage, path: string, blocks: unknown[], expectedRevision?: string | null) {
  for (let attempt = 0; ; attempt++) {
    const existing = await readNoteContent(storage, path);
    if (expectedRevision !== undefined && (existing?.revision ?? null) !== expectedRevision) throw new ContentConflictError(path);
    const combined = existing ? [...(Array.isArray(existing.content) ? existing.content : [existing.content]), ...blocks] : blocks;
    try {
      const file = await writeNoteContent(storage, path, combined, existing?.revision ?? null);
      return { file, existed: Boolean(existing) };
    } catch (error) {
      if (!(error instanceof ContentConflictError) || expectedRevision !== undefined || attempt >= 1) throw error;
    }
  }
}
