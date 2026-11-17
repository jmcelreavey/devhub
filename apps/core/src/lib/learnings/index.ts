import fs from "node:fs";
import path from "node:path";
import { existingNoteFilePath, isNoteFile, parseNoteFile } from "../../../../../packages/shared/vault/note-codec";
import { blocksToText } from "../../../../../packages/shared/ui-lib/markdown-convert";
import type { LearningDetail, LearningEntry } from "./types";
import { resolveVaultPath } from "../../../../../packages/shared/vault/vault-storage";

export type { LearningDetail, LearningEntry } from "./types";

function blocksToMarkdown(blocks: unknown): string {
  return blocksToText(Array.isArray(blocks) ? blocks : [blocks]);
}

function titleFromText(text: string, category: string): string {
  const first = text.split("\n")[0];
  return first?.replace(/^#+\s*/, "") || category.split("/").pop() || category;
}

function buildPreview(text: string): string {
  const bodyLines = text
    .split("\n")
    .slice(1)
    .filter((line) => line.trim() && !/^#+\s/.test(line));
  return bodyLines.slice(0, 3).join("\n").slice(0, 200);
}

function parseLearningFile(filePath: string, category: string): LearningEntry | null {
  try {
    const raw = fs.readFileSync(filePath, "utf-8");
    const blocks = parseNoteFile(raw, filePath);
    const stat = fs.statSync(filePath);
    const text = blocksToMarkdown(blocks);
    const lines = text.split("\n");
    return {
      category,
      title: titleFromText(text, category),
      size: stat.size,
      modified: stat.mtimeMs,
      lineCount: lines.length,
      preview: buildPreview(text),
    };
  } catch {
    return null;
  }
}

function walkLearningsJson(dir: string, baseDir: string, entries: LearningEntry[]): void {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || entry.name === "archive") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkLearningsJson(full, baseDir, entries);
      continue;
    }
    if (!entry.isFile() || !isNoteFile(entry.name)) continue;
    const rel = path.relative(baseDir, full).replace(/\\/g, "/");
    const category = rel.replace(/\.(?:json|md)$/, "");
    const parsed = parseLearningFile(full, category);
    if (parsed) entries.push(parsed);
  }
}

export function listLearningEntries(learningsDir: string): LearningEntry[] {
  try {
    if (fs.lstatSync(learningsDir).isSymbolicLink()) throw new Error("Learnings directory is a symlink");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const entries: LearningEntry[] = [];
  walkLearningsJson(learningsDir, learningsDir, entries);
  return entries.sort((a, b) => b.modified - a.modified);
}

export function readLearningDetail(learningsDir: string, category: string): LearningDetail | null {
  if (category.includes("..") || path.isAbsolute(category)) return null;
  const filePath = path.join(learningsDir, existingNoteFilePath(learningsDir, category));

  try {
    const root = path.dirname(learningsDir);
    const confined = resolveVaultPath(root, path.relative(root, filePath));
    const raw = fs.readFileSync(confined, "utf-8");
    const blocks = parseNoteFile(raw, filePath);
    const stat = fs.statSync(confined);
    const content = blocksToMarkdown(blocks);
    const lines = content.split("\n");
    return {
      category,
      title: titleFromText(content, category),
      content,
      size: stat.size,
      modified: stat.mtimeMs,
      lineCount: lines.length,
      preview: buildPreview(content),
    };
  } catch {
    return null;
  }
}
