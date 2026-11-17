import { execGh } from "../gh-exec";
import { summarizeChecks, type GhCheckRow } from "./branch-pr";

interface CheckPage { check_runs: GhCheckRow[] }
interface StatusRow extends GhCheckRow { context: string }
interface StatusPage { statuses: StatusRow[] }
type FetchPages = (endpoint: string, cwd: string) => Promise<unknown>;

async function fetchPages(endpoint: string, cwd: string): Promise<unknown> {
  const { stdout } = await execGh(["api", endpoint, "--paginate", "--slurp"], { cwd });
  return JSON.parse(stdout) as unknown;
}

/** Both APIs must be available: partial green data cannot prove a passing commit. */
export async function readCommitChecks(cwd: string, commit: string, fetch: FetchPages = fetchPages, options: { requireSuccessfulCheck?: boolean } = {}) {
  if (!/^[0-9a-f]{7,40}$/.test(commit)) throw new Error("Invalid commit");
  try {
    const [checks, statuses] = await Promise.all([
      fetch(`repos/{owner}/{repo}/commits/${commit}/check-runs?per_page=100&filter=latest`, cwd),
      fetch(`repos/{owner}/{repo}/commits/${commit}/status?per_page=100`, cwd),
    ]);
    if (!Array.isArray(checks) || !checks.length || !checks.every((page: CheckPage) => Array.isArray(page?.check_runs))
      || !Array.isArray(statuses) || !statuses.length || !statuses.every((page: StatusPage) => Array.isArray(page?.statuses))) throw new Error("Incomplete GitHub response");
    const latestStatuses = new Map<string, StatusRow>();
    for (const page of statuses as StatusPage[]) for (const row of page.statuses) {
      if (typeof row?.context !== "string" || !row.context || !["success", "failure", "error", "pending", "expected"].includes(row.state ?? "")) throw new Error("Invalid status context");
      // GitHub returns newest first; an old pending state must not replace a newer success.
      if (!latestStatuses.has(row.context)) latestStatuses.set(row.context, row);
    }
    const checkRows = (checks as CheckPage[]).flatMap((page) => page.check_runs);
    if (checkRows.some((row) => {
      if (!row || typeof row !== "object") return true;
      if (row.status === "completed") return !["success", "neutral", "skipped", "failure", "timed_out", "cancelled", "action_required", "startup_failure", "stale"].includes(row.conclusion ?? "");
      return !["queued", "in_progress", "waiting", "requested", "pending"].includes(row.status ?? "") || row.conclusion != null;
    })) throw new Error("Unknown check outcome");
    const rows: GhCheckRow[] = [...checkRows, ...latestStatuses.values()];
    const { checks: state, checkCounts: counts } = summarizeChecks(rows);
    const successful = checkRows.some((row) => row.status === "completed" && row.conclusion === "success") || [...latestStatuses.values()].some((row) => row.state === "success");
    return { state: options.requireSuccessfulCheck && state === "passing" && !successful ? "pending" as const : state, counts, available: true as const };
  } catch {
    return { state: "none" as const, available: false as const, reason: "github-unavailable" as const };
  }
}
