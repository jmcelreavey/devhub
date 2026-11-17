import fs from "node:fs/promises";
import path from "node:path";
import { VISION_OCR_SOURCE } from "./vision-ocr-source";
import { execExternal } from "../exec-external";
import { createFileContentStorage } from "../../../../../packages/shared/storage/file-content";
import { readNoteAssetBytes } from "../../../../../packages/shared/notes-assets/server";
import { searchDateBounds, type SearchDateRange } from "../../../../../packages/shared/search-date-range";
import { withPluginMutationLock, PluginBusyError } from "../plugins/lock";
import { NOTE_MEDIA_MAX_BYTES, noteMediaDir, readNoteMedia } from "./media-store";
import { screenshotSources, storedMediaSource, type ScreenshotSource } from "./media-sources";
import { emitCoreEvent } from "../../domains/events/core-events";

interface OcrRecord {
  version: 1;
  name: string;
  status: "ready" | "failed" | "unavailable";
  text: string;
  error?: string;
  indexedAt: string;
  modified?: number;
}
const globalStore = globalThis as typeof globalThis & { __devhubScreenshotOcr?: { queue: Map<string, ScreenshotSource>; running: boolean; active: string | null } };
const state = globalStore.__devhubScreenshotOcr ??= { queue: new Map<string, ScreenshotSource>(), running: false, active: null };
const queue = state.queue;
const indexDir = () => path.join(noteMediaDir(), ".ocr-v1");

async function recordFor(name: string): Promise<OcrRecord | null> {
  try { return JSON.parse(await fs.readFile(path.join(indexDir(), name + ".json"), "utf8")) as OcrRecord; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
}

export async function queueMediaOcr(name: string, retry = false): Promise<void> {
  const source = await storedMediaSource(name);
  if (source) await queueScreenshot(source, retry);
}

function currentRecord(record: OcrRecord | null, source: ScreenshotSource): boolean {
  return !!record && (!source.asset || record.modified === source.modified);
}

async function queueScreenshot(source: ScreenshotSource, retry = false): Promise<boolean> {
  if (queue.size >= 200 || queue.has(source.key) || state.active === source.key) return false;
  if (!retry && currentRecord(await recordFor(source.key), source)) return false;
  queue.set(source.key, source);
  emitCoreEvent("media");
  void drain();
  return true;
}

async function drain(): Promise<void> {
  if (state.running) return;
  state.running = true;
  try {
    for (const [name, source] of queue) {
      queue.delete(name);
      state.active = name;
      emitCoreEvent("media");
      try {
        await withPluginMutationLock(indexDir(), async () => {
          const storage = createFileContentStorage(noteMediaDir(), { fileMode: 0o600, dirMode: 0o700 });
          const save = async (file: string, content: string) => {
            const current = await storage.read(file);
            await storage.write(file, content, current?.revision ?? null);
          };
          const record: OcrRecord = { version: 1, name, status: "ready", text: "", indexedAt: new Date().toISOString(), modified: source.modified };
          try {
            const bytes = source.asset ? readNoteAssetBytes(source.asset.root, source.asset.path) : readNoteMedia(name);
            if (!bytes) throw new Error("Image is missing.");
            if (bytes.length > NOTE_MEDIA_MAX_BYTES) throw new Error("Image is too big for text recognition.");
            if (process.platform !== "darwin") {
              record.status = "unavailable";
              record.error = "Local OCR currently requires macOS with Swift command-line tools.";
            } else {
              const helper = path.join(indexDir(), "ocr.swift");
              await save(".ocr-v1/ocr.swift", VISION_OCR_SOURCE);
              const result = await execExternal("swift", [helper], {
                input: bytes, timeoutMs: 15_000, maxBuffer: 256_000, label: "notes-media:ocr",
              });
              record.text = result.stdout.trim().slice(0, 100_000);
            }
          } catch (error) {
            record.status = "failed";
            record.error = error instanceof Error ? error.message.slice(0, 300) : "Text recognition failed.";
          }
          await save(`.ocr-v1/${name}.json`, JSON.stringify(record));
        }, { waitMs: 100 });
      } catch (error) {
        // Another DevHub instance may be doing the same derived work.
        if (!(error instanceof PluginBusyError)) console.error("Screenshot indexing failed", error);
      }
    }
  } finally { state.running = false; state.active = null; emitCoreEvent("media"); }
}

function words(text: string): string[] {
  return text.normalize("NFKD").replace(/\p{M}/gu, "").toLocaleLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

function oneEditApart(left: string, right: string): boolean {
  if (left.length < 4 || /\d/.test(left) || Math.abs(left.length - right.length) > 1) return false;
  let index = 0;
  while (index < Math.min(left.length, right.length) && left[index] === right[index]) index++;
  if (left.length !== right.length) {
    const [longer, shorter] = left.length > right.length ? [left, right] : [right, left];
    return longer.slice(index + 1) === shorter.slice(index);
  }
  return left.slice(index + 1) === right.slice(index + 1) ||
    (left[index] === right[index + 1] && left[index + 1] === right[index] && left.slice(index + 2) === right.slice(index + 2));
}

function matchText(query: string[], text: string): number {
  if (!query.length) return 1;
  const tokens = words(text);
  if (tokens.join(" ").includes(query.join(" "))) return 3;
  if (query.every((term) => tokens.some((token) => token.includes(term)))) return 2;
  return query.every((term) => tokens.some((token) => token.includes(term) || oneEditApart(term, token))) ? 1 : 0;
}

export async function mediaOcrSearch(query: string, dates: SearchDateRange = {}) {
  const sources = await screenshotSources();
  const { since, before } = searchDateBounds(dates);
  const terms = words(query);
  const matches: Array<{ name: string; url: string; snippet: string; modified: number; score: number; source?: { title: string; href: string } }> = [];
  const noteScores = new Map<string, number>();
  let indexed = 0;
  let failed = 0;
  let unavailable = 0;
  for (const source of sources) {
    const record = await recordFor(source.key);
    const current = currentRecord(record, source) ? record : null;
    if (current?.status === "ready") indexed++;
    if (current?.status === "failed") failed++;
    if (current?.status === "unavailable") unavailable++;
    if ((since !== undefined && source.modified < since) || (before !== undefined && source.modified >= before)) continue;
    const text = [...new Set([...source.contexts.flatMap((context) => [context.title, context.caption, context.name]), current?.status === "ready" ? current.text : "", source.name])].filter(Boolean).join("\n");
    const imageScore = matchText(terms, text);
    const noteContext = !imageScore ? source.contexts.find((context) => {
      if (!noteScores.has(context.href)) noteScores.set(context.href, matchText(terms, context.text));
      return noteScores.get(context.href)! > 0;
    }) : undefined;
    const score = imageScore || (noteContext ? 0.5 : 0);
    if (!score) continue;
    const context = noteContext ?? source.contexts.find((item) => matchText(terms, `${item.title}\n${item.caption}\n${item.name}`)) ?? source.contexts[0];
    const snippetText = noteContext?.text ?? text;
    const offset = Math.max(0, snippetText.toLocaleLowerCase().indexOf(terms[0] ?? ""));
    matches.push({
      name: source.name, url: source.url, modified: source.modified, score,
      snippet: `${noteContext ? "Note mentions: " : ""}${snippetText.slice(Math.max(0, offset - 80), offset + 280)}`,
      source: context ? { title: context.title, href: context.href } : undefined,
    });
  }
  matches.sort((left, right) => right.score - left.score || right.modified - left.modified || left.url.localeCompare(right.url));
  return {
    total: sources.length, indexed, failed, unavailable,
    queued: queue.size + Number(state.running),
    matches: matches.slice(0, 50),
    truncated: matches.length > 50,
  };
}

export async function indexStoredMedia(): Promise<number> {
  const sources = await screenshotSources();
  let count = 0;
  for (const source of sources) {
    const record = await recordFor(source.key);
    if (record?.status === "ready" && currentRecord(record, source)) continue;
    if (await queueScreenshot(source, true)) count++;
    if (count >= 200) break;
  }
  return count;
}
