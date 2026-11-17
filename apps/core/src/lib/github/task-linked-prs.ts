/**
 * Fill review-state pills for PRs linked from tasks or board cards that the
 * authored/review list did not already include (e.g. an approved PR the
 * viewer authored earlier). One batched GraphQL lookup, same list TTL,
 * capped, and skipped when GitHub is rate-limiting.
 */
import type { GithubPrRow, GithubPrsApiPayload } from "../../../../../packages/shared/github/pr-types";
import type { LinkedPrRef } from "./linked-prs";
import type { PrListMeta, PrListMetaLookup } from "./prs";

export const TASK_LINKED_PR_LIMIT = 50;

export function isGithubRateLimitMessage(message?: string | null): boolean {
  return Boolean(message && /rate limit|\b429\b|secondary rate/i.test(message));
}

export function knownPrUrls(payload: GithubPrsApiPayload): Set<string> {
  const urls = new Set<string>();
  for (const row of [
    ...payload.authored,
    ...payload.reviews,
    ...(payload.linked ?? []),
    ...(payload.recentlyReviewed ?? []),
    ...(payload.taskLinked ?? []),
  ]) {
    if (row.url) urls.add(row.url);
  }
  for (const snapshot of payload.feedbackPrs ?? []) {
    if (snapshot.url) urls.add(snapshot.url);
  }
  return urls;
}

/** Refs not already represented in the list payload, capped so one query stays bounded. */
export function missingLinkedPrRefs(
  refs: readonly LinkedPrRef[],
  payload: GithubPrsApiPayload,
  limit = TASK_LINKED_PR_LIMIT,
): LinkedPrRef[] {
  const known = knownPrUrls(payload);
  const out: LinkedPrRef[] = [];
  const seen = new Set<string>();
  for (const ref of refs) {
    if (!ref.url || known.has(ref.url) || seen.has(ref.url)) continue;
    seen.add(ref.url);
    out.push(ref);
    if (out.length >= limit) break;
  }
  return out;
}

export function rowFromLinkedMeta(ref: LinkedPrRef, meta: PrListMeta | undefined): GithubPrRow | null {
  if (!meta) return null;
  const raw = (meta.feedback?.state ?? "").toLowerCase();
  const prState = raw === "merged" || raw === "closed" || raw === "open" ? raw : undefined;
  return {
    repo: ref.repo,
    number: ref.number,
    title: ref.title ?? "",
    url: ref.url,
    ...(prState ? { prState } : {}),
    ...(meta.reviewDecision ? { reviewDecision: meta.reviewDecision } : {}),
    mergeable: meta.mergeable,
    ...(meta.approved ? { approved: true } : {}),
    draft: meta.draft,
    checks: meta.checks,
    checkCounts: meta.checkCounts,
  };
}

/**
 * Fetch reviewDecision + state for linked PRs missing from the list.
 * Skips the GitHub call when rate-limited and never invents a row without meta
 * (that would present a stale "Awaiting review").
 */
/**
 * Approved, merged, or closed rows the list payload already fetched but
 * {@link present} will hide from authored/reviews. Pills still need them.
 */
export function carryHiddenLinkedRows(
  refs: readonly LinkedPrRef[],
  rows: readonly GithubPrRow[],
  isHidden: (row: GithubPrRow) => boolean,
): GithubPrRow[] {
  const wanted = new Set(refs.map((ref) => ref.url));
  const out: GithubPrRow[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    if (!row.url || !wanted.has(row.url) || !isHidden(row) || seen.has(row.url)) continue;
    seen.add(row.url);
    out.push(row);
  }
  return out;
}

export async function resolveTaskLinkedPrs(input: {
  payload: GithubPrsApiPayload;
  refs: readonly LinkedPrRef[];
  previous?: readonly GithubPrRow[] | null;
  /** Fresh rows already fetched with this enrich (e.g. approved authored PRs). */
  knownRows?: readonly GithubPrRow[] | null;
  fetchMeta: (rows: GithubPrRow[]) => Promise<PrListMetaLookup>;
  rateLimited?: boolean;
}): Promise<GithubPrRow[]> {
  const previous = [...(input.previous ?? [])];
  const known = [...(input.knownRows ?? [])];
  const knownUrls = new Set(known.map((row) => row.url));
  const mergeKnown = (rows: GithubPrRow[]): GithubPrRow[] => {
    const byUrl = new Map(rows.map((row) => [row.url, row]));
    for (const row of known) byUrl.set(row.url, row);
    return [...byUrl.values()];
  };
  if (input.rateLimited) return mergeKnown(previous);
  // Ignore previous taskLinked when deciding what to fetch so a stale cached
  // row (e.g. Awaiting review) can be refreshed from GraphQL. Rows already
  // fetched in this enrich (knownRows) are not refetched.
  const toFetch = missingLinkedPrRefs(input.refs, { ...input.payload, taskLinked: [] }).filter(
    (ref) => !knownUrls.has(ref.url),
  );
  if (toFetch.length === 0) return mergeKnown(previous);
  try {
    const stubs: GithubPrRow[] = toFetch.map((ref) => ({
      repo: ref.repo,
      number: ref.number,
      title: ref.title ?? "",
      url: ref.url,
    }));
    const meta = await input.fetchMeta(stubs);
    if (meta.rateLimited || isGithubRateLimitMessage(meta.warning)) return mergeKnown(previous);
    const byUrl = new Map(previous.map((row) => [row.url, row]));
    for (const ref of toFetch) {
      const row = rowFromLinkedMeta(ref, meta.get(ref.url));
      if (row) byUrl.set(row.url, row);
    }
    return mergeKnown([...byUrl.values()]);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (isGithubRateLimitMessage(message)) return mergeKnown(previous);
    return mergeKnown(previous);
  }
}
