import { githubScreen } from "../integrations/screen-data";
import { fetchPrFeedbackMeta, fetchPrListMetaByUrl, readGithubPrsListCache, readStaleGithubPrsListCache, writeGithubPrsListCache, type GithubPrRow, type GithubPrsApiPayload } from "./prs";
import { sortReviewRequestedPrs } from "./review-requested-sort";
import { listSkippedPrs } from "./skipped-prs";
import { isGithubCliAuthenticated, mapGithubCliError } from "../gh-exec";
import { getGithubLogin } from "../standup/github-merged";
import { reviewNoteActivityByPath } from "../notes/review-index-server";
import { isClosedOrMerged, isOpenUnapprovedPr, visiblePrQueue } from "../../../../../packages/shared/ui-lib/github/actionable-prs";
import { attachLinkedPrs, loadLinkedPrRefs } from "./linked-prs";
import { carryHiddenLinkedRows, isGithubRateLimitMessage, resolveTaskLinkedPrs } from "./task-linked-prs";
import { pMap } from "../p-limit";
import { SUBPROCESS_CONCURRENCY } from "../standup/config";

function sortReviews(rows: GithubPrRow[]): GithubPrRow[] {
  return sortReviewRequestedPrs(rows, reviewNoteActivityByPath());
}

function withoutSkippedPrs(payload: GithubPrsApiPayload): GithubPrsApiPayload {
  const skipped = new Set(listSkippedPrs().map((pr) => pr.url));
  return { ...payload, authored: payload.authored.filter((pr) => !skipped.has(pr.url)), reviews: payload.reviews.filter((pr) => !skipped.has(pr.url)), assigned: payload.assigned?.filter((pr) => !skipped.has(pr.url)) };
}

/** Keep open authored PRs available to merge; peer queues only contain outstanding reviews. */
function present(payload: GithubPrsApiPayload): GithubPrsApiPayload {
  const visible = withoutSkippedPrs(payload);
  return attachLinkedPrs({
    ...visible,
    reviewStates: visible.reviewStates ?? [...visible.authored, ...visible.reviews, ...(visible.assigned ?? [])],
    authored: visible.authored.filter((pr) => !isClosedOrMerged(pr)),
    reviews: sortReviews(visiblePrQueue(visible.reviews)),
    assigned: visible.assigned?.filter((pr) => !isClosedOrMerged(pr)),
  });
}

let enrichment: { generation: string | undefined; promise: Promise<GithubPrsApiPayload> } | undefined;

async function enrich(base: GithubPrsApiPayload): Promise<GithubPrsApiPayload> {
  try {
    const rows = [...base.authored, ...base.reviews, ...(base.assigned ?? [])];
    const meta = await fetchPrListMetaByUrl(rows);
    const withMeta = (row: GithubPrRow): GithubPrRow => {
      const details = meta.get(row.url);
      return details ? { ...row, ...details, reviewDecision: details.reviewDecision } : row;
    };
    const metadata: GithubPrsApiPayload = {
      ...base,
      authored: base.authored.map(withMeta),
      reviews: base.reviews.map(withMeta),
      assigned: base.assigned?.map(withMeta),
      reviewStates: (base.reviewStates ?? rows).map(withMeta),
    };
    const refs = loadLinkedPrRefs();
    const taskLinked = await resolveTaskLinkedPrs({
      payload: metadata,
      refs,
      previous: base.taskLinked,
      knownRows: carryHiddenLinkedRows(refs, [...metadata.authored, ...metadata.reviews], (row) => !isOpenUnapprovedPr(row)),
      fetchMeta: fetchPrListMetaByUrl,
      rateLimited: Boolean(meta.rateLimited) || isGithubRateLimitMessage(meta.warning),
    });
    // Board pills need current PR state before unrelated repository and review-history checks finish.
    if (readGithubPrsListCache()?.generatedAt === base.generatedAt) writeGithubPrsListCache(withoutSkippedPrs({ ...metadata, taskLinked }));
    const feedback = await fetchPrFeedbackMeta().catch(() => null);
    const warnings = [meta.warning, feedback?.warning, !feedback ? "PR feedback is unavailable. Retry to refresh it." : undefined].filter((value): value is string => !!value);
    const archived = new Set<string>();
    await pMap([...new Set(rows.map(row => row.repo))], SUBPROCESS_CONCURRENCY, async repo => {
      try { if (await githubScreen.archived(repo)) archived.add(repo); }
      catch { warnings.push("Some repository status is unavailable. Retry to refresh it."); }
    });
    let recentlyReviewed = base.recentlyReviewed ?? [];
    try {
      const login = await getGithubLogin();
      if (login) recentlyReviewed = await githubScreen.recentlyReviewed(login, new Set(rows.map(row => row.url)));
    } catch { warnings.push("Recent reviews are unavailable. The last loaded reviews are kept."); }
    const draft: GithubPrsApiPayload = {
      ...metadata,
      authored: metadata.authored.filter(row => !archived.has(row.repo)),
      reviews: sortReviews(metadata.reviews.filter(row => !archived.has(row.repo))),
      assigned: metadata.assigned?.filter(row => !archived.has(row.repo)),
      feedbackPrs: feedback ? [...feedback.values()].flatMap(item => item.feedback ? [item.feedback] : []) : base.feedbackPrs ?? [],
      recentlyReviewed,
    };
    const warning = [...new Set(warnings)].join(" ") || undefined;
    const payload: GithubPrsApiPayload = {
      ...draft, detailsState: warning ? "partial" : "ready", detailsWarning: warning, taskLinked,
    };
    // A late request must not replace a newer refresh or resurrect a skipped PR.
    if (readGithubPrsListCache()?.generatedAt === base.generatedAt) writeGithubPrsListCache(withoutSkippedPrs(payload));
    return present(payload);
  } catch (error) {
    const partial: GithubPrsApiPayload = { ...withoutSkippedPrs(base), detailsState: "partial", detailsWarning: mapGithubCliError(error).error };
    if (readGithubPrsListCache()?.generatedAt === base.generatedAt) writeGithubPrsListCache(partial);
    return present(partial);
  }
}

function startEnrichment(base: GithubPrsApiPayload): Promise<GithubPrsApiPayload> {
  if (!enrichment || enrichment.generation !== base.generatedAt) {
    const pending = { generation: base.generatedAt, promise: enrich(base) };
    enrichment = pending;
    void pending.promise.finally(() => { if (enrichment === pending) enrichment = undefined; });
  }
  return enrichment.promise;
}

let baseLoad: Promise<GithubPrsApiPayload> | undefined;
let refreshInFlight: Promise<unknown> | undefined;

function startBackgroundRefresh() {
  if (refreshInFlight || baseLoad) return;
  const pending = loadBaseGithubPrsList(true).finally(() => { if (refreshInFlight === pending) refreshInFlight = undefined; });
  refreshInFlight = pending;
}

export async function loadGithubPrsList(details = false, refresh = false): Promise<GithubPrsApiPayload> {
  const fresh = readGithubPrsListCache();
  const cached = fresh ?? readStaleGithubPrsListCache();
  if (cached) {
    if (refresh || !fresh) startBackgroundRefresh();
    if (cached.detailsState === "pending") void startEnrichment(cached);
    const payload: GithubPrsApiPayload = { ...present(cached), cached: true, configured: true, ...(fresh ? {} : { stale: true }) };
    return details && (payload.detailsState === "pending" || payload.detailsState === "partial")
      ? startEnrichment(payload) : payload;
  }
  // Work and the notification badge mount together; share their initial GitHub searches.
  baseLoad ??= loadBaseGithubPrsList().finally(() => { baseLoad = undefined; });
  const base = await baseLoad;
  return details && base.configured && (base.detailsState === "pending" || base.detailsState === "partial")
    ? startEnrichment(base) : base;
}

/** Current PR list without starting a GitHub fetch or enrichment. */
export function peekGithubPrsList(): GithubPrsApiPayload | null {
  const cached = readGithubPrsListCache();
  const payload = cached ?? readStaleGithubPrsListCache();
  if (!payload) return null;
  return { ...present(payload), cached: true, configured: true, stale: !cached || Boolean(payload.stale) };
}

async function loadBaseGithubPrsList(force = false): Promise<GithubPrsApiPayload> {
  if (!force) {
    if (!await isGithubCliAuthenticated()) return { configured: false, authored: [], reviews: [], recentlyReviewed: [] };
    const cached = readGithubPrsListCache();
    if (cached) {
      if (cached.detailsState === "pending") void startEnrichment(cached);
      return { ...present(cached), cached: true, configured: true };
    }
  } else if (!await isGithubCliAuthenticated()) {
    const stale = readGithubPrsListCache() ?? readStaleGithubPrsListCache();
    if (!stale) return { configured: false, authored: [], reviews: [], recentlyReviewed: [] };
    return { ...present(stale), cached: true, configured: true, stale: !readGithubPrsListCache() };
  }
  try {
    const result = await githubScreen.prs({ includeDetails: false });
    const previous = readStaleGithubPrsListCache();
    // A failed search must not erase its last successful results. Successful empty searches do.
    const authored = result.sourceErrors?.authored ? previous?.authored ?? [] : result.authored;
    const reviews = result.sourceErrors?.reviews ? previous?.reviews ?? [] : result.reviews;
    const assigned = result.sourceErrors?.assigned || result.sourceErrors?.reviews
      ? [...new Map([...(previous?.assigned ?? []), ...(result.assigned ?? [])].map(row => [row.url, row])).values()]
      : result.assigned;
    const payload: GithubPrsApiPayload = {
      generatedAt: new Date().toISOString(), configured: true, viewerLogin: result.viewerLogin ?? previous?.viewerLogin,
      sourceErrors: result.sourceErrors,
      authored: authored.map(row => ({ ...previous?.authored.find(old => old.url === row.url), ...row })),
      reviews: sortReviews(reviews.map(row => ({ ...previous?.reviews.find(old => old.url === row.url), ...row }))),
      assigned: assigned?.map(row => ({ ...previous?.assigned?.find(old => old.url === row.url), ...row })),
      reviewStates: [...authored, ...reviews, ...(assigned ?? [])],
      feedbackPrs: previous?.feedbackPrs ?? [],
      recentlyReviewed: previous?.recentlyReviewed ?? [],
      taskLinked: previous?.taskLinked ?? [],
      detailsState: "pending", cached: false,
    };
    writeGithubPrsListCache(payload);
    void startEnrichment(payload);
    return present(payload);
  } catch (error) {
    const mapped = mapGithubCliError(error);
    const stale = mapped.status >= 500 ? readStaleGithubPrsListCache() : null;
    if (!stale) throw error;
    return { ...present(stale), cached: true, stale: true, configured: true, warning: `${mapped.error} Showing the last cached PR list.` };
  }
}
