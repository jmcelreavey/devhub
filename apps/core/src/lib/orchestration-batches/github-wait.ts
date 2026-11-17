import { execGh } from "../gh-exec";
import { isExecTimeout } from "../exec-external";
import type { BatchMember, BatchOperation } from "../../../../../packages/shared/ui-lib/storyboard/batches";

export const GITHUB_WAIT_CAP_MS = 60 * 60 * 1000;
const BACKOFF_MS = [60_000, 120_000, 300_000, 600_000] as const;

const RATE_LIMIT_RE = /api rate limit|rate limit already exceeded|secondary rate limit|exceeded a secondary rate limit|abuse detection/i;
// Status codes count only next to "HTTP"/"status": a bare number also matches PR numbers and `file.ts:563`,
// which parked real failures (a failed commit hook, a Jira error) as an hour-long GitHub wait.
const STATUS_429_RE = /\b(?:http(?:\/[\d.]+)?|status(?: code)?)[\s:]*429\b/i;
const STATUS_5XX_RE = /\b(?:http(?:\/[\d.]+)?|status(?: code)?)[\s:]*5\d\d\b|gateway timeout|bad gateway|service unavailable|internal server error/i;
const NETWORK_RE = /\b(?:ECONNRESET|ENETUNREACH|EAI_AGAIN|ENOTFOUND|ECONNREFUSED|ETIMEDOUT)\b|socket hang up|network (?:error|is )?unreachable|temporarily unavailable|(?:request|connection|handshake|i\/o) time(?:d out|out)|context deadline exceeded|no such host/i;
const RETRY_AFTER_RE = /retry-after:\s*(\d+)/i;
const RESET_UNIX_RE = /(?:x-ratelimit-reset|rate limit reset|reset)[:=\s]+(\d{10,13})/i;

export class BatchGithubWait extends Error {
  readonly retryAt: string;
  constructor(message: string, retryAt: string) {
    super(message);
    this.name = "BatchGithubWait";
    this.retryAt = retryAt;
  }
}

export function isGithubWait(error: unknown): error is BatchGithubWait {
  return error instanceof BatchGithubWait;
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error ?? "");
}

export function isRateLimitError(error: unknown): boolean {
  const text = errorText(error);
  return RATE_LIMIT_RE.test(text) || STATUS_429_RE.test(text);
}

export function isTransientGithubError(error: unknown): boolean {
  if (isExecTimeout(error)) return true;
  const text = errorText(error);
  if (!text.trim()) return false;
  return isRateLimitError(text) || STATUS_5XX_RE.test(text) || NETWORK_RE.test(text);
}

export type GithubWaitFields = Pick<BatchOperation, "retryAt" | "waitStartedAt" | "waitAttempt" | "detail">;

export function isGithubWaitCapExceeded(saved: GithubWaitFields | undefined, error: unknown, now = Date.now()): boolean {
  if (!saved?.waitStartedAt) return false;
  if (now - Date.parse(saved.waitStartedAt) < GITHUB_WAIT_CAP_MS) return false;
  // A known rate-limit reset in the future is still a wait, not a cap.
  if (isRateLimitError(error) && saved.retryAt && Date.parse(saved.retryAt) > now) return false;
  return true;
}

export const githubWaitIo = {
  readRateLimitReset: readGithubRateLimitReset,
};

export async function readGithubRateLimitReset(): Promise<number | null> {
  try {
    const { stdout } = await execGh(["api", "rate_limit"]);
    const parsed = JSON.parse(stdout) as { resources?: Record<string, { remaining?: number; reset?: number }> };
    const graphql = parsed.resources?.graphql;
    const core = parsed.resources?.core;
    if (graphql && graphql.remaining === 0 && graphql.reset) return graphql.reset * 1000;
    if (core && core.remaining === 0 && core.reset) return core.reset * 1000;
    return null;
  } catch {
    return null;
  }
}

function parseRetryAtFromError(error: unknown, now: number): number | null {
  const text = errorText(error);
  const retryAfter = RETRY_AFTER_RE.exec(text);
  if (retryAfter) return now + Number(retryAfter[1]) * 1000;
  const reset = RESET_UNIX_RE.exec(text);
  if (!reset) return null;
  const value = Number(reset[1]);
  return value < 1e12 ? value * 1000 : value;
}

export async function resolveGithubRetryAt(error: unknown, previous?: GithubWaitFields, now = Date.now()): Promise<string> {
  const backoff = BACKOFF_MS[Math.min(previous?.waitAttempt ?? 0, BACKOFF_MS.length - 1)];
  let at = now + backoff;
  const fromError = parseRetryAtFromError(error, now);
  if (fromError) at = Math.max(fromError, now);
  else if (isRateLimitError(error)) {
    const reset = await githubWaitIo.readRateLimitReset();
    if (reset) at = Math.max(reset, now);
  }
  return new Date(at).toISOString();
}

export function formatResumeClock(iso: string): string {
  return new Date(iso).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false });
}

export function githubWaitSummary(operation: { retryAt?: string; detail?: string }): string {
  const when = operation.retryAt ? formatResumeClock(operation.retryAt) : "soon";
  return isRateLimitError(operation.detail)
    ? `Waiting for GitHub rate limit (resumes ~${when})`
    : `Waiting to retry GitHub (resumes ~${when})`;
}

export function githubWaitPending(member: Pick<BatchMember, "operations">, now = Date.now()): boolean {
  const operation = member.operations.findLast((item) => item.state === "waiting");
  return !!operation?.retryAt && Date.parse(operation.retryAt) > now;
}
