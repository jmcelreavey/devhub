import type { TaskPrState } from "@shared/tasks/agent-runs";
import { parseGithubPrUrl } from "../../../../packages/shared/ui-lib/entity-links/parse-pr";

export function jiraTaskHref(taskId: string): string {
  const params = new URLSearchParams({ tab: "jira", task: taskId });
  return `/work?${params.toString()}`;
}

export function prWorkLink(url: string, state?: TaskPrState): { href: string; label: string; state?: TaskPrState } | null {
  if (!url) return null;
  const parsed = parseGithubPrUrl(url);
  return { href: url, label: parsed ? `PR #${parsed.number}` : "PR", ...(state ? { state } : {}) };
}
