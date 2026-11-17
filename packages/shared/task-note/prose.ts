/**
 * Glanceable task-note prose: turn jammed markdown in a single bullet
 * (`foo.## Plan … ## Acceptance …`) into headings, lists and paragraphs,
 * and split a point-of-interest into a short labelled finding plus evidence.
 */
import type { InlineNode } from "./sections.ts";

export type ProseBlock =
  | { type: "heading"; level: 2 | 3 | 4; text: string }
  | { type: "paragraph"; text: string }
  | { type: "list"; items: string[] };

/** Insert a newline before mid-line ATX headings so `foo.## Plan` becomes a real heading. */
export function normalizeJammedMarkdown(text: string): string {
  return text.replace(/([^\n])[ \t]*(#{2,4})(?:[ \t]+|(?=[A-Z]))/g, "$1\n$2 ");
}

export function inlineNodesToMarkdown(nodes: InlineNode[] | undefined): string {
  return (nodes ?? []).map(nodeToMarkdown).join("");
}

function nodeToMarkdown(node: InlineNode): string {
  if (node.type === "link") {
    const label = inlineNodesToMarkdown(node.content);
    return node.href ? `[${label}](${node.href})` : label;
  }
  let text = node.text ?? "";
  const styles = node.styles ?? {};
  if (styles.code) text = `\`${text}\``;
  if (styles.bold && styles.italic) text = `***${text}***`;
  else if (styles.bold) text = `**${text}**`;
  else if (styles.italic) text = `*${text}*`;
  if (styles.strike) text = `~~${text}~~`;
  return text;
}

/** True when the text should be rendered as structured markdown, not one inline run. */
export function hasBlockMarkdown(text: string): boolean {
  const normalized = normalizeJammedMarkdown(text);
  return /(?:^|\n)#{2,4}\s+\S/.test(normalized) || /(?:^|\n)\s*(?:[-*•]|\d+[.)])\s+\S/.test(normalized);
}

export function parseProseMarkdown(text: string): ProseBlock[] {
  const normalized = normalizeJammedMarkdown(text).replace(/\r\n/g, "\n").trim();
  if (!normalized) return [];

  const blocks: ProseBlock[] = [];
  let paragraph: string[] = [];
  let list: string[] = [];

  const flushParagraph = () => {
    const value = paragraph.join(" ").trim();
    if (value) blocks.push({ type: "paragraph", text: value });
    paragraph = [];
  };
  const flushList = () => {
    if (list.length) blocks.push({ type: "list", items: [...list] });
    list = [];
  };

  for (const raw of normalized.split("\n")) {
    const line = raw.trimEnd();
    const heading = line.match(/^(#{2,4})\s+(.*)$/);
    if (heading) {
      flushParagraph();
      flushList();
      const level = Math.min(heading[1]!.length, 4) as 2 | 3 | 4;
      const { title, body } = splitHeadingAndSentence(heading[2]!.trim());
      blocks.push({ type: "heading", level, text: title });
      if (body) paragraph.push(body);
      continue;
    }
    const item = line.match(/^\s*(?:[-*•]|\d+[.)])\s+(.*)$/);
    if (item) {
      flushParagraph();
      list.push(item[1]!.trim());
      continue;
    }
    if (!line.trim()) {
      flushParagraph();
      flushList();
      continue;
    }
    flushList();
    paragraph.push(line.trim());
  }
  flushParagraph();
  flushList();
  return blocks;
}


/** `## Plan Inspect fetched main` → heading "Plan" and a following sentence. */
function splitHeadingAndSentence(text: string): { title: string; body?: string } {
  const match = text.match(
    /^((?:[A-Z][A-Za-z0-9/&'’-]*)(?:\s+[A-Z][A-Za-z0-9/&'’-]*){0,2})\s+([A-Z].+)$/,
  );
  if (!match) return { title: text };
  // A short Title-Case tail is still part of the heading ("Release Candidate Builds").
  if (match[2]!.split(/\s+/).length < 4) return { title: text };
  return { title: match[1]!, body: match[2] };
}

export interface PoiDisplay {
  label?: string;
  summary: string;
  evidence?: string;
}

const EVIDENCE_MARK = /(?:^|\s)Evidence:\s+/i;
const LABEL_RE = /^([^:\n]{1,40}):\s+/;
const MAX_SUMMARY = 220;

export function splitPoiDisplay(text: string): PoiDisplay {
  const trimmed = text.replace(/\s+/g, " ").trim();
  if (!trimmed) return { summary: "" };

  let rest = trimmed;
  let label: string | undefined;
  const labelMatch = rest.match(LABEL_RE);
  if (labelMatch) {
    const raw = labelMatch[1]!.trim();
    if (isLeadLabel(raw)) {
      label = raw;
      rest = rest.slice(labelMatch[0].length).trim();
    }
  }

  const mark = rest.search(EVIDENCE_MARK);
  if (mark >= 0) {
    const summary = rest.slice(0, mark).trim();
    const evidence = rest.slice(mark).replace(/^(?:\s*)Evidence:\s+/i, "").trim();
    if (summary) return compact({ label, summary, evidence });
    return compact({ label, summary: evidence });
  }

  const sentence = rest.match(/^(.+?[.!?])(?:\s+|$)([\s\S]*)$/);
  if (sentence) {
    return capSummary(label, sentence[1]!.trim(), sentence[2]!.trim());
  }
  return capSummary(label, rest, "");
}

function isLeadLabel(raw: string): boolean {
  if (!raw || /^\d+$/.test(raw)) return false;
  if (/https?:\/\//i.test(raw) || raw.includes("/")) return false;
  if (/\.[A-Za-z]/.test(raw)) return false;
  return true;
}

function capSummary(label: string | undefined, summary: string, evidence: string): PoiDisplay {
  if (summary.length > MAX_SUMMARY) {
    const cut = cutAtBoundary(summary, MAX_SUMMARY);
    evidence = `${summary.slice(cut).trim()} ${evidence}`.trim();
    summary = summary.slice(0, cut).trim();
  }
  return compact({ label, summary, evidence: evidence || undefined });
}

function cutAtBoundary(text: string, max: number): number {
  if (text.length <= max) return text.length;
  const slice = text.slice(0, max);
  const at = slice.lastIndexOf(" ");
  return at >= 80 ? at : max;
}

function compact(display: PoiDisplay): PoiDisplay {
  const out: PoiDisplay = { summary: display.summary };
  if (display.label) out.label = display.label;
  if (display.evidence) out.evidence = display.evidence;
  return out;
}

/** Collapse whitespace so two glanceable sentences can be compared. */
export function normalizeGlanceText(text: string): string {
  return text.replace(/\s+/g, " ").trim().toLowerCase();
}

/**
 * True when a Status "Summary:" body is the same glanceable TL;DR as the
 * Summary section (including one being a trimmed copy of the other).
 */
export function statusSummaryDuplicatesGlance(summary: string, statusBody: string): boolean {
  const glance = normalizeGlanceText(summary);
  const body = normalizeGlanceText(statusBody);
  if (!glance || !body) return false;
  return glance === body || glance.includes(body) || body.includes(glance);
}
