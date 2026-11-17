import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { noteMarkdownCodec } from "./note-codec.ts";
import { createFileContentStorage } from "../storage/file-content.ts";

/** Validate the entire vault before writing; revision checks reject concurrent edits. */
export async function migrateNotes(root: string, apply = false) {
  const storage = createFileContentStorage(root);
  const files: string[] = [];
  const walk = (directory: string) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      if (entry.name.startsWith(".") || ["assets", "node_modules", "diagrams"].includes(entry.name)) continue;
      const filename = path.join(directory, entry.name);
      if (entry.isDirectory()) walk(filename);
      else if (entry.isFile() && entry.name.endsWith(".json")) files.push(path.relative(root, filename));
    }
  };
  walk(root);
  const plan = [];
  for (const filename of files.sort()) {
    const source = await storage.read(filename);
    if (!source) throw new Error(`Note disappeared: ${filename}`);
    const blocks: unknown = JSON.parse(source.content.toString("utf8"));
    if (!Array.isArray(blocks)) throw new Error(`Not a block note: ${filename}`);
    const markdown = noteMarkdownCodec.serialize(blocks);
    if (!isDeepStrictEqual(blocks, noteMarkdownCodec.parse(markdown))) throw new Error(`Lossy conversion: ${filename}`);
    const target = filename.replace(/\.json$/, ".md");
    if (await storage.read(target)) throw new Error(`Destination already exists: ${target}`);
    plan.push({ source, target, markdown });
  }
  const report = {
    notes: plan.length,
    sourceBytes: plan.reduce((sum, item) => sum + item.source.size, 0),
    markdownBytes: plan.reduce((sum, item) => sum + Buffer.byteLength(item.markdown), 0),
    richBlocks: plan.reduce((sum, item) => sum + (item.markdown.match(/^```devhub-block$/gm)?.length ?? 0), 0),
    applied: apply,
  };
  if (!apply) return report;
  for (const { source, target, markdown } of plan) {
    const written = await storage.write(target, markdown, null);
    try {
      // Retain dates so migration does not make every note appear freshly edited.
      fs.utimesSync(path.join(root, target), new Date(source.modified), new Date(source.modified));
      await storage.delete(source.path, source.revision);
    } catch (error) {
      await storage.delete(target, written.revision);
      throw error;
    }
  }
  return report;
}
