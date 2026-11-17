"use client";

import Link from "@/lib/navigation";
import { ExternalLink } from "lucide-react";
import { notesPageHref } from "@/lib/notes/path";
import { openNoteInPanel, wantsFullPage } from "@/lib/notes/open-in-panel";
import { summariseReview, type FindingSeverity, type ReviewOutcome } from "@/lib/storyboard/review-summary";
import type { TaskNoteView } from "@shared/task-note/sections.ts";
import { formatQaSkipped, type BoardCard } from "../../../../packages/shared/ui-lib/storyboard/notes-board-shared";
import type { OrchestrationSummary } from "../../../../packages/shared/ui-lib/storyboard/orchestration";
import { collectLinkedPrs } from "../../../../packages/shared/ui-lib/github/pr-review-state";
import { ReviewMarkdown } from "./ReviewMarkdown";
import styles from "./TaskDetailPanel.module.css";

const HIGHLIGHTS = 3;
const OUTCOME: Record<ReviewOutcome, { label: string; badge: string }> = {
  pass: { label: "Passed", badge: "badge-success" },
  changes: { label: "Changes requested", badge: "badge-danger" },
  look: { label: "Needs a look", badge: "badge-warning" },
};
const SEVERITY: Record<FindingSeverity, { label: string; badge: string }> = {
  must: { label: "Must fix", badge: "badge-danger" },
  should: { label: "Should fix", badge: "badge-warning" },
  nice: { label: "Nice to have", badge: "badge-muted" },
};

type Qa = { badge: string; label: string; detail?: string };

/** QA's outcome in a word plus its reason, from what the card already carries. */
function qaOutcome(card: BoardCard, summary?: OrchestrationSummary): Qa {
  const noPreview = card.auto?.noPreview ?? (summary?.auto?.preview?.state === "none" ? summary.auto.preview.reason : undefined);
  if (noPreview !== undefined) return { badge: "badge-muted", label: "Skipped", detail: `No preview${noPreview ? ` · ${noPreview}` : ""}` };
  const skipped = card.auto?.qaSkipped ?? summary?.auto?.qaSkipped;
  if (skipped) return { badge: "badge-muted", label: "Skipped", detail: formatQaSkipped(skipped).replace(/^QA skipped — /, "") };
  const jev = card.jev;
  if (!jev) return card.auto?.previewStarting || summary?.auto?.preview?.state === "starting" ? { badge: "badge-muted", label: "Starting", detail: "Starting the preview for QA" } : { badge: "badge-muted", label: "Not run" };
  const goals = jev.goalsTotal ? `${jev.goalsPassed}/${jev.goalsTotal} goals passed` : undefined;
  const findings = `${jev.bugCount} ${jev.bugCount === 1 ? "finding" : "findings"}`;
  switch (jev.status) {
    case "running": return { badge: "badge-accent", label: "Running", detail: "Results are provisional" };
    case "passed": return { badge: jev.bugCount ? "badge-warning" : "badge-success", label: "Passed", detail: [goals, jev.bugCount ? findings : undefined].filter(Boolean).join(" · ") || undefined };
    case "failed": return { badge: "badge-danger", label: "Failed", detail: [findings, goals].filter(Boolean).join(" · ") };
    default: return { badge: "badge-warning", label: jev.status === "blocked" ? "Blocked" : "Cancelled", detail: goals };
  }
}

function countsText(open: Record<FindingSeverity, number>, resolved: number, noteBugs: number): string {
  const parts = (Object.keys(SEVERITY) as FindingSeverity[]).filter((severity) => open[severity]).map((severity) => `${open[severity]} ${SEVERITY[severity].label.toLowerCase()}`);
  if (!parts.length && noteBugs) parts.push(`${noteBugs} open ${noteBugs === 1 ? "finding" : "findings"}`);
  const head = parts.length ? parts.join(" · ") : "No open findings";
  return resolved ? `${head} · ${resolved} fixed during review` : head;
}

/**
 * The review in a few lines: outcome, the most severe open findings, QA, and links to the full review and PR.
 * Everything here is derived from the review note and the card; nothing calls a model.
 */
export function ReviewSummary({ card, notes, gist, notePath, view, summary }: { card: BoardCard; notes: string; gist: string; notePath?: string; view?: TaskNoteView; summary?: OrchestrationSummary }) {
  const parsed = summariseReview(notes);
  const outcome = OUTCOME[parsed.outcome];
  const openBugs = view?.bugs.filter((bug) => bug.status === "open") ?? [];
  const openFindings = parsed.findings.filter((finding) => !finding.resolved);
  // The review's own findings lead; the task note's open bugs stand in when the review has no structured list.
  const highlights = openFindings.length
    ? openFindings.map((finding) => ({ severity: finding.severity, text: finding.text }))
    : openBugs.map((bug) => ({ severity: (bug.severity === "blocker" || bug.severity === "high" ? "must" : bug.severity === "medium" ? "should" : "nice") as FindingSeverity, text: bug.title }));
  const hidden = highlights.length - HIGHLIGHTS;
  const qa = qaOutcome(card, summary);
  const pr = card.prUrl ? collectLinkedPrs({ prUrl: card.prUrl })[0] : undefined;
  const verdict = parsed.verdict ?? (parsed.findings.length ? undefined : gist);

  return <section className={`tone-panel ${styles.reviewSummary}`} aria-label="Review summary">
    <div className={styles.reviewHead}>
      <h3>Review</h3>
      <span className={`badge ${outcome.badge}`}>{outcome.label}</span>
      <span className={styles.reviewCounts}>{countsText(parsed.open, parsed.resolved, openFindings.length ? 0 : openBugs.length)}</span>
    </div>
    {verdict ? <p className={styles.verdict}>{verdict}</p> : null}
    {highlights.length ? <ul className={styles.highlights} aria-label="Top findings">
      {highlights.slice(0, HIGHLIGHTS).map((item, index) => <li key={index}>
        <span className={`badge ${SEVERITY[item.severity].badge}`}>{SEVERITY[item.severity].label}</span>
        <span>{item.text}</span>
      </li>)}
      {hidden > 0 ? <li className={styles.more}>+{hidden} more in the full review</li> : null}
    </ul> : null}
    <dl className={styles.reviewFacts}>
      <div><dt>QA</dt><dd><span className={`badge ${qa.badge}`}>{qa.label}</span>{qa.detail ? <span>{qa.detail}</span> : null}{card.jev ? <Link href={card.jev.receiptHref}>Receipt</Link> : null}</dd></div>
      {pr ? <div><dt>PR</dt><dd><a href={pr.href} target="_blank" rel="noopener noreferrer">{pr.label} <ExternalLink size={11} aria-hidden /></a>{card.prState ? <span>{card.prState}</span> : null}</dd></div> : null}
    </dl>
    {notePath ? <Link className={styles.reviewLink} href={notesPageHref(notePath)} onClick={(event) => {
      if (wantsFullPage(event)) return;
      event.preventDefault();
      openNoteInPanel(notePath);
    }}>Read the full review <ExternalLink size={11} aria-hidden /></Link>
      : <details className={styles.fullReview}><summary>Read the full review</summary><ReviewMarkdown markdown={notes} /></details>}
  </section>;
}
