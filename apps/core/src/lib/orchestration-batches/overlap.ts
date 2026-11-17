import type { BatchMember } from "../../../../../packages/shared/ui-lib/storyboard/batches";
import { execGh } from "../gh-exec";

const ADVISORY_ID = /\b(?:CVE-\d{4}-\d{4,}|GHSA(?:-[a-z0-9]{4}){3})\b/gi;
const JIRA_KEY = /^[A-Z][A-Z0-9_]*-\d+$/;
const RECENT_DAYS = 30;

export interface OverlapSearchItem {
  html_url?: string;
  title?: string;
  body?: string | null;
  state?: string;
  user?: { login?: string };
  pull_request?: { merged_at?: string | null };
}

/** CVE and GHSA identifiers in a task's title or brief: the shared key teammates' PRs for the same fix will carry. */
export function advisoryIds(text: string): string[] {
  const ids = [...text.matchAll(ADVISORY_ID)].map(([id]) => /^ghsa/i.test(id) ? `GHSA${id.slice(4).toLowerCase()}` : id.toUpperCase());
  return [...new Set(ids)].slice(0, 5);
}

/** Someone else's open or merged PR on the same advisory. PRs naming this task's own Jira key, or its own PR, are ours. */
export function overlapGaps(items: OverlapSearchItem[], own: { jiraKey?: string; prUrl?: string }, ids: string[]): string[] {
  const ownKey = own.jiraKey && JIRA_KEY.test(own.jiraKey) ? new RegExp(`\\b${own.jiraKey}\\b`, "i") : null;
  return items.filter((item) => {
    if (!item.html_url || item.html_url === own.prUrl) return false;
    if (item.state === "closed" && !item.pull_request?.merged_at) return false;
    return !ownKey?.test(`${item.title ?? ""}\n${item.body ?? ""}`);
  }).slice(0, 3).map((item) => {
    const state = item.pull_request?.merged_at ? `merged ${item.pull_request.merged_at.slice(0, 10)}` : "open";
    return `Possible duplicate work: ${item.title ?? "a pull request"} (${item.html_url}, ${state}) also covers ${ids.join(", ")}. Check with ${item.user?.login ?? "its author"} before continuing.`;
  });
}

/**
 * Searches the member's repository for other PRs on the same advisory, opened or merged in the last 30 days.
 * Advisory only: a failed search is logged and treated as no overlap, so GitHub being down never blocks a batch.
 */
export async function findOverlapGaps(member: Pick<BatchMember, "title" | "repo" | "jira" | "pr">, brief = ""): Promise<string[]> {
  const ids = advisoryIds(`${member.title}\n${brief}`);
  if (!ids.length || !member.repo?.destination) return [];
  const since = new Date(Date.now() - RECENT_DAYS * 86_400_000).toISOString().slice(0, 10);
  const query = `repo:${member.repo.destination} is:pr updated:>=${since} ${ids.map((id) => `"${id}"`).join(" OR ")}`;
  try {
    const { stdout } = await execGh(["api", `/search/issues?per_page=20&q=${encodeURIComponent(query)}`], { timeoutMs: 15_000 });
    const items = (JSON.parse(stdout) as { items?: OverlapSearchItem[] }).items ?? [];
    return overlapGaps(items, { jiraKey: member.jira?.key, prUrl: member.pr?.url }, ids);
  } catch (error) {
    console.warn("[batch-overlap] GitHub search failed; continuing without an overlap check", error);
    return [];
  }
}
