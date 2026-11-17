/**
 * PRs attached to this DevHub by an auto review, a review note, an agent run,
 * or a task link — including ones the viewer does not author or own.
 */
import fs from "node:fs";
import path from "node:path";
import { parseGithubPrRef, parseGithubPrUrl } from "../../../../../packages/shared/ui-lib/entity-links/parse-pr";
import { isOpenUnapprovedPr, prIdentity } from "../../../../../packages/shared/ui-lib/github/actionable-prs";
import type { GithubPrRow, GithubPrsApiPayload } from "../../../../../packages/shared/github/pr-types";
import { listAutoPrReviewRecords } from "./auto-pr-review-state";
import { listAgentRuns } from "../agent-runs/store";
import { getReviewNoteIndex } from "../notes/review-index-server";
import { getActiveTasksDir, getNotesDir } from "../content/dirs";
import { readItems } from "../../domains/tasks/store";
import { canonicalPrUrl } from "../../domains/tasks/ready-linked-prs";
import { listOrchestrations } from "../storyboard/orchestration-store";

export type LinkedPrSource = "auto-review" | "task";

export interface LinkedPrRef {
  url: string;
  repo: string;
  number: number;
  title?: string;
  sources: LinkedPrSource[];
}

function canonicalUrl(raw: string | undefined): { url: string; repo: string; number: number } | null {
  const text = raw?.trim() ?? "";
  if (!text) return null;
  const parsed = parseGithubPrUrl(text) ?? parseGithubPrRef(text);
  if (!parsed) return null;
  return { url: `https://github.com/${parsed.repo}/pull/${parsed.number}`, repo: parsed.repo, number: parsed.number };
}

function add(
  byUrl: Map<string, LinkedPrRef>,
  raw: string | undefined,
  source: LinkedPrSource,
  extras?: { repo?: string; number?: number; title?: string },
): void {
  const parsed = canonicalUrl(raw) ?? (extras?.repo && extras.number
    ? canonicalUrl(`https://github.com/${extras.repo}/pull/${extras.number}`)
    : null);
  if (!parsed) return;
  const prior = byUrl.get(parsed.url);
  if (prior) {
    if (!prior.sources.includes(source)) prior.sources.push(source);
    if (!prior.title && extras?.title) prior.title = extras.title;
    return;
  }
  byUrl.set(parsed.url, {
    url: parsed.url,
    repo: parsed.repo,
    number: parsed.number,
    ...(extras?.title ? { title: extras.title } : {}),
    sources: [source],
  });
}

/** Pure merge of the attached-PR sources. Dedupes by canonical GitHub URL. */
export function collectLinkedPrRefs(input: {
  autoReviews?: Array<{ url?: string; repo?: string; number?: number; title?: string }>;
  agentRuns?: Array<{ prUrl?: string; action?: string; title?: string; repoName?: string }>;
  taskUrls?: string[];
  noteUrls?: string[];
}): LinkedPrRef[] {
  const byUrl = new Map<string, LinkedPrRef>();
  for (const row of input.autoReviews ?? []) {
    add(byUrl, row.url, "auto-review", { repo: row.repo, number: row.number, title: row.title });
  }
  for (const url of input.noteUrls ?? []) add(byUrl, url, "auto-review");
  for (const run of input.agentRuns ?? []) {
    const review = run.action === "review" || run.action === "pr-review";
    add(byUrl, run.prUrl, review ? "auto-review" : "task", { repo: run.repoName, title: run.title });
  }
  for (const url of input.taskUrls ?? []) add(byUrl, url, "task");
  return [...byUrl.values()];
}

function taskPrUrlsFromDisk(): string[] {
  const urls = new Set<string>();
  try {
    for (const task of readItems(getActiveTasksDir())) {
      for (const link of task.links ?? []) {
        if (link.kind !== "pr") continue;
        const url = canonicalPrUrl(link.href) ?? canonicalPrUrl(link.id);
        if (url) urls.add(url);
      }
    }
  } catch { /* A missing tasks dir must not take the PR list down. */ }
  try {
    const dir = path.join(getNotesDir(), ".config", "task-agent-runs");
    for (const name of fs.readdirSync(dir)) {
      if (!name.endsWith(".json")) continue;
      try {
        const file = JSON.parse(fs.readFileSync(path.join(dir, name), "utf8")) as { runs?: Array<{ prUrl?: string }> };
        for (const run of file.runs ?? []) {
          const url = canonicalPrUrl(run.prUrl);
          if (url) urls.add(url);
        }
      } catch { /* skip one unreadable sidecar */ }
    }
  } catch { /* no sidecars yet */ }
  return [...urls];
}

function boardPrUrlsFromDisk(): string[] {
  const urls = new Set<string>();
  try {
    const { records } = listOrchestrations();
    for (const record of records) {
      const url = canonicalPrUrl(record.terminal?.prUrl);
      if (url) urls.add(url);
    }
  } catch { /* A missing storyboard dir must not take the PR list down. */ }
  return [...urls];
}

/** Local attached-PR refs. Never throws. */
export function loadLinkedPrRefs(): LinkedPrRef[] {
  try {
    return collectLinkedPrRefs({
      autoReviews: listAutoPrReviewRecords(),
      agentRuns: listAgentRuns(500).map((run) => ({
        prUrl: run.spec.activity?.prUrl,
        action: run.spec.activity?.action,
        title: run.spec.title,
        repoName: run.spec.activity?.repoName,
      })),
      taskUrls: [...taskPrUrlsFromDisk(), ...boardPrUrlsFromDisk()],
      noteUrls: getReviewNoteIndex().flatMap((note) => note.prUrls ?? []),
    });
  } catch {
    return [];
  }
}

/**
 * Hydrate attached refs into rows from the live GitHub lists only.
 * Historical notes and task links must not invent assumed-open rows or the
 * default PR list fills with stale PRs.
 */
export function hydrateLinkedPrs(refs: readonly LinkedPrRef[], known: readonly GithubPrRow[]): GithubPrRow[] {
  const byId = new Map(known.map((row) => [prIdentity(row), row]));
  const byUrl = new Map(known.map((row) => [row.url, row]));
  const rows: GithubPrRow[] = [];
  const seen = new Set<string>();
  for (const ref of refs) {
    const id = prIdentity(ref);
    if (seen.has(id)) continue;
    const row = byId.get(id) ?? byUrl.get(ref.url);
    if (!row || !isOpenUnapprovedPr(row)) continue;
    seen.add(id);
    rows.push({ ...row });
  }
  return rows;
}

/**
 * Live authored/review-requested rows, plus history-tab rows that already have
 * enough state for {@link isOpenUnapprovedPr}. Recently-reviewed rows usually
 * only know `prState: "open"` — a missing decision is not treated as approved,
 * so using them as-is would put a signed-off PR back in Work Reviews.
 */
function liveQueueRows(payload: GithubPrsApiPayload): GithubPrRow[] {
  const history = (payload.recentlyReviewed ?? []).filter((row) =>
    row.prState === "closed" || row.prState === "merged" || Boolean(row.reviewDecision),
  );
  return [...payload.authored, ...payload.reviews, ...(payload.assigned ?? []), ...history];
}

/** Attach hydrated linked PRs, excluding ones already in the authored list. */
export function attachLinkedPrs(
  payload: GithubPrsApiPayload,
  refs: readonly LinkedPrRef[] = loadLinkedPrRefs(),
): GithubPrsApiPayload {
  const known = liveQueueRows(payload);
  const authoredIds = new Set(payload.authored.map(prIdentity));
  const linked = hydrateLinkedPrs(refs, known).filter((row) => !authoredIds.has(prIdentity(row)));
  return { ...payload, linked };
}
