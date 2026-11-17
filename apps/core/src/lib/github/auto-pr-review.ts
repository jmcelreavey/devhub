/**
 * Auto agent-review for review-requested PRs (P0).
 *
 * Selection is pure and unit-tested. Starting a review uses the same prompt /
 * note path as the UI "Review with agent" action, on the default AI provider
 * (`startBackgroundAgent`) — never posts a GitHub review comment.
 */
import fs from "node:fs";
import path from "node:path";
import { existingNoteFilePath, parseNoteFile } from "../../../../../packages/shared/vault/note-codec";
import { createHash } from "node:crypto";
import { blocksToSearchText } from "../notes/review-index";
import { getTaskProfileOverview } from "../../domains/tasks/profiles";
import { readAutoPrReviewPrefs } from "./auto-pr-review-prefs";
import { listOwnedRepos } from "../ownership/owned-repos";
import { startBackgroundAgent } from "../agent-runs/background";
import { readAgentRun } from "../agent-runs/store";
import { ensureConventionsFresh } from "../conventions/fresh";
import {
getAutoPrReviewRecord,
wasAlreadyAutoReviewed,
pruneStaleAutoPrReviews,
recordAutoPrReviewStart,
type AutoPrReviewRecord,
} from "./auto-pr-review-state";
import { fetchPrState } from "./pr-state";
import { fetchMyGithubPrs,readGithubPrsListCache,type GithubPrRow } from "./prs";
import { reviewNotePathForPr } from "./review-requested-sort";
import { getNotesDir } from "../notes/dir";
import { pMap } from "../p-limit";
import { withMutex } from "../atomic-write";
import { prNotePath } from "../../../../../packages/shared/ui-lib/pr-note";
import { agentReviewPrompt, agentReviewSessionTitle } from "../../../../../packages/shared/ui-lib/github/review-prompt";

export type AutoReviewSkipReason =
  | "draft"
  | "not-allowlisted"
  | "not-owned"
  | "already-reviewed-head"
  | "note-covers-updatedAt"
  | "concurrency-cap"
  | "dry-run";

export interface AutoReviewCandidate {
  row: GithubPrRow;
  notePath: string;
  reason?: AutoReviewSkipReason;
}

export interface AutoReviewStarted {
  repo: string;
  number: number;
  url: string;
  notePath: string;
  /** Agent run id (CLI providers). */
  runId?: string;
  /** OpenCode session id. */
  sessionId?: string;
  updatedAt?: string;
}

export interface AutoReviewSkipped {
  repo: string;
  number: number;
  url: string;
  reason: AutoReviewSkipReason;
}

export interface AutoReviewError {
  repo: string;
  number: number;
  url: string;
  error: string;
}

export interface AutoReviewResult {
  dryRun: boolean;
  started: AutoReviewStarted[];
  skipped: AutoReviewSkipped[];
  errors: AutoReviewError[];
  /** Present on dry-run: PRs that would have been started. */
  candidates?: AutoReviewCandidate[];
}

export interface SelectAutoReviewInput {
  reviews: readonly GithubPrRow[];
  /** Extra draft URLs for rows whose `draft` flag is unknown (probed via `gh pr view`). */
  draftUrls?: ReadonlySet<string>;
  /** Optional repo allowlist (`owner/repo`). Empty/undefined = all repos. */
  allowlist?: ReadonlySet<string> | null;
  /** Lowercase owner/repo names; null/undefined = unrestricted, empty = none. */
  ownedRepos?: ReadonlySet<string> | null;
  /** Note activity (mtime) keyed by vault path including `.json`. */
  noteActivityByPath?: ReadonlyMap<string, number>;
  /** Prior auto-review starts keyed by PR url. */
  priorByUrl?: ReadonlyMap<string, Pick<AutoPrReviewRecord, "updatedAt" | "headSha">>;
  /** Max reviews to start this pass (1–2 typical). */
  concurrency: number;
}

/** Cap on `gh pr view` probes per pass for rows whose draft flag is unknown. */
const MAX_DRAFT_PROBES = 12;

/** Draft check for a row the list query couldn't classify. Unreachable → not a draft. */
async function probeDraftViaGh(row: GithubPrRow): Promise<boolean> {
  try {
    return (await fetchPrState(row.repo, row.number)).isDraft;
  } catch {
    return false; // the start path surfaces real errors
  }
}

/** Review-requested rows for the endpoint and the poller alike. */
export async function loadAutoReviewQueue(): Promise<Pick<RunAutoPrReviewOptions, "reviews" | "probeDraft">> {
  const payload = readGithubPrsListCache() ?? await fetchMyGithubPrs();
  // An incomplete search is not an authoritative queue for pruning review receipts.
  if (payload.sourceErrors?.reviews) throw new Error(payload.sourceErrors.reviews);
  return { reviews: payload.reviews, probeDraft: probeDraftViaGh };
}

function skipEntry(row: GithubPrRow, reason: AutoReviewSkipReason): AutoReviewSkipped {
  return { repo: row.repo, number: row.number, url: row.url, reason };
}

/**
 * Decide which review-requested PRs to start, which to skip, and why.
 * Does not touch the network — callers supply draft/allowlist/note/prior state.
 */
export function selectAutoReviewCandidates(input: SelectAutoReviewInput): {
  toStart: AutoReviewCandidate[];
  skipped: AutoReviewSkipped[];
} {
  const {
    reviews,
    draftUrls = new Set(),
    allowlist = null,
    ownedRepos = null,
    noteActivityByPath = new Map(),
    priorByUrl = new Map(),
    concurrency,
  } = input;

  const cap = Math.max(1, Math.min(Math.trunc(concurrency) || 1, 8));
  const skipped: AutoReviewSkipped[] = [];
  const eligible: AutoReviewCandidate[] = [];

  for (const row of reviews) {
    if (row.draft === true || draftUrls.has(row.url)) {
      skipped.push(skipEntry(row, "draft"));
      continue;
    }
    if (allowlist && allowlist.size > 0 && !allowlist.has(row.repo)) {
      skipped.push(skipEntry(row, "not-allowlisted"));
      continue;
    }

    if (ownedRepos && !ownedRepos.has(row.repo.toLowerCase())) {
      skipped.push(skipEntry(row, "not-owned"));
      continue;
    }

    const updatedAt = row.updatedAt ?? "";
    const prior = priorByUrl.get(row.url);
    // Once started for this PR URL, never auto-review again (pushes included).
    // Failed runs are omitted from priorByUrl by runAutoPrReview so they can retry.
    if (wasAlreadyAutoReviewed(prior)) {
      skipped.push(skipEntry(row, "already-reviewed-head"));
      continue;
    }

    const noteJsonPath = reviewNotePathForPr(row);
    const noteMs = noteActivityByPath.get(noteJsonPath);
    if (noteMs !== undefined && updatedAt) {
      const prMs = Date.parse(updatedAt);
      if (Number.isFinite(prMs) && noteMs >= prMs) {
        skipped.push(skipEntry(row, "note-covers-updatedAt"));
        continue;
      }
    }

    eligible.push({
      row,
      notePath: prNotePath({ repo: row.repo, number: row.number }),
    });
  }

  const toStart = eligible.slice(0, cap);
  for (const extra of eligible.slice(cap)) {
    skipped.push(skipEntry(extra.row, "concurrency-cap"));
  }
  return { toStart, skipped };
}

/** Parse `DEVHUB_AUTO_PR_REVIEW_REPOS=owner/a,owner/b` (empty = no filter). */
export function parseAutoReviewAllowlist(raw: string | undefined = process.env.DEVHUB_AUTO_PR_REVIEW_REPOS): Set<string> | null {
  const parts = (raw ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return parts.length ? new Set(parts) : null;
}

export function autoReviewConcurrency(raw: string | undefined = process.env.DEVHUB_AUTO_PR_REVIEW_CONCURRENCY): number {
  const n = Number.parseInt(raw ?? "", 10);
  if (!Number.isFinite(n)) return 2;
  return Math.max(1, Math.min(n, 2));
}

/** A failed run is retried on later ticks until it has been tried this often. */
export const MAX_AUTO_REVIEW_ATTEMPTS = 3;

/**
 * Start one review on the default AI provider — same prompt/note path as UI
 * Review with agent. Does not post GitHub review comments.
 */
export async function startPrReviewAgent(opts: {
  row: GithubPrRow;
  notePath: string;
  manual?: boolean;
}): Promise<{ runId?: string; sessionId?: string; artifactToken?: string }> {
  const prior = getAutoPrReviewRecord(opts.row.url);
  const attempt = (prior?.attempts ?? 0) + 1;
  // The dispatch receipt survives a restart, so the expected note receipt must too.
  const artifactToken = prior?.attempts === attempt && prior.artifactToken ? prior.artifactToken
    : createHash("sha256").update(`pr-review:${opts.row.url}:${attempt}`).digest("hex");
  const title = agentReviewSessionTitle(opts.row);
  const prompt = agentReviewPrompt(opts.row.url, opts.notePath, title);
  // Nobody is watching an unattended review, so it can afford to wait for this
  // repo's first conventions run — the review is better for having them. Capped,
  // and a no-op once the repo has been mined recently.
  await ensureConventionsFresh(opts.row.repo, { trigger: "review", waitMs: 90_000 }).catch(() => undefined);
  const started = await startBackgroundAgent({
    prompt: `${prompt}\n\nWrite the complete review via notes MCP to path: ${opts.notePath}. End the saved note with "Review receipt: ${artifactToken}". This receipt ties the saved review to this attempt; the run is incomplete without it.`,
    title,
    cwd: getNotesDir(),
    unattendedReason: opts.manual ? "the user explicitly queued this PR review" : "auto PR review is switched on",
    requestId: `pr-review:${opts.row.url}:${attempt}`,
    activity: { source: "auto-review", action: "pr-review", prUrl: opts.row.url, headSha: opts.row.headSha, repoName: opts.row.repo, notePath: opts.notePath },
  });
  return { runId: started.runId, artifactToken };
}

/** A title, an old note or an empty document is not a completed review. */
export function hasSavedAutoReview(record: Partial<AutoPrReviewRecord>): boolean {
  if (!record.notePath || !record.startedAt) return false;
  const root = getNotesDir();
  const file = path.resolve(root, existingNoteFilePath(root, record.notePath));
  if (!file.startsWith(path.resolve(root) + path.sep)) return false;
  try {
    if (!fs.realpathSync(file).startsWith(fs.realpathSync(root) + path.sep)) return false;
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size > 2_000_000) return false;
    if (!record.artifactToken && stat.mtimeMs < Date.parse(record.startedAt)) return false;
    const blocks = parseNoteFile(fs.readFileSync(file, "utf8"), file);
    if (!Array.isArray(blocks)) return false;
    const text = blocksToSearchText(blocks);
    if (record.artifactToken && !text.includes(record.artifactToken)) return false;
    const body = blocksToSearchText(blocks.filter(block => block && typeof block === "object" && block.type !== "heading"));
    return body.replace(record.artifactToken ?? "", "").replace(/Review receipt:\s*/g, "").replace(/https?:\/\/\S+/g, "").trim().length > 0;
  } catch { return false; }
}

/**
 * A prior start whose agent run failed or was cancelled doesn't count as a
 * review — let it retry, up to MAX_AUTO_REVIEW_ATTEMPTS. Runs pruned from disk
 * still require their saved artefact before they count as done.
 */
export function shouldRetryAutoReview(
  record: Pick<AutoPrReviewRecord, "runId" | "attempts"> & Partial<AutoPrReviewRecord>,
  readRun: typeof readAgentRun = readAgentRun,
): boolean {
  if (!record.runId) return false;
  if ((record.attempts ?? 1) >= MAX_AUTO_REVIEW_ATTEMPTS) return false;
  if (hasSavedAutoReview(record)) return false;
  const state = readRun(record.runId)?.status.state;
  return !state || ["completed", "succeeded", "failed", "cancelled"].includes(state);
}

export interface RunAutoPrReviewOptions {
  reviews: readonly GithubPrRow[];
  /**
   * Checks rows whose `draft` flag is unknown (older list cache, failed meta
   * query). Only the rows about to start are probed. Omitted → unknown = not draft.
   */
  probeDraft?: (row: GithubPrRow) => Promise<boolean>;
  noteActivityByPath?: ReadonlyMap<string, number>;
  dryRun?: boolean;
  /** Override concurrency (else env, capped 1–2). */
  concurrency?: number;
  allowlist?: ReadonlySet<string> | null;
  targetUrl?: string;
  /** Injected for tests. */
  startReview?: typeof startPrReviewAgent;
  /** Injected for tests. */
  retryFailed?: (record: AutoPrReviewRecord) => boolean;
}

/**
 * Select + optionally start auto reviews. Records starts for dedupe.
 * Callers load review-requested rows (already skip-until-updated filtered).
 */
export async function runAutoPrReview(opts: RunAutoPrReviewOptions): Promise<AutoReviewResult> {
  return withMutex("pr-review-pass", () => runReviewPass(opts));
}

async function runReviewPass(opts: RunAutoPrReviewOptions): Promise<AutoReviewResult> {
  const dryRun = opts.dryRun === true;
  const workProfile = getTaskProfileOverview().active ?? "default";
  const ownedRepos = !opts.targetUrl && readAutoPrReviewPrefs().ownedOnly
    ? new Set(listOwnedRepos().map((repo) => repo.fullName.toLowerCase()))
    : null;
  const allowlist = opts.targetUrl ? null : opts.allowlist === undefined ? parseAutoReviewAllowlist() : opts.allowlist;
  const concurrency = opts.concurrency ?? autoReviewConcurrency();
  const reviews = opts.targetUrl ? opts.reviews.filter((row) => row.url === opts.targetUrl) : opts.reviews;

  if (!opts.targetUrl && !dryRun) await pruneStaleAutoPrReviews(opts.reviews);

  const retryFailed = opts.retryFailed ?? ((record: AutoPrReviewRecord) => {
    if (!opts.targetUrl) return shouldRetryAutoReview(record);
    if (hasSavedAutoReview(record)) return false;
    const state = record.runId ? readAgentRun(record.runId)?.status.state : undefined;
    return !state || ["completed", "succeeded", "failed", "cancelled"].includes(state);
  });
  const retryNotePaths = new Set<string>();
  const priorByUrl = new Map(
    reviews
      .map((r) => {
        const rec = getAutoPrReviewRecord(r.url);
        if (rec && retryFailed(rec)) {
          if (rec.notePath) retryNotePaths.add(existingNoteFilePath(getNotesDir(), rec.notePath));
          return null;
        }
        return rec ? ([r.url, rec] as const) : null;
      })
      .filter((x): x is readonly [string, AutoPrReviewRecord] => x !== null),
  );

  // Select, then probe only the chosen rows whose draft flag is unknown; a
  // draft among them frees its slot for the next row, so re-select.
  const draftUrls = new Set<string>();
  const probed = new Set<string>();
  const select = () =>
    selectAutoReviewCandidates({
      reviews,
      draftUrls,
      allowlist,
      ownedRepos,
      noteActivityByPath: new Map([...(opts.noteActivityByPath ?? [])].filter(([notePath]) => !retryNotePaths.has(notePath))),
      priorByUrl,
      concurrency,
    });
  let selection = select();
  const unknownDraft = () =>
    selection.toStart.filter((c) => c.row.draft === undefined && !probed.has(c.row.url)).map((c) => c.row);
  for (let pending = unknownDraft(); opts.probeDraft && pending.length > 0; pending = unknownDraft()) {
    if (probed.size + pending.length > MAX_DRAFT_PROBES) {
      // Out of probe budget: skip what we couldn't check rather than risk a draft.
      pending.forEach((row) => draftUrls.add(row.url));
      selection = select();
      break;
    }
    const probe = opts.probeDraft;
    await pMap(pending, 3, async (row) => {
      probed.add(row.url);
      if (await probe(row)) draftUrls.add(row.url);
    });
    selection = select();
  }
  const { toStart, skipped } = selection;

  if (dryRun) {
    return {
      dryRun: true,
      started: [],
      skipped: [
        ...skipped,
        ...toStart.map((c) => skipEntry(c.row, "dry-run")),
      ],
      errors: [],
      candidates: toStart,
    };
  }

  const startReview = opts.startReview ?? startPrReviewAgent;
  const started: AutoReviewStarted[] = [];
  const errors: AutoReviewError[] = [];

  // Cap parallel OpenCode starts to the same concurrency budget.
  await pMap(toStart, concurrency, async (candidate) => {
    const { row, notePath } = candidate;
    try {
      const { runId, sessionId, artifactToken } = await startReview({ row, notePath, manual: Boolean(opts.targetUrl) });
      await recordAutoPrReviewStart({
        workProfile,
        artifactToken,
        url: row.url,
        updatedAt: row.updatedAt ?? "",
        headSha: row.headSha,
        repo: row.repo,
        number: row.number,
        title: row.title,
        runId,
        sessionId,
        notePath,
        manual: Boolean(opts.targetUrl),
      });
      started.push({
        repo: row.repo,
        number: row.number,
        url: row.url,
        notePath,
        runId,
        sessionId,
        updatedAt: row.updatedAt,
      });
    } catch (err) {
      errors.push({
        repo: row.repo,
        number: row.number,
        url: row.url,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  return { dryRun: false, started, skipped, errors };
}
