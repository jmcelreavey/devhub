import { isDeepStrictEqual } from "node:util";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { blocksToText, textToBlocks } from "../markdown-convert/index.ts";
import type { VaultCodec } from "./vault-codec.ts";

interface BlockMetadata {
  id?: string;
  props?: Record<string, unknown>;
  omitProps?: string[];
  emptyContent?: boolean;
  plainLinks?: boolean;
  children?: BlockMetadata[];
}

const MARKER = "<!-- devhub:block ";
const RAW_BLOCK = "```devhub-block\n";

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid note block");
  return value as Record<string, unknown>;
}

function metadata(source: Record<string, unknown>, parsed: Record<string, unknown>): BlockMetadata {
  const result: BlockMetadata = {};
  if (typeof source.id === "string") result.id = source.id;
  const props = (source.props ?? {}) as Record<string, unknown>;
  const defaults = (parsed.props ?? {}) as Record<string, unknown>;
  const extra = Object.fromEntries(Object.entries(props).filter(([key, value]) => !isDeepStrictEqual(value, defaults[key])));
  if (Object.keys(extra).length) result.props = extra;
  const omitted = Object.keys(defaults).filter((key) => !(key in props));
  if (omitted.length) result.omitProps = omitted;
  if (Array.isArray(source.content) && source.content.length === 0) result.emptyContent = true;
  const links: Record<string, unknown>[] = [];
  const visit = (value: unknown) => {
    if (Array.isArray(value)) value.forEach(visit);
    else if (value && typeof value === "object") {
      const node = record(value);
      if (node.type === "link") links.push(node);
      if (node.content) visit(node.content);
    }
  };
  visit(source.content);
  if (links.length && links.every((link) => !("styles" in link))) result.plainLinks = true;
  if (Array.isArray(source.children) && source.children.length) {
    const children = Array.isArray(parsed.children) ? parsed.children : [];
    result.children = source.children.map((child, index) => metadata(record(child), record(children[index] ?? {})));
  }
  return result;
}

function restore(block: Record<string, unknown>, meta: BlockMetadata): Record<string, unknown> {
  if (meta.id) block.id = meta.id;
  if (meta.props || meta.omitProps) {
    const props = { ...(block.props as Record<string, unknown>), ...meta.props };
    for (const key of meta.omitProps ?? []) delete props[key];
    block.props = props;
  }
  if (meta.emptyContent && Array.isArray(block.content) && block.content.every((part) => record(part).text === "")) block.content = [];
  if (meta.plainLinks) {
    const visit = (value: unknown) => {
      if (Array.isArray(value)) value.forEach(visit);
      else if (value && typeof value === "object") {
        const node = record(value);
        if (node.type === "link" && isDeepStrictEqual(node.styles, {})) delete node.styles;
        if (node.content) visit(node.content);
      }
    };
    visit(block.content);
  }
  if (meta.children && Array.isArray(block.children)) {
    block.children = block.children.map((child, index) => meta.children?.[index] ? restore(record(child), meta.children[index]) : child);
  }
  return block;
}

function serializeBlock(value: unknown): string {
  const block = record(value);
  const markdown = blocksToText([block]);
  const parsed = textToBlocks(markdown);
  if (parsed.length === 1 && !markdown.includes(MARKER) && !markdown.startsWith(RAW_BLOCK)) {
    const meta = metadata(block, record(parsed[0]));
    if (isDeepStrictEqual(block, restore(record(parsed[0]), meta))) {
      // Comments retain editor identity and presentation without hiding the prose.
      return `${MARKER}${JSON.stringify(meta).replace(/</g, "\\u003c")} -->\n${markdown}`;
    }
  }
  // An explicit escape hatch for rich blocks is safer than a lossy conversion.
  return `${RAW_BLOCK}${JSON.stringify(block, null, 2)}\n\`\`\``;
}

export function parseNoteMarkdown(raw: string): unknown[] {
  const blocks: unknown[] = [];
  const lines = raw.replace(/\r\n/g, "\n").split("\n");
  let pending: string[] = [];
  let meta: BlockMetadata | undefined;
  let fence: string | undefined;
  const flush = () => {
    const body = pending.join("\n").replace(/\n+$/, "");
    if (body || meta) {
      const parsed = textToBlocks(body);
      const assignIds = (items: unknown[], prefix: string) => {
        items.forEach((value, index) => {
          const block = record(value);
          block.id = createHash("sha256").update(`${prefix}:${index}`).digest("hex").slice(0, 32);
          if (Array.isArray(block.children)) assignIds(block.children, String(block.id));
        });
      };
      assignIds(parsed, `${blocks.length}:${body}`);
      if (meta && parsed.length) parsed[0] = restore(record(parsed[0]), meta);
      blocks.push(...parsed);
    }
    pending = [];
    meta = undefined;
  };
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    if (!fence && line === RAW_BLOCK.trimEnd()) {
      flush();
      const json: string[] = [];
      while (++index < lines.length && lines[index] !== "```") json.push(lines[index]);
      if (index === lines.length) throw new Error("Unclosed devhub-block fence");
      blocks.push(record(JSON.parse(json.join("\n"))));
      continue;
    }
    if (!fence && line.startsWith(MARKER)) {
      flush();
      if (!line.endsWith(" -->")) throw new Error("Invalid note block metadata");
      meta = record(JSON.parse(line.slice(MARKER.length, -4))) as BlockMetadata;
      continue;
    }
    const opening = /^(`{3,}|~{3,})/.exec(line);
    if (!fence && opening) fence = opening[1];
    else if (fence && line.trim().length >= fence.length && line.trim().split("").every((char) => char === fence![0])) fence = undefined;
    pending.push(line);
  }
  flush();
  return blocks;
}

export const noteMarkdownCodec: VaultCodec = {
  extension: ".md",
  extensionForPath: (filename) => filename.replace(/\\/g, "/").startsWith("diagrams/") ? ".json" : ".md",
  legacyExtensions: [".json"],
  parse: (raw, filename) => filename?.endsWith(".json") ? JSON.parse(raw) : parseNoteMarkdown(raw),
  serialize(content: unknown, filename?: string): string {
    if (filename?.endsWith(".json")) return JSON.stringify(content, null, 2);
    const blocks = typeof content === "string" ? textToBlocks(content) : content;
    if (!Array.isArray(blocks)) throw new Error("Note content must be an array of blocks or Markdown");
    return blocks.length ? `${blocks.map(serializeBlock).join("\n\n")}\n` : "";
  },
};

/** Legacy paths remain valid links after the file migration. */
export function noteFilePath(value: string): string {
  return value.replace(/\.(?:json|md)$/i, "") + ".md";
}

export function existingNoteFilePath(root: string, value: string): string {
  const markdown = noteFilePath(value);
  if (fs.existsSync(path.join(root, markdown))) return markdown;
  const legacy = markdown.replace(/\.md$/, ".json");
  return fs.existsSync(path.join(root, legacy)) ? legacy : markdown;
}

export function parseNoteFile(raw: string, filename: string): unknown {
  return filename.endsWith(".json") ? JSON.parse(raw) : parseNoteMarkdown(raw);
}

export function isNoteFile(filename: string): boolean {
  return /\.(?:json|md)$/i.test(filename);
}
