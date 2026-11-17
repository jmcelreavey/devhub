"use client";

import { useMemo, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { PipelinePill } from "@/components/github/PipelinePill";
import { RefreshUpdated } from "@/components/storyboard/RefreshUpdated";
import { MergePrButton } from "@/components/storyboard/MergePrButton";
import { useWorkHeader } from "@/components/storyboard/WorkHeaderSlot";
import { shortPrLabel } from "../../../../packages/shared/ui-lib/github/pr-review-state";
import Link from "@/lib/navigation";
import { usePrRowMenu } from "@/components/PrRow";
import { LinkedPrPills } from "@/components/github/LinkedPrPills";
import { EntityLinkChips } from "@/components/EntityLinkChips";
import { RowMenuKebab } from "@/components/shell/ContextMenu";
import { FetchError } from "@/components/ui/FetchError";
import { InlineSearch } from "@/components/ui/InlineSearch";
import { SkeletonRows } from "@/components/ui/SkeletonRows";
import { useOwnedPrs } from "@/lib/github/use-owned-prs";
import { useLive } from "@/lib/hooks/use-fetch";
import { notesPageHref } from "@/lib/notes/path";
import { openNoteInPanel, wantsFullPage } from "@/lib/notes/open-in-panel";
import type { ReviewNoteSummary } from "@/lib/storyboard/reviewed-prs";
import { reviewedPrs } from "@/lib/storyboard/reviewed-prs";
import { formatRelative } from "@/lib/utils";
import type { GithubPrRow, GithubPrsApiPayload, PrReviewQueueEntry } from "@shared/github/pr-types";
import { profileKey } from "@shared/tasks/profile-scope";
import type { TaskProfileOverview } from "@shared/tasks/profile-types";
import { isApprovedPr, isViewerPr, prIdentity, visibleWorkReviewPrs } from "../../../../packages/shared/ui-lib/github/actionable-prs";
import { filterPrRows } from "../../../../packages/shared/ui-lib/github/pr-search";
import styles from "../storyboard/storyboard.module.css";
import workStyles from "./Work.module.css";
import { QueuePrReviewButton } from "./QueuePrReviewButton";

type Group = "ready" | "assigned" | "unreviewed" | "mine";

const GROUPS: Array<{ group: Group; label: string; hint: string }> = [
  { group: "ready", label: "Ready for you", hint: "Auto-reviewed. Read the note, then review on GitHub." },
  { group: "assigned", label: "Assigned to you", hint: "Across all repositories. Queue a review to get a note." },
  { group: "unreviewed", label: "Not reviewed yet", hint: "No review note yet." },
  { group: "mine", label: "Your PRs", hint: "PRs you opened, including drafts and approved changes." },
];

type Verdict = "changes" | "approve" | "look";

/** What the auto-review concluded: changes to ask for, an approval, or a closer look. */
function verdictKind(verdict: string | null | undefined): Verdict {
  if (!verdict) return "look";
  // Anchored to the verdict's opening words: the explanation after it often says "no blocking issues".
  if (/^(requests? changes|needs? changes|changes requested|reject|block)/i.test(verdict)) return "changes";
  if (/^approve/i.test(verdict)) return "approve";
  return "look";
}

const VERDICT_TONE: Record<Verdict, string> = { changes: "var(--danger)", approve: "var(--success)", look: "var(--warning)" };
/** PRs that need changes are the ones to get to first; approvals can wait. */
const VERDICT_RANK: Record<Verdict, number> = { changes: 0, look: 1, approve: 2 };

/**
 * One PR as a board-style thread: label, title and the review's verdict on the left, then author,
 * review state and pipeline in fixed columns so each can be scanned down the list.
 */
function PrThread({ pr, note, review, group, profile, focused, onOpenNote, onQueued }: { pr: GithubPrRow; note?: ReviewNoteSummary; review?: PrReviewQueueEntry; group: Group; profile: string; focused: boolean; onOpenNote: (path: string) => void; onQueued: () => void }) {
  const { menu, menuNode } = usePrRowMenu(pr, group === "mine" ? "authored" : "reviews", false);
  const canMerge = group === "mine" && !pr.draft && isApprovedPr(pr);
  const status = note
    ? note.verdict ?? "Review note saved."
    : pr.draft ? "Draft." : group === "mine" ? "Your PR." : review?.state === "failed" ? "Review did not finish. Try again." : review?.state === "queued" || review?.state === "running" ? "Review queued. Waiting for the note." : "No review note yet.";
  const tone = group === "ready" ? VERDICT_TONE[verdictKind(note?.verdict)] : undefined;
  const updated = pr.updatedAt ? Date.parse(pr.updatedAt) : Number.NaN;
  const open = note ? () => onOpenNote(note.path) : undefined;
  return (
    <li
      className={styles.thread}
      data-pr
      data-state={group === "ready" ? "needs-you" : undefined}
      data-focused={focused || undefined}
      style={{ ...(tone ? { "--thread-tone": tone } : {}), ...(open ? { cursor: "pointer" } : {}) } as CSSProperties}
      {...menu.bindRow(pr)}
      onClick={(event) => {
        menu.bindRow(pr).onClick(event);
        // Links, buttons and long-press keep their own click; the rest of the row opens the note.
        if (!open || event.defaultPrevented || (event.target as Element).closest("a, button")) return;
        open();
      }}
    >
      <div className={`${styles.threadHead} ${group === "mine" ? workStyles.prHead : ""}`}>
        <a className={styles.prKey} href={pr.url} target="_blank" rel="noopener noreferrer" title={`${pr.repo}#${pr.number}`}>{shortPrLabel(pr.repo, pr.number)}</a>
        {note ? (
          <Link className={styles.title} href={notesPageHref(note.path)} onClick={(event) => {
            if (wantsFullPage(event)) return;
            event.preventDefault();
            onOpenNote(note.path);
          }}>{pr.title}</Link>
        ) : (
          <a className={styles.title} href={pr.url} target="_blank" rel="noopener noreferrer">{pr.title}</a>
        )}
        {/* The verdict's colour is a dot beside its words, in place of a stripe down the row. */}
        <p className={styles.threadReason} title={status}>{tone ? <span className={styles.verdictDot} aria-hidden /> : null}{status}</p>
        {group === "mine" ? <EntityLinkChips kind="pr" id={`${pr.repo}#${pr.number}`} href={pr.url} prRepo={pr.repo} prNumber={pr.number} suppressRepo={pr.repo} className={workStyles.prLinks} /> : null}
      </div>
      <div className={styles.prRail}>
        <span className={styles.prAuthor} title={pr.author ? `Raised by @${pr.author.login}` : undefined}>{pr.author ? `@${pr.author.login}` : ""}</span>
        <span><LinkedPrPills row={pr} /></span>
        <span><PipelinePill links={[{ kind: "pr", href: pr.url }]} /></span>
      </div>
      <span className={styles.threadAge} title={Number.isFinite(updated) ? `Updated ${new Date(updated).toLocaleString("en-GB")}` : undefined}>
        <span className="sr-only">Updated </span>{formatRelative(updated)}
      </span>
      <div className={styles.threadActions}>
        <div className={styles.threadAction}>
          {!note && group !== "mine" ? <div className={styles.threadActionSplit}>
            <QueuePrReviewButton pr={pr} review={review} onQueued={onQueued} />
            <a className="btn btn-ghost" href={pr.url} aria-label="Open PR" target="_blank" rel="noopener noreferrer">PR</a>
          </div> : note || canMerge ? <div className={styles.threadActionSplit}>
            {canMerge ? <MergePrButton url={pr.url} profile={profile} disabled={false} /> : note ? <Link className="btn btn-ghost" href={notesPageHref(note.path)} aria-label="Open review" onClick={(event) => {
              if (wantsFullPage(event)) return;
              event.preventDefault();
              onOpenNote(note.path);
            }}>Review</Link> : null}
            <a className="btn btn-ghost" href={pr.url} aria-label="Open PR" target="_blank" rel="noopener noreferrer">PR</a>
          </div> : <a className="btn btn-ghost" href={pr.url} target="_blank" rel="noopener noreferrer">Open PR</a>}
        </div>
        <RowMenuKebab label={`Actions for ${pr.title}`} onOpen={(x, y) => menu.openAtPoint(x, y, pr)} />
      </div>
      {menuNode}
    </li>
  );
}

export default function WorkReviews() {
  const [query, setQuery] = useState("");
  const [openedPath, setOpenedPath] = useState<string | null>(null);
  const reviewsSlot = useWorkHeader()?.reviewsSlot ?? null;
  const profile = useLive<TaskProfileOverview>("/api/tasks/profiles", { refreshInterval: 0 });
  const profileId = !profile.error && profile.data ? profile.data.active ?? "legacy" : undefined;
  const owned = useOwnedPrs(profileId);
  const requested = useLive<GithubPrsApiPayload>(profileId ? profileKey("/api/github/prs", profileId) : null, { refreshInterval: 60_000 });
  const notes = useLive<{ notes: ReviewNoteSummary[] }>(profileId ? "/api/storyboard/pr-review-notes" : null);
  const queue = useLive<{ reviews: PrReviewQueueEntry[] }>(profileId ? profileKey("/api/github/prs/auto-review?scope=local", profileId) : null, { refreshInterval: 15_000 });

  const groups = useMemo(() => {
    const mine = new Set((requested.data?.authored ?? []).map(prIdentity));
    const isMine = (pr: GithubPrRow) => isViewerPr(pr, mine, requested.data?.viewerLogin);
    const assigned = new Set((requested.data?.assigned ?? requested.data?.reviews ?? []).map(prIdentity));
    const visible = visibleWorkReviewPrs(owned.data?.prs ?? [], requested.data?.reviews ?? [], requested.data?.linked ?? [], requested.data?.authored ?? [], requested.data?.viewerLogin, requested.data?.reviewStates);
    const unique = [...new Map([...visible, ...(requested.data?.assigned ?? [])].map(pr => [prIdentity(pr), pr])).values()];
    const rows = filterPrRows(unique, query)
      // Other people's drafts aren't ready to review; your own are still yours to track.
      .filter((pr) => !pr.draft || isMine(pr) || assigned.has(prIdentity(pr)))
      .sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
    const noteFor = new Map(reviewedPrs(rows, notes.data?.notes ?? [], queue.data?.reviews).map(({ pr, note }) => [pr.url, note]));
    const out: Record<Group, Array<{ pr: GithubPrRow; note?: ReviewNoteSummary }>> = { ready: [], assigned: [], unreviewed: [], mine: [] };
    for (const pr of rows) {
      const note = noteFor.get(pr.url);
      const group: Group = isMine(pr) ? "mine" : note && !pr.draft ? "ready" : assigned.has(prIdentity(pr)) ? "assigned" : "unreviewed";
      out[group].push({ pr, note });
    }
    // Ready: what needs changes first, then a closer look, then approvals; newest first within each.
    out.ready.sort((a, b) => VERDICT_RANK[verdictKind(a.note?.verdict)] - VERDICT_RANK[verdictKind(b.note?.verdict)]);
    return out;
  }, [owned.data?.prs, requested.data, notes.data?.notes, queue.data?.reviews, query]);

  if (profile.error) return <FetchError message="Could not confirm the active task profile." onRetry={() => void profile.mutate()} />;
  if (!profileId) return <SkeletonRows count={3} height={48} variant="list" />;

  const loading = !requested.data && !requested.error && !owned.data && !owned.error;
  const unavailable = [
    ...(requested.error ? ["GitHub PRs"] : [
      ...(requested.data?.sourceErrors?.authored ? ["your PRs"] : []),
      ...(requested.data?.sourceErrors?.reviews ? ["review requests"] : []),
      ...(requested.data?.sourceErrors?.assigned ? ["assigned PRs"] : []),
    ]),
    ...(notes.error ? ["review notes"] : []),
    ...(queue.error ? ["review queue status"] : []),
    ...(owned.error || owned.data?.failedRepos.length ? ["some Owned repositories"] : []),
  ];
  const refreshFailed = unavailable.length > 0 || !!requested.data?.stale;
  const openNote = (path: string) => { setOpenedPath(path); openNoteInPanel(path); };
  const refresh = async () => {
    const prsUrl = profileKey("/api/github/prs?refresh=1", profileId) ?? "/api/github/prs?refresh=1";
    await Promise.all([fetch(prsUrl).then(() => requested.mutate(), () => requested.mutate()), notes.mutate(), owned.mutate(), queue.mutate()]);
  };
  const needChanges = groups.ready.filter(({ note }) => verdictKind(note?.verdict) === "changes").length;
  const approvals = groups.ready.filter(({ note }) => verdictKind(note?.verdict) === "approve").length;

  return (
    <div className="space-y-4">
      {/* On the Work page the refresh sits on the header row, where the board keeps its own status. */}
      {reviewsSlot ? createPortal(<div><RefreshUpdated at={requested.data?.generatedAt} onRefresh={refresh} degraded={refreshFailed} /></div>, reviewsSlot) : null}
      <InlineSearch id="work-pr-search" label="Search pull requests" placeholder="Search PR title, repository or author…" value={query} onChange={setQuery} />
      {refreshFailed ? <div role="status" className="flex items-center gap-2 text-sm text-text-muted">
        <span>{unavailable.length ? `Temporarily unavailable: ${unavailable.join(", ")}.` : "Showing the last loaded PRs while GitHub refreshes."}</span>
        <button type="button" className="btn btn-ghost ml-auto" onClick={() => void refresh()}>Retry</button>
      </div> : null}
      {loading ? <SkeletonRows count={3} height={56} variant="list" /> : null}
      {!loading ? (
        <div className={`thread-groups ${styles.threads}`}>
          {GROUPS.map(({ group, label, hint }) => {
            const items = groups[group];
            // Keep both inbox and authored PRs discoverable even when empty.
            if (items.length === 0 && group !== "ready" && group !== "mine") return null;
            const unavailableGroup = group === "mine"
              ? requested.error || requested.data?.sourceErrors?.authored
              : requested.error || requested.data?.sourceErrors?.reviews || notes.error;
            const pendingGroup = group === "mine" ? !requested.data && !requested.error : !notes.data && !notes.error;
            const rows = items.length ? (
              <ul className={`thread-list ${styles.threadList}`} data-board>
                {items.map(({ pr, note }) => <PrThread key={pr.url} pr={pr} note={note} review={queue.data?.reviews.find(review => review.url === pr.url)} group={group} profile={profileId} focused={!!note && note.path === openedPath} onOpenNote={openNote} onQueued={() => void refresh()} />)}
              </ul>
            ) : pendingGroup ? <SkeletonRows count={1} height={56} variant="list" />
              : <p className="text-sm text-text-muted">{unavailableGroup ? "This list could not be loaded. Retry to check for PRs." : query ? "No PRs match this search." : group === "mine" ? "You have no open PRs." : "Nothing waiting. PRs land here once auto-review has written a note."}</p>;
            return group === "ready" || group === "mine" ? (
              <section key={group} className={`thread-group ${workStyles.reviewGroup}`} aria-label={label}>
                <h3 className="thread-group-head" data-state={group === "ready" ? "needs-you" : undefined}>
                  {label}<span className="thread-count">{items.length}</span>
                  {group === "ready" && needChanges > 0 ? <small data-tone="danger">{needChanges} need changes</small> : null}
                  {group === "ready" && approvals > 0 ? <small data-tone="success">{approvals} to approve</small> : null}
                  <small>{hint}</small>
                </h3>
                {rows}
              </section>
            ) : (
              // Everything else is reference, one line until asked for — same as Done in Threads.
              <details key={group} className={`thread-group ${workStyles.reviewGroup}`}>
                <summary className="thread-group-head">{label}<span className="thread-count">{items.length}</span>{hint ? <small>{hint}</small> : null}</summary>
                {rows}
              </details>
            );
          })}
        </div>
      ) : null}
      <p className="text-xs text-text-subtle">From your <Link className="underline" href="/repos?view=owned">Owned repositories</Link>, PRs assigned to you or requesting your review, and your own.</p>
    </div>
  );
}
