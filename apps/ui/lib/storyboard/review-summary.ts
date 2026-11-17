/**
 * A short, scannable summary of an agent-written review note, so the task panel can lead with the outcome
 * instead of the whole review. Reads the review's own structure (a verdict line and Must / Should / Nice to
 * have sections); anything it can't place stays in the full review, one click away.
 */

export type ReviewOutcome = "pass" | "changes" | "look";
export type FindingSeverity = "must" | "should" | "nice";

export interface ReviewFinding {
  severity: FindingSeverity;
  /** One line: the finding's bold lead or list item, without markdown. */
  text: string;
  /** The review says it was fixed, resolved or won't be fixed. */
  resolved: boolean;
}

export interface ReviewSummary {
  verdict?: string;
  outcome: ReviewOutcome;
  /** Open findings first, most severe first. */
  findings: ReviewFinding[];
  open: Record<FindingSeverity, number>;
  resolved: number;
}

const SEVERITY_RANK: Record<FindingSeverity, number> = { must: 0, should: 1, nice: 2 };
const MAX_LINE = 160;
const DETAIL_LABEL = /^(required change|suggested fix|fix|why|impact|evidence|details?|recommendation|suggestion|risk|notes?|context|repro|steps|location|file|files)$/i;

function plain(text: string): string {
  return text
    .replace(/\\([[\]`*_#])/g, "$1")
    .replace(/\[([^\]]+)\]\([^)\s]+\)/g, "$1")
    .replace(/[`*_]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function clip(text: string): string {
  const line = text.replace(/[.:;,]+$/, "");
  if (line.length <= MAX_LINE) return line;
  const cut = line.slice(0, MAX_LINE);
  return `${cut.slice(0, cut.lastIndexOf(" ") > MAX_LINE / 2 ? cut.lastIndexOf(" ") : MAX_LINE).trimEnd()}…`;
}

function severityOf(heading: string): FindingSeverity | null {
  if (/must[- ]?fix|blocker|blocking|critical/i.test(heading)) return "must";
  if (/should[- ]?fix|major|important/i.test(heading)) return "should";
  if (/nice[- ]to[- ]have|\bnits?\b|\bdx\b|minor|optional/i.test(heading)) return "nice";
  return null;
}

function outcomeOf(verdict: string | undefined, mustOpen: number): ReviewOutcome {
  // Anchored to the verdict's opening words: the explanation after it often says "no changes requested".
  if (verdict && /^(requests? changes|needs? (?:changes|work|fixes)|changes (?:requested|required)|reject|block|fail)/i.test(verdict)) return "changes";
  if (mustOpen > 0) return "changes";
  if (verdict && /^(approve|approved|pass|passed|lgtm|ship)/i.test(verdict)) return "pass";
  return "look";
}

export function summariseReview(markdown: string): ReviewSummary {
  const lines = markdown.replace(/<!--[\s\S]*?-->/g, "").replace(/\r\n/g, "\n").split("\n");
  let verdict: string | undefined;
  let verdictHeading = false;
  let severity: FindingSeverity | null = null;
  let fenced = false;
  const findings: ReviewFinding[] = [];

  for (const raw of lines) {
    if (/^\s*```/.test(raw)) { fenced = !fenced; continue; }
    if (fenced) continue;
    const line = raw.trimEnd();
    if (!line.trim()) continue;

    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      severity = severityOf(heading[2]!);
      verdictHeading = /^verdict\b/i.test(plain(heading[2]!));
      continue;
    }

    // "**Verdict:** Pass — …" or "**Verdict: Pass** — …", anywhere in the note; the first one wins.
    const verdictLine = /^\s*(?:[-*]\s+)?\*\*Verdict:?\s*(.*?)\*\*:?\s*(.*)$/i.exec(line);
    if (verdictLine) {
      verdict ??= plain(`${verdictLine[1]} ${verdictLine[2]}`) || undefined;
      continue;
    }
    if (verdictHeading) {
      verdict ??= plain(line) || undefined;
      verdictHeading = false;
      continue;
    }

    if (!severity) continue;
    // Top-level bold leads and list items only: indented lines are a finding's detail, not a new finding.
    const bold = /^(?:(?:[-*]|\d+\.)\s+)?\*\*(.+?)\*\*(.*)$/.exec(line);
    const item = /^(?:[-*]|\d+\.)\s+(.*)$/.exec(line);
    let text = bold ? plain(bold[1]!) : item ? plain(item[1]!) : null;
    let resolved = false;
    if (bold && text?.endsWith(":")) {
      const label = text.slice(0, -1);
      // "**Required change:** …" is detail under the finding above, not a finding of its own.
      if (DETAIL_LABEL.test(label)) continue;
      // "**Fixed:** what was wrong" names the finding after the label.
      if (/^(fixed|resolved)$/i.test(label)) { text = plain(bold[2]!); resolved = true; } else text = label;
    }
    // Reviews number their findings ("1 · ", "F2 · P1 · "); the badge already ranks them.
    text = text?.replace(/^(?:(?:[A-Z]{0,2}\d+)\s*[·.):—-]\s*)+/, "") ?? null;
    if (!text || /^(none|no (additional|further|other)\b)/i.test(text)) continue;
    findings.push({ severity, text: clip(text), resolved: resolved || /\b(fixed|resolved|addressed|won['’]?t fix|not fixing)\b/i.test(text) });
  }

  findings.sort((a, b) => Number(a.resolved) - Number(b.resolved) || SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]);
  const open: Record<FindingSeverity, number> = { must: 0, should: 0, nice: 0 };
  for (const finding of findings) if (!finding.resolved) open[finding.severity]++;
  return { verdict: verdict ? clip(verdict) : undefined, outcome: outcomeOf(verdict, open.must), findings, open, resolved: findings.filter((finding) => finding.resolved).length };
}
