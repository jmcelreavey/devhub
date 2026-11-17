import {
  imageMarkdownLine,
  isVideoMediaPath,
  parseImageMarkdownLine,
  toNoteAssetApiUrl,
  toNoteAssetMarkdownPath,
} from "../notes-assets/markdown.ts";

import { randomUUID } from "../random-uuid.ts";

/** Mermaid diagram keywords agents sometimes use as the fence language. */
const MERMAID_DIAGRAM_TYPES = new Set([
  "sequencediagram",
  "flowchart",
  "graph",
  "classdiagram",
  "statediagram",
  "statediagram-v2",
  "erdiagram",
  "journey",
  "gantt",
  "pie",
  "gitgraph",
  "mindmap",
  "timeline",
  "quadrantchart",
  "requirementdiagram",
  "zenuml",
  "c4context",
  "c4container",
  "c4component",
  "c4dynamic",
  "c4deployment",
  "sankey-beta",
  "xychart-beta",
  "block-beta",
  "packet-beta",
  "architecture-beta",
  "kanban",
  "radar-beta",
]);

/**
 * Notes and Cursor only render a ```mermaid fence. A fence whose language is
 * the diagram type (`sequenceDiagram`, `flowchart TD`) is the same diagram
 * with the keyword stripped into the info string — put it back.
 * Returns null when the fence is ordinary code.
 */
export function mermaidSourceFromFence(lang: string, body: string): string | null {
  const trimmed = lang.trim();
  const lower = trimmed.toLowerCase();
  if (lower === "mermaid") return body;
  const headerWord = lower.split(/\s+/)[0] ?? "";
  if (!MERMAID_DIAGRAM_TYPES.has(headerWord)) return null;
  const firstLine = body.trimStart().split("\n", 1)[0]?.trim().toLowerCase() ?? "";
  if (firstLine === lower || firstLine === headerWord || firstLine.startsWith(`${headerWord} `)) {
    return body;
  }
  return body.length > 0 ? `${trimmed}\n${body}` : trimmed;
}

/** A fence one backtick longer than any run inside the body, so the body cannot close it early. */
function fenceFor(body: string): string {
  const longest = Math.max(0, ...(body.match(/`+/g) ?? []).map((run) => run.length));
  return "`".repeat(Math.max(3, longest + 1));
}

function fenceLines(lang: string, body: string): string[] {
  const mermaidCode = mermaidSourceFromFence(lang, body);
  if (mermaidCode !== null) {
    const fence = fenceFor(mermaidCode);
    return [fence + "mermaid", mermaidCode, fence];
  }
  const fence = fenceFor(body);
  return [fence + lang, body, fence];
}

export interface BlocksToTextOptions {
  /**
   * GitHub-friendly markdown for gists / external publish.
   * Toggles become <details>/<summary>; DevHub ::directives are humanized or dropped.
   * Bold/italic/strike/code survive. textColor uses KaTeX $\color{…}$ (renders in gist /
   * README preview; HTML span/font color is stripped by GitHub).
   */
  portable?: boolean;
}

/** Serialize BlockNote blocks to DevHub round-trip markdown (or portable GitHub markdown). */
export function blocksToText(blocks: unknown[], options: BlocksToTextOptions = {}): string {
  if (options.portable === true) {
    return serializePortableBlocks(blocks);
  }
  return serializeRoundTripBlocks(blocks);
}

/** DevHub round-trip markdown (::toggle, ::task-ref, etc.). */
function serializeRoundTripBlocks(blocks: unknown[]): string {
  const lines: string[] = [];
  for (const block of blocks) {
    const b = block as Record<string, unknown>;
    const props = b.props as Record<string, unknown> | undefined;

    if (b.type === "sharedChecklist") {
      const masterListId = typeof props?.masterListId === "string" ? props.masterListId.trim() : "";
      const entriesJson =
        typeof props?.entriesJson === "string" ? props.entriesJson.trim() : "[]";
      lines.push(
        masterListId
          ? `::shared-checklist ${masterListId} ${entriesJson}`
          : `::shared-checklist []`,
      );
    } else if (b.type === "taskRef") {
      const taskId = typeof props?.taskId === "string" ? props.taskId.trim() : "";
      const date = typeof props?.date === "string" ? props.date.trim() : "";
      const label = typeof props?.label === "string" ? props.label.trim() : "";
      lines.push(`::task-ref ${taskId} ${date} ${label}`.trimEnd());
    } else if (b.type === "diagramEmbed") {
      const path = typeof props?.path === "string" ? props.path.trim() : "";
      lines.push(`::diagram ${path}`.trimEnd());
    } else if (b.type === "collection") {
      const collectionId = typeof props?.collectionId === "string" ? props.collectionId.trim() : "";
      lines.push(collectionId ? `::collection ${collectionId}` : "::collection");
    } else if (b.type === "mermaid") {
      const code = typeof props?.code === "string" ? props.code : "";
      lines.push(...fenceLines("mermaid", code));
    } else if (b.type === "codeBlock") {
      const lang = (props?.language as string) || "";
      lines.push(...fenceLines(lang, extractPlainText(b.content as Record<string, unknown>[] | undefined)));
    } else if (b.type === "table") {
      lines.push(tableBlockToText(b));
    } else if (b.type === "divider") {
      lines.push("---");
    } else if (b.type === "image" || b.type === "video") {
      const caption = typeof props?.caption === "string" ? props.caption : "";
      const url = typeof props?.url === "string" ? props.url : "";
      lines.push(imageMarkdownLine(caption, toNoteAssetMarkdownPath(url)));
    } else if (b.type === "toggleListItem") {
      const summaryText = extractInline(b.content as Record<string, unknown>[] | undefined);
      const childMd =
        Array.isArray(b.children) && (b.children as unknown[]).length > 0
          ? serializeRoundTripBlocks(b.children as unknown[])
          : "";
      lines.push(`::toggle ${summaryText}`);
      if (childMd) lines.push(childMd);
      lines.push("::end-toggle");
      continue;
    } else {
      const prefix = blockPrefix(b.type as string, props);
      const inline = extractInline(b.content as Record<string, unknown>[] | undefined);
      // A newline inside a block is a hard break; a bare one would start a new block.
      lines.push(prefix + escapeBlockStart(b.type as string, inline).replace(/\n/g, "\\\n"));
    }

    if (Array.isArray(b.children) && (b.children as unknown[]).length > 0) {
      const childText = serializeRoundTripBlocks(b.children as unknown[]);
      for (const line of childText.split("\n")) {
        lines.push("  " + line);
      }
    }
  }
  return lines.join("\n");
}

/**
 * GitHub-friendly publish markdown.
 *
 * Structural, not inferential: every block maps to one markdown construct based
 * on its *type*, never on the shape of its text or on what surrounds it. An
 * earlier version guessed intent — paragraphs inside a toggle became bullets, a
 * paragraph starting with "(" changed how the following paragraphs serialized —
 * which produced sensible output for the one note it was written against and
 * arbitrary output for everything else.
 *
 * The single semantic lift kept is: a paragraph whose text is *entirely* italic
 * renders as a blockquote. That rule is uniform (same result wherever the
 * paragraph appears) and reversible by removing the italics, so it stays
 * predictable. Want a bullet? Use a bullet. Want a quote? Italicise the line.
 */
function serializePortableBlocks(blocks: unknown[]): string {
  const chunks: string[] = [];

  const push = (chunk: string) => {
    if (!chunk) return;
    if (chunks.length > 0) chunks.push("");
    chunks.push(chunk);
  };

  let i = 0;
  while (i < blocks.length) {
    const b = blocks[i] as Record<string, unknown>;
    const type = b.type as string;
    const props = b.props as Record<string, unknown> | undefined;
    const content = b.content as Record<string, unknown>[] | undefined;

    if (type === "sharedChecklist" || type === "collection") {
      push("*(shared checklist)*");
      i++;
      continue;
    }
    if (type === "taskRef") {
      const label = typeof props?.label === "string" ? props.label.trim() : "";
      if (label) push(`*Task: ${label}*`);
      i++;
      continue;
    }
    if (type === "diagramEmbed") {
      const path = typeof props?.path === "string" ? props.path.trim() : "";
      if (path) push(`*(diagram: ${path})*`);
      i++;
      continue;
    }
    if (type === "mermaid") {
      const code = typeof props?.code === "string" ? props.code : "";
      push("```mermaid\n" + code + "\n```");
      i++;
      continue;
    }
    if (type === "codeBlock") {
      const lang = (props?.language as string) || "";
      const inline = extractInline(content);
      push(fenceLines(lang, inline).join("\n"));
      i++;
      continue;
    }
    if (type === "table") {
      push(tableBlockToText(b, { portable: true }));
      i++;
      continue;
    }
    if (type === "divider") {
      push("---");
      i++;
      continue;
    }
    if (type === "image" || type === "video") {
      const caption = typeof props?.caption === "string" ? props.caption : "";
      const url = typeof props?.url === "string" ? props.url : "";
      push(imageMarkdownLine(caption, toNoteAssetMarkdownPath(url)));
      i++;
      continue;
    }
    if (type === "toggleListItem") {
      const summaryText = extractInline(content, portableInlineOpts(props));
      const summary = summaryText.trim() || "Details";
      const childMd =
        Array.isArray(b.children) && (b.children as unknown[]).length > 0
          ? serializePortableBlocks(b.children as unknown[])
          : "";
      const parts = ["<details>", `<summary>${escapeHtmlText(summary)}</summary>`, ""];
      if (childMd) parts.push(childMd, "");
      parts.push("</details>");
      push(parts.join("\n"));
      i++;
      continue;
    }

    if (type === "bulletListItem" || type === "numberedListItem" || type === "checkListItem") {
      const listLines: string[] = [];
      while (i < blocks.length) {
        const item = blocks[i] as Record<string, unknown>;
        const itemType = item.type as string;
        if (
          itemType !== "bulletListItem" &&
          itemType !== "numberedListItem" &&
          itemType !== "checkListItem"
        ) {
          break;
        }
        const itemProps = item.props as Record<string, unknown> | undefined;
        const itemContent = item.content as Record<string, unknown>[] | undefined;
        listLines.push(
          blockPrefix(itemType, itemProps) + extractInline(itemContent, portableInlineOpts(itemProps)),
        );
        if (Array.isArray(item.children) && (item.children as unknown[]).length > 0) {
          const childText = serializePortableBlocks(item.children as unknown[]);
          for (const line of childText.split("\n")) {
            listLines.push(line === "" ? "" : "  " + line);
          }
        }
        i++;
      }
      push(listLines.join("\n"));
      continue;
    }

    if (type === "heading") {
      push(blockPrefix(type, props) + extractInline(content, portableInlineOpts(props)));
      i++;
      continue;
    }

    if (type === "paragraph") {
      const inline = extractInline(content, portableInlineOpts(props));
      if (!inline.trim()) {
        i++;
        continue;
      }
      push(isWhollyItalicContent(content) ? `> ${inline}` : inline);
      i++;
      appendChildChunks(b, push);
      continue;
    }

    const inline = extractInline(content, portableInlineOpts(props));
    if (inline.trim()) push(inline);
    i++;
    appendChildChunks(b, push);
  }

  return chunks.join("\n");
}

/**
 * Children of a non-list block become following siblings rather than indented
 * text. Indenting them would be worse than losing the nesting: two spaces does
 * nothing to a paragraph in CommonMark and four turns it into a code block.
 */
function appendChildChunks(block: Record<string, unknown>, push: (chunk: string) => void): void {
  const children = block.children;
  if (!Array.isArray(children) || children.length === 0) return;
  push(serializePortableBlocks(children as unknown[]));
}

function isWhollyItalicContent(content: Record<string, unknown>[] | undefined): boolean {
  return isWhollyStyled(content, "italic");
}

function isWhollyStyled(
  content: Record<string, unknown>[] | undefined,
  style: "italic" | "bold",
): boolean {
  if (!content || content.length === 0) return false;
  let sawText = false;
  for (const inline of content) {
    if (inline.type === "link") {
      if (!isWhollyStyled(inline.content as Record<string, unknown>[] | undefined, style)) {
        return false;
      }
      const plain = extractPlainText(inline.content as Record<string, unknown>[] | undefined);
      if (plain.trim()) sawText = true;
      continue;
    }
    const text = (inline.text as string) || "";
    if (!text.trim()) continue;
    sawText = true;
    const styles = inline.styles as Record<string, unknown> | undefined;
    if (!styles?.[style]) return false;
  }
  return sawText;
}

function extractPlainText(content: Record<string, unknown>[] | undefined): string {
  if (!content) return "";
  return content
    .map((inline) => {
      if (inline.type === "link") {
        return extractPlainText(inline.content as Record<string, unknown>[] | undefined);
      }
      return (inline.text as string) || "";
    })
    .join("");
}

/** Publish-oriented markdown (gists, external share). Same as blocksToText({ portable: true }). */
export function blocksToPortableMarkdown(blocks: unknown[]): string {
  return blocksToText(blocks, { portable: true });
}

function escapeHtmlText(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/** BlockNote default text colors → hex (from @blocknote/core COLORS_DEFAULT). */
const BLOCKNOTE_TEXT_COLOR_HEX: Record<string, string> = {
  gray: "#9b9a97",
  brown: "#64473a",
  red: "#e03e3e",
  orange: "#d9730d",
  yellow: "#dfab01",
  green: "#4d6461",
  blue: "#0b6e99",
  purple: "#6940a5",
  pink: "#ad1a72",
};

interface ExtractInlineOptions {
  /** Emit KaTeX $\color{…}$ for textColor (gist/README safe; not for DevHub round-trip). */
  portable?: boolean;
  /** Block-level props.textColor applied when inline styles omit a color. */
  blockTextColor?: string;
  /** Inside a link label, where a bare bracket would end the label. */
  inLinkLabel?: boolean;
}

function portableInlineOpts(props?: Record<string, unknown>): ExtractInlineOptions {
  const blockTextColor = typeof props?.textColor === "string" ? props.textColor : undefined;
  return { portable: true, blockTextColor };
}

function resolvePortableTextColor(name: unknown): string | null {
  if (typeof name !== "string") return null;
  const key = name.trim();
  if (!key || key.toLowerCase() === "default") return null;
  if (/^#[0-9a-fA-F]{3,8}$/.test(key)) return key;
  return BLOCKNOTE_TEXT_COLOR_HEX[key.toLowerCase()] ?? null;
}

function escapeKatexText(text: string): string {
  return text.replace(/([\\#$%&_{}~^])/g, "\\$1");
}

/** Uniform textColor across link children (ignores default / missing). */
function uniformLinkTextColor(content: Record<string, unknown>[] | undefined): string | undefined {
  if (!content || content.length === 0) return undefined;
  let found: string | undefined;
  for (const inline of content) {
    if (inline.type === "link") {
      const nested = uniformLinkTextColor(inline.content as Record<string, unknown>[] | undefined);
      if (!nested) return undefined;
      if (found && found !== nested) return undefined;
      found = nested;
      continue;
    }
    const text = (inline.text as string) || "";
    if (!text.trim()) continue;
    const styles = inline.styles as Record<string, unknown> | undefined;
    const raw = typeof styles?.textColor === "string" ? styles.textColor : undefined;
    if (!raw || raw === "default") return undefined;
    if (found && found !== raw) return undefined;
    found = raw;
  }
  return found;
}

function formatPortableColoredPiece(piece: InlinePiece, color: string): string {
  const linkMatch = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(piece.text);
  const label = linkMatch ? linkMatch[1]! : piece.text;
  let inner = escapeKatexText(label);
  if (piece.bold && piece.italic) inner = `\\textbf{\\textit{${inner}}}`;
  else if (piece.bold) inner = `\\textbf{${inner}}`;
  else if (piece.italic) inner = `\\textit{${inner}}`;
  else inner = `\\textsf{${inner}}`;
  let colored = `$\\color{${color}}{${inner}}$`;
  if (piece.strike) colored = `~~${colored}~~`;
  if (linkMatch) return `[${colored}](${linkMatch[2]})`;
  return colored;
}

function blockPrefix(type: string, props?: Record<string, unknown>): string {
  switch (type) {
    case "heading": {
      const level = (props?.level as number) || 1;
      return "#".repeat(level) + " ";
    }
    case "bulletListItem":
      return "- ";
    case "numberedListItem":
      return "1. ";
    case "checkListItem":
      return props?.checked ? "- [x] " : "- [ ] ";
    case "quote":
      return "> ";
    default:
      return "";
  }
}

/** Text that the block parser would read as something other than a paragraph. */
function looksLikeBlockStart(text: string): boolean {
  return (
    /^#{1,6}( |$)/.test(text) ||
    /^[-*]( |$)/.test(text) ||
    /^\d+\.\s/.test(text) ||
    /^>( |$)/.test(text) ||
    /^```/.test(text) ||
    /^::(task-ref|diagram|shared-checklist|toggle|end-toggle|collection)(\s|$)/.test(text) ||
    /^(---|\*\*\*|___)$/.test(text) ||
    /^\|.*\|$/.test(text) ||
    parseImageMarkdownLine(text) !== null
  );
}

const CHECKBOX_TEXT = /^\[[ xX]?\](\s|$)/;

/**
 * A paragraph that says "- " or "# " is still a paragraph, and a bullet that
 * says "[ ] " is still a bullet. One leading backslash keeps them that way.
 */
function escapeBlockStart(type: string, text: string): string {
  if (type === "paragraph" && looksLikeBlockStart(text.replace(/^\\+/, ""))) return "\\" + text;
  if ((type === "bulletListItem" || type === "numberedListItem") && CHECKBOX_TEXT.test(text.replace(/^\\+/, ""))) {
    return "\\" + text;
  }
  return text;
}

/** Characters the inline parser gives meaning to; a backslash before one keeps it literal. */
const INLINE_ESCAPABLE = "\\*`~[]";

/** `inLinkLabel` also escapes brackets, which would otherwise end the label early. */
function escapeInlineText(text: string, inLinkLabel = false): string {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    const next = text[i + 1];
    if (ch === "\\") {
      // Only where the parser would read it as an escape or a hard break; `C:\path` stays as typed.
      out += next === undefined || next === "\n" || INLINE_ESCAPABLE.includes(next) ? "\\\\" : "\\";
    } else if (ch === "*" || ch === "`") {
      out += "\\" + ch;
    } else if (ch === "~" && next === "~") {
      out += "\\~";
    } else if (inLinkLabel && (ch === "[" || ch === "]")) {
      out += "\\" + ch;
    } else if (ch === "[" && /^\[[^\]\n]+\]\(/.test(text.slice(i))) {
      out += "\\[";
    } else {
      out += ch;
    }
  }
  return out;
}

/** Inline code, delimited by enough backticks that the text cannot close it. */
function codeSpan(text: string): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const ticks = "`".repeat(longest + 1);
  // Padding keeps a backtick or backslash off the delimiter, and is what the
  // parser strips, so text that is itself space-wrapped needs it too.
  const padded = longest > 0 || text.endsWith("\\") || (text.startsWith(" ") && text.endsWith(" "));
  return padded ? `${ticks} ${text} ${ticks}` : ticks + text + ticks;
}

interface InlinePiece {
  text: string;
  bold?: boolean;
  italic?: boolean;
  strike?: boolean;
  code?: boolean;
  textColor?: string;
}

/** Flatten inline nodes, merging adjacent runs with identical styles (fixes italic+link splits). */
function extractInline(
  content: Record<string, unknown>[] | undefined,
  opts: ExtractInlineOptions = {},
): string {
  if (!content) return "";

  const portable = opts.portable === true;
  const blockColor = resolvePortableTextColor(opts.blockTextColor);

  const pieces: InlinePiece[] = [];
  for (const inline of content) {
    if (inline.type === "link") {
      const linkParts = inline.content as Record<string, unknown>[] | undefined;
      const href = (inline.href as string) || "";
      const uniformItalic = isWhollyStyled(linkParts, "italic");
      const uniformBold = isWhollyStyled(linkParts, "bold");
      const linkColor = portable ? uniformLinkTextColor(linkParts) : undefined;
      if (uniformItalic || uniformBold || linkColor) {
        const label = extractPlainText(linkParts);
        pieces.push({
          text: `[${portable ? label : escapeInlineText(label, true)}](${href})`,
          italic: uniformItalic || undefined,
          bold: uniformBold || undefined,
          textColor: linkColor,
        });
      } else {
        pieces.push({ text: `[${extractInline(linkParts, { ...opts, inLinkLabel: true })}](${href})` });
      }
      continue;
    }
    const text = (inline.text as string) || "";
    const styles = inline.styles as Record<string, unknown> | undefined;
    const inlineColor =
      typeof styles?.textColor === "string" && styles.textColor !== "default"
        ? styles.textColor
        : undefined;
    pieces.push({
      text: portable || styles?.code ? text : escapeInlineText(text, opts.inLinkLabel),
      bold: styles?.bold ? true : undefined,
      italic: styles?.italic ? true : undefined,
      strike: styles?.strike ? true : undefined,
      code: styles?.code ? true : undefined,
      textColor: inlineColor,
    });
  }

  const isMdLink = (piece: InlinePiece) => /^\[[^\]]*\]\([^)]*\)$/.test(piece.text);

  const merged: InlinePiece[] = [];
  for (const piece of pieces) {
    const prev = merged[merged.length - 1];
    // Don't merge a markdown link into adjacent text — KaTeX color wraps would
    // swallow [label](url) and escape characters inside the link.
    if (
      prev &&
      Boolean(prev.code) === Boolean(piece.code) &&
      isMdLink(prev) === isMdLink(piece) &&
      Boolean(prev.bold) === Boolean(piece.bold) &&
      Boolean(prev.italic) === Boolean(piece.italic) &&
      Boolean(prev.strike) === Boolean(piece.strike) &&
      (prev.textColor || undefined) === (piece.textColor || undefined)
    ) {
      prev.text += piece.text;
    } else {
      merged.push({ ...piece });
    }
  }

  if (portable) {
    return merged
      .map((piece) => {
        const color = piece.code ? null : resolvePortableTextColor(piece.textColor) ?? blockColor;
        if (color) return formatPortableColoredPiece(piece, color);
        return wrapEmphasis(piece.code ? `\`${piece.text}\`` : piece.text, piece);
      })
      .join("");
  }

  // Emphasis wraps a whole run once, code spans included: **see `foo` here**,
  // not three separately-bolded fragments.
  let out = "";
  for (let i = 0; i < merged.length; ) {
    const first = merged[i]!;
    let inner = "";
    let j = i;
    while (j < merged.length && sameEmphasis(merged[j]!, first)) {
      const piece = merged[j]!;
      inner += piece.code ? codeSpan(piece.text) : piece.text;
      j++;
    }
    out += wrapEmphasis(inner, first);
    i = j;
  }
  return out;
}

function sameEmphasis(a: InlinePiece, b: InlinePiece): boolean {
  return Boolean(a.bold) === Boolean(b.bold) && Boolean(a.italic) === Boolean(b.italic) && Boolean(a.strike) === Boolean(b.strike);
}

function wrapEmphasis(text: string, piece: InlinePiece): string {
  let result = text;
  if (piece.bold && piece.italic) result = `***${result}***`;
  else if (piece.bold) result = `**${result}**`;
  else if (piece.italic) result = `*${result}*`;
  if (piece.strike) result = `~~${result}~~`;
  return result;
}

function tableBlockToText(
  tableBlock: Record<string, unknown>,
  inlineOpts: ExtractInlineOptions = {},
): string {
  const content = tableBlock.content as Record<string, unknown> | undefined;
  if (!content || content.type !== "tableContent") return "";

  const rows = content.rows as Record<string, unknown>[] | undefined;
  if (!rows || rows.length === 0) return "";

  const mdRows: string[] = [];

  for (let r = 0; r < rows.length; r++) {
    const row = rows[r] as Record<string, unknown>;
    const cells = row.cells as Record<string, unknown>[][] | undefined;
    if (!cells) continue;

    const cellTexts = cells.map((cellParts) => {
      if (Array.isArray(cellParts)) {
        return extractInline(cellParts as Record<string, unknown>[], inlineOpts).replace(/\|/g, "\\|");
      }
      const tc = cellParts as Record<string, unknown>;
      const tcContent = tc.content as Record<string, unknown>[] | undefined;
      if (tcContent) {
        return extractInline(tcContent, inlineOpts).replace(/\|/g, "\\|");
      }
      return " ";
    });

    mdRows.push("| " + cellTexts.join(" | ") + " |");

    if (r === 0) {
      mdRows.push("| " + cellTexts.map(() => "---").join(" | ") + " |");
    }
  }

  return mdRows.join("\n");
}

export interface InlineSegment {
  type: string;
  text?: string;
  href?: string;
  content?: InlineSegment[];
  styles: Record<string, boolean>;
}

// Emphasis, strike, code spans (any backtick run) and links. `[\s\S]` because a
// hard break puts a newline inside a run.
const INLINE_SOURCE =
  "\\*\\*\\*(?<boldItalic>[\\s\\S]+?)\\*\\*\\*" +
  "|\\*\\*(?<bold>[\\s\\S]+?)\\*\\*" +
  "|\\*(?<italic>[\\s\\S]+?)\\*" +
  "|~~(?<strike>[\\s\\S]+?)~~" +
  "|(?<!`)(?<ticks>`+)(?!`)(?<code>[\\s\\S]+?)(?<!`)\\k<ticks>(?!`)" +
  "|\\[(?<label>[^\\]]+)\\]\\((?<href>[^)]+)\\)";

// Private-use stand-ins for backslash-escaped characters, so the pattern above never sees them.
const ESCAPE_BASE = 0xe000;
const ESCAPED_CHAR = new RegExp(
  `[${String.fromCharCode(ESCAPE_BASE)}-${String.fromCharCode(ESCAPE_BASE + INLINE_ESCAPABLE.length - 1)}]`,
  "g",
);

function protectEscapes(text: string): string {
  return text.replace(/\\([\\*`~[\]])/g, (_match, ch: string) =>
    String.fromCharCode(ESCAPE_BASE + INLINE_ESCAPABLE.indexOf(ch)),
  );
}

/** `raw` puts the backslash back: inside code and URLs nothing is an escape. */
function restoreEscapes(text: string, raw = false): string {
  return text.replace(ESCAPED_CHAR, (stand) => {
    const ch = INLINE_ESCAPABLE[stand.charCodeAt(0) - ESCAPE_BASE]!;
    return raw ? "\\" + ch : ch;
  });
}

/** Inline markdown (bold, italic, code, links) to BlockNote inline content. */
export function parseInlineMarkdown(text: string): InlineSegment[] {
  return parseInline(text);
}

function parseInline(text: string): InlineSegment[] {
  const parts = parseInlineRuns(protectEscapes(text), {});
  return parts.length > 0 ? parts : [{ type: "text", text: restoreEscapes(text), styles: {} }];
}

function parseInlineRuns(source: string, styles: Record<string, boolean>): InlineSegment[] {
  const parts: InlineSegment[] = [];
  const plain = (value: string) => {
    if (value) parts.push({ type: "text", text: restoreEscapes(value), styles: { ...styles } });
  };
  let lastIndex = 0;

  for (const match of source.matchAll(new RegExp(INLINE_SOURCE, "g"))) {
    const groups = match.groups ?? {};
    plain(source.slice(lastIndex, match.index));
    lastIndex = match.index + match[0].length;

    if (groups.boldItalic !== undefined) {
      parts.push(...parseInlineRuns(groups.boldItalic, { ...styles, bold: true, italic: true }));
    } else if (groups.bold !== undefined) {
      parts.push(...parseInlineRuns(groups.bold, { ...styles, bold: true }));
    } else if (groups.italic !== undefined) {
      parts.push(...parseInlineRuns(groups.italic, { ...styles, italic: true }));
    } else if (groups.strike !== undefined) {
      parts.push(...parseInlineRuns(groups.strike, { ...styles, strike: true }));
    } else if (groups.code !== undefined) {
      // Longer delimiters pad the text with one space each side; that padding is not content.
      const padded = groups.code.length > 2 && groups.code.startsWith(" ") && groups.code.endsWith(" ");
      const code = padded ? groups.code.slice(1, -1) : groups.code;
      parts.push({ type: "text", text: restoreEscapes(code, true), styles: { ...styles, code: true } });
    } else if (groups.label !== undefined && groups.href !== undefined) {
      parts.push({
        type: "link",
        href: restoreEscapes(groups.href, true),
        styles: {},
        content: parseInlineRuns(groups.label, styles),
      });
    }
  }

  plain(source.slice(lastIndex));
  return parts;
}

function parseTable(rows: string[]): Record<string, unknown> {
  const dataRows = rows.filter((r) => !r.trim().match(/^\|[\s\-:|]+\|$/));
  // `\|` is a pipe inside a cell, not a column edge.
  const splitCells = (row: string) =>
    row
      .split(/(?<!\\)\|/)
      .slice(1, -1)
      .map((cell) => cell.trim().replace(/\\\|/g, "|"));

  return {
    id: randomUUID(),
    type: "table",
    props: { textColor: "default", backgroundColor: "default" },
    content: {
      type: "tableContent",
      columnWidths: dataRows[0] ? splitCells(dataRows[0]).map(() => undefined) : [],
      rows: dataRows.map((row) => ({ cells: splitCells(row).map((cellText) => parseInline(cellText)) })),
    },
    children: [],
  };
}

const TOGGLE_OPEN = /^::toggle(?:\s+(.+))?$/;

function indentOf(line: string): number {
  let width = 0;
  for (const ch of line) {
    if (ch === " ") width += 1;
    else if (ch === "\t") width += 2;
    else break;
  }
  return width;
}

/** Remove up to `width` columns of leading whitespace; code keeps anything deeper. */
function dedent(line: string, width: number): string {
  let removed = 0;
  let index = 0;
  while (index < line.length && removed < width) {
    if (line[index] === " ") removed += 1;
    else if (line[index] === "\t") removed += 2;
    else break;
    index++;
  }
  return line.slice(index);
}

/** True when the line ends in a hard break: an odd number of trailing backslashes. */
function endsWithHardBreak(line: string): boolean {
  const trailing = /\\+$/.exec(line)?.[0].length ?? 0;
  return trailing % 2 === 1;
}

export function textToBlocks(text: string): unknown[] {
  const blocks = parseBlockLines(text.split("\n"));
  if (blocks.length === 0) {
    blocks.push(makeBlock("paragraph", ""));
  }
  return blocks;
}

/**
 * One block per line, and indentation is structure: lines indented deeper than
 * a block are its children. That is how nested lists survive a save.
 */
function parseBlockLines(lines: string[]): unknown[] {
  const blocks: unknown[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (trimmed === "") {
      i++;
      continue;
    }

    const base = indentOf(line);
    const block = parseBlockAt(lines, i, base);
    i = block.next;

    // Deeper-indented lines that follow belong to this block.
    let end = i;
    let lastChild = -1;
    while (end < lines.length && (lines[end].trim() === "" || indentOf(lines[end]) > base)) {
      if (lines[end].trim() !== "") lastChild = end;
      end++;
    }
    if (lastChild >= i) {
      const run = lines.slice(i, lastChild + 1);
      const childIndent = Math.min(...run.filter((child) => child.trim() !== "").map(indentOf));
      const children = parseBlockLines(run.map((child) => dedent(child, childIndent)));
      const existing = block.value.children as unknown[] | undefined;
      block.value.children = existing ? [...existing, ...children] : children;
      i = lastChild + 1;
    }

    blocks.push(block.value);
  }

  return blocks;
}

function parseBlockAt(
  lines: string[],
  start: number,
  base: number,
): { value: Record<string, unknown>; next: number } {
  const trimmed = lines[start].trim();
  let i = start;

  const fence = /^(`{3,})(.*)$/.exec(trimmed);
  if (fence) {
    const closing = fence[1];
    const lang = fence[2].trim();
    const codeLines: string[] = [];
    i++;
    while (i < lines.length && !lines[i].trim().startsWith(closing)) {
      codeLines.push(dedent(lines[i], base));
      i++;
    }
    i++;
    const mermaidCode = mermaidSourceFromFence(lang, codeLines.join("\n"));
    if (mermaidCode !== null) {
      return {
        value: { id: randomUUID(), type: "mermaid", props: { code: mermaidCode }, children: [] },
        next: i,
      };
    }
    return {
      value: {
        id: randomUUID(),
        type: "codeBlock",
        props: {
          language: lang || "plaintext",
          textColor: "default",
          backgroundColor: "default",
          textAlignment: "left",
        },
        content: [{ type: "text", text: codeLines.join("\n"), styles: {} }],
        children: [],
      },
      next: i,
    };
  }

  const taskRefMatch = trimmed.match(/^::task-ref\s+(\S+)\s+(\S+)(?:\s+(.*))?$/);
  if (taskRefMatch) {
    return {
      value: {
        id: randomUUID(),
        type: "taskRef",
        props: {
          taskId: taskRefMatch[1],
          date: taskRefMatch[2],
          label: taskRefMatch[3]?.trim() ?? "",
        },
        children: [],
      },
      next: i + 1,
    };
  }

  const diagramMatch = trimmed.match(/^::diagram(?:\s+(.+))?$/);
  if (diagramMatch) {
    return {
      value: {
        id: randomUUID(),
        type: "diagramEmbed",
        props: { path: diagramMatch[1]?.trim() ?? "" },
        children: [],
      },
      next: i + 1,
    };
  }

  const sharedChecklistMatch = trimmed.match(/^::shared-checklist(?:\s+([^\s]+)(?:\s+(\[.*\]))?)?$/);
  if (sharedChecklistMatch) {
    return {
      value: {
        id: randomUUID(),
        type: "sharedChecklist",
        props: {
          masterListId: sharedChecklistMatch[1]?.trim() ?? "",
          entriesJson: sharedChecklistMatch[2]?.trim() ?? "[]",
        },
        children: [],
      },
      next: i + 1,
    };
  }

  const toggleMatch = trimmed.match(TOGGLE_OPEN);
  if (toggleMatch) {
    const title = toggleMatch[1]?.trim() ?? "Details";
    const childLines: string[] = [];
    // Toggles nest, so the matching end is the one that brings the depth back to zero.
    let depth = 1;
    i++;
    while (i < lines.length) {
      const inner = lines[i].trim();
      if (TOGGLE_OPEN.test(inner)) depth++;
      else if (inner === "::end-toggle" && --depth === 0) break;
      childLines.push(dedent(lines[i], base));
      i++;
    }
    if (i < lines.length) i++;
    return {
      value: {
        id: randomUUID(),
        type: "toggleListItem",
        props: {
          textColor: "default",
          backgroundColor: "default",
          textAlignment: "left",
        },
        content: parseInline(title),
        children: childLines.length > 0 ? textToBlocks(childLines.join("\n")) : [],
      },
      next: i,
    };
  }

  const collectionMatch = trimmed.match(/^::collection(?:\s+(.+))?$/);
  if (collectionMatch) {
    return {
      value: {
        id: randomUUID(),
        type: "sharedChecklist",
        props: {
          masterListId: collectionMatch[1]?.trim() ?? "",
          entriesJson: "[]",
        },
        children: [],
      },
      next: i + 1,
    };
  }

  const imageLine = parseImageMarkdownLine(trimmed);
  if (imageLine) {
    const notesPath = toNoteAssetMarkdownPath(imageLine.path);
    return {
      value: {
        id: randomUUID(),
        type: isVideoMediaPath(notesPath) ? "video" : "image",
        props: {
          textAlignment: "left",
          backgroundColor: "default",
          name: notesPath.split("/").pop() ?? "",
          url: toNoteAssetApiUrl(notesPath),
          caption: imageLine.caption,
          showPreview: true,
        },
        children: [],
      },
      next: i + 1,
    };
  }

  if (trimmed === "---" || trimmed === "***" || trimmed === "___") {
    return {
      value: {
        id: randomUUID(),
        type: "divider",
        props: { textColor: "default", backgroundColor: "default" },
        children: [],
      },
      next: i + 1,
    };
  }

  if (trimmed.startsWith("|") && trimmed.endsWith("|")) {
    const tableRows: string[] = [];
    while (
      i < lines.length &&
      indentOf(lines[i]) >= base &&
      lines[i].trim().startsWith("|") &&
      lines[i].trim().endsWith("|")
    ) {
      tableRows.push(lines[i].trim());
      i++;
    }
    if (tableRows.length >= 2) {
      return { value: parseTable(tableRows), next: i };
    }
    return { value: makeBlock("paragraph", trimmed), next: i };
  }

  // Everything below is a single line of inline text, which a trailing
  // backslash continues onto the next line as a hard break.
  let text = trimmed;
  while (endsWithHardBreak(text) && i + 1 < lines.length) {
    i++;
    text = text.slice(0, -1) + "\n" + lines[i].trim();
  }
  const next = i + 1;

  const heading = /^(#{1,6})(?: ([\s\S]*))?$/.exec(text);
  if (heading) {
    return { value: makeBlock("heading", heading[2] ?? "", { level: heading[1].length }), next };
  }
  const checkbox = /^[-*] \[([ xX]?)\](?:\s([\s\S]*))?$/.exec(text);
  if (checkbox) {
    // "- [ ]" with or without text (a trailing space is trimmed away) is a real checkbox.
    return {
      value: makeBlock("checkListItem", checkbox[2] ?? "", { checked: checkbox[1].toLowerCase() === "x" }),
      next,
    };
  }
  if (text === "-" || text === "*") {
    // An empty list line ("- " trimmed) starts an empty bullet, not a literal dash.
    return { value: makeBlock("bulletListItem", ""), next };
  }
  if (text.startsWith("- ") || text.startsWith("* ")) {
    return { value: makeBlock("bulletListItem", text.slice(2)), next };
  }
  if (/^\d+\.\s/.test(text)) {
    return { value: makeBlock("numberedListItem", text.replace(/^\d+\.\s/, "")), next };
  }
  if (text === ">" || text.startsWith("> ")) {
    return { value: makeBlock("quote", text.slice(2)), next };
  }
  // One leading backslash marks text that only looks like the start of another block.
  if (text.startsWith("\\") && looksLikeBlockStart(text.replace(/^\\+/, ""))) {
    text = text.slice(1);
  }
  return { value: makeBlock("paragraph", text), next };
}

function makeBlock(
  type: string,
  text: string,
  extra?: Record<string, unknown>,
): Record<string, unknown> {
  return {
    id: randomUUID(),
    type,
    props: {
      textColor: "default",
      backgroundColor: "default",
      textAlignment: "left",
      ...extra,
    },
    content: parseInline(text),
    children: [],
  };
}
