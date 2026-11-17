"use client";

import type { RepoGitOverviewPayload } from "@shared/repos/types";
import { useLive } from "@/lib/hooks/use-fetch";
import { repoLinkMatches } from "../../../../packages/shared/ui-lib/repos/repo-link-match";

export function RepoChipStatus({ repoId }: { repoId: string }) {
  const { data, error } = useLive<RepoGitOverviewPayload>("/api/git/overview");
  const repo = data?.repos.find((item) => repoLinkMatches(repoId, item.name, null));
  const unavailable = error || repo?.error;

  if (!data && !unavailable) {
    return <span className="repo-chip-status skeleton" aria-hidden style={{ width: "2ch", height: "1em" }} />;
  }
  if (unavailable) {
    return <span className="repo-chip-status" title="Git status unavailable"><span aria-hidden>?</span><span className="sr-only">Git status unavailable</span></span>;
  }
  if (!repo) return null;

  const counts = [
    { value: repo.dirtyCount, symbol: "±", label: `${repo.dirtyCount} changed file${repo.dirtyCount === 1 ? "" : "s"}` },
    { value: repo.ahead, symbol: "↑", label: `${repo.ahead} commit${repo.ahead === 1 ? "" : "s"} ahead of ${repo.upstream ?? "upstream"}` },
    { value: repo.behind, symbol: "↓", label: `${repo.behind} commit${repo.behind === 1 ? "" : "s"} behind ${repo.upstream ?? "upstream"}` },
  ].filter((count) => count.value > 0);
  if (counts.length === 0) return null;

  const summary = [repo.branch, ...counts.map((count) => count.label)].filter(Boolean).join(" · ");
  return (
    <span className="repo-chip-status" title={summary}>
      <span className="sr-only">{summary}</span>
      {counts.map((count) => <span key={count.symbol} aria-hidden>{count.symbol}{count.value.toLocaleString()}</span>)}
    </span>
  );
}
