import { execGhJsonArray } from "../gh-exec";
import { resolveGithubRetryAt } from "../orchestration-batches/github-wait";
import { getGithubLogin } from "../standup/github-merged";

/** Fresh window for an owned-repo PR list. Pollers revalidate in the background after this. */
export const REMOTE_PR_TTL_MS = 5 * 60_000;

export interface GhPrRow {
  number?: number;
  title?: string;
  url?: string;
  author?: { login?: string; name?: string; is_bot?: boolean };
  createdAt?: string;
  updatedAt?: string;
  isDraft?: boolean;
  files?: { path?: string; additions?: number; deletions?: number }[];
  latestReviews?: { author?: { login?: string }; state?: string }[];
  reviewDecision?: string;
  reviewRequests?: { login?: string; name?: string; slug?: string }[];
  statusCheckRollup?: { conclusion?: string; status?: string; state?: string }[];
}

export interface RemotePrRows {
  rows: GhPrRow[];
  login: string | null;
}

type PrCacheEntry = RemotePrRows & {
  expiresAt: number;
  blockedUntil?: number;
  waitAttempt?: number;
  error?: unknown;
  ok?: boolean;
};

const ownershipCache = globalThis as typeof globalThis & {
  __devhubOwnershipPrCache?: Map<string, PrCacheEntry>;
  __devhubOwnershipPrInflight?: Map<string, Promise<RemotePrRows>>;
};
const prCache = ownershipCache.__devhubOwnershipPrCache ??= new Map<string, PrCacheEntry>();
const inflight = ownershipCache.__devhubOwnershipPrInflight ??= new Map<string, Promise<RemotePrRows>>();

const PR_LIST_FIELDS =
  "number,title,url,author,createdAt,updatedAt,isDraft,files,latestReviews,reviewDecision,reviewRequests,statusCheckRollup";

export function resetRemotePrRowCache(): void {
  prCache.clear();
  inflight.clear();
}

/**
 * Open PRs for an owned repo. When any cache exists, this returns immediately
 * (fresh or last-good stale) and revalidates in the background. Failures are
 * cached until the GitHub reset / Retry-After, or an exponential 1–10 min backoff.
 */
export async function loadRemotePrRows(fullName: string): Promise<RemotePrRows> {
  const key = fullName.toLowerCase();
  const now = Date.now();
  const cached = prCache.get(key);

  if (cached?.blockedUntil && cached.blockedUntil > now) {
    if (cached.ok) return snapshot(cached);
    throw cached.error ?? new Error("GitHub request failed");
  }

  if (cached?.ok && cached.expiresAt > now) return snapshot(cached);

  if (cached?.ok) {
    void startFetch(key, fullName);
    return snapshot(cached);
  }

  return startFetch(key, fullName);
}

function snapshot(entry: PrCacheEntry): RemotePrRows {
  return { rows: entry.rows, login: entry.login };
}

function startFetch(key: string, fullName: string): Promise<RemotePrRows> {
  const existing = inflight.get(key);
  if (existing) return existing;
  const pending = fetchRemotePrRows(key, fullName).finally(() => {
    if (inflight.get(key) === pending) inflight.delete(key);
  });
  inflight.set(key, pending);
  return pending;
}

async function fetchRemotePrRows(key: string, fullName: string): Promise<RemotePrRows> {
  try {
    const [login, rows] = await Promise.all([
      getGithubLogin(),
      execGhJsonArray<GhPrRow>([
        "pr", "list", "--repo", fullName, "--state", "open", "--limit", "100", "--json", PR_LIST_FIELDS,
      ]),
    ]);
    const data: RemotePrRows = { rows, login };
    prCache.set(key, { ...data, expiresAt: Date.now() + REMOTE_PR_TTL_MS, ok: true });
    return data;
  } catch (error) {
    const previous = prCache.get(key);
    const retryAt = Date.parse(await resolveGithubRetryAt(error, { waitAttempt: previous?.waitAttempt ?? 0 }));
    const blockedUntil = Number.isFinite(retryAt) ? retryAt : Date.now() + 60_000;
    prCache.set(key, {
      rows: previous?.rows ?? [],
      login: previous?.login ?? null,
      expiresAt: blockedUntil,
      blockedUntil,
      waitAttempt: (previous?.waitAttempt ?? 0) + 1,
      error,
      ok: previous?.ok === true,
    });
    if (previous?.ok) return snapshot(previous);
    throw error;
  }
}
