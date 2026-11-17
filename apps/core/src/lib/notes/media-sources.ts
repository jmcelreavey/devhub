import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { extractPlainTextFromBlockNote } from "../../../../../packages/shared/notes-search/extract";
import { NOTES_ASSETS_API_PREFIX, toNoteAssetApiUrl, toNoteAssetMarkdownPath } from "../../../../../packages/shared/notes-assets/markdown";
import { assertNoteAssetRelPath, resolveNoteAssetUnderRoot } from "../../../../../packages/shared/notes-assets/server";
import { NotesStorage } from "../../domains/storage/notes";
import { getNotesDir } from "../content/dirs";
import { isNoteMediaName, noteMediaDir, noteMediaUrl } from "./media-store";

export interface ScreenshotSource {
  key: string;
  name: string;
  url: string;
  modified: number;
  asset?: { root: string; path: string };
  contexts: Array<{ title: string; href: string; caption: string; name: string; text: string }>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export async function storedMediaSource(name: string): Promise<ScreenshotSource | null> {
  if (!isNoteMediaName(name)) return null;
  try {
    const stat = await fs.lstat(path.join(noteMediaDir(), name));
    if (!stat.isFile() || stat.isSymbolicLink()) return null;
    return { key: name, name, url: noteMediaUrl(name), modified: stat.mtimeMs, contexts: [] };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/** Only local images referenced by notes join the pasted-image store. */
export async function screenshotSources(): Promise<ScreenshotSource[]> {
  const sources = new Map<string, ScreenshotSource>();
  const names = await fs.readdir(noteMediaDir()).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  for (const name of names) {
    const source = await storedMediaSource(name);
    if (source) sources.set(source.url, source);
  }

  const storage = new NotesStorage(getNotesDir());
  for (const notePath of storage.getAllNoteFiles()) {
    let content: unknown;
    try {
      content = storage.read(notePath)?.content;
      if (!content) continue;
    } catch (error) {
      if (error instanceof SyntaxError) {
        console.error("Screenshot search skipped malformed note", notePath);
        continue;
      }
      throw error;
    }
    if (!Array.isArray(content)) continue;
    const blocks = content.filter(isRecord);
    const heading = blocks.find((block) => block.type === "heading");
    const title = heading ? extractPlainTextFromBlockNote([heading]).split("\n")[0] : path.basename(notePath).replace(/\.(?:json|md)$/, "");
    const text = extractPlainTextFromBlockNote(blocks.filter((block) => block.type !== "codeBlock"));
    const href = `/notes/${notePath.replace(/\.(?:json|md)$/, "").split(path.sep).map(encodeURIComponent).join("/")}`;

    const collect = async (items: unknown[]): Promise<void> => {
      for (const block of items) {
        if (!isRecord(block)) continue;
        if (block.type === "image" && isRecord(block.props) && typeof block.props.url === "string") {
          const url = block.props.url;
          let source = sources.get(url);
          if (!source && url.startsWith(NOTES_ASSETS_API_PREFIX)) {
            let assetPath: string;
            let fullPath: string;
            try {
              assetPath = assertNoteAssetRelPath(toNoteAssetMarkdownPath(url));
              fullPath = resolveNoteAssetUnderRoot(storage.root, assetPath);
            } catch {
              // Invalid note content must never expand the filesystem search scope.
              continue;
            }
            if (!/\.(png|jpe?g|gif|webp)$/i.test(assetPath)) continue;
            const stat = await fs.stat(fullPath).catch((error: NodeJS.ErrnoException) => {
              if (error.code === "ENOENT") return null;
              throw error;
            });
            if (!stat?.isFile()) continue;
            const assetUrl = toNoteAssetApiUrl(assetPath);
            source = sources.get(assetUrl);
            if (!source) {
              source = {
                key: `asset-${createHash("sha256").update(`${storage.root}\0${assetPath}`).digest("hex")}`,
                name: path.basename(assetPath), url: assetUrl, modified: stat.mtimeMs,
                asset: { root: storage.root, path: assetPath }, contexts: [],
              };
              sources.set(assetUrl, source);
            }
          }
          if (source) source.contexts.push({
            title, href, text,
            caption: typeof block.props.caption === "string" ? block.props.caption : "",
            name: typeof block.props.name === "string" ? block.props.name : "",
          });
        }
        if (Array.isArray(block.children)) await collect(block.children);
      }
    };
    await collect(blocks);
  }
  return [...sources.values()];
}
