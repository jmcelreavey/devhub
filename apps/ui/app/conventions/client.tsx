"use client";

import { Suspense, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "@/lib/navigation";
import { ScrollText, Settings2 } from "lucide-react";
import { EmptyState, FetchError, SearchInput, SkeletonRows } from "@/components";
import { useLive } from "@/lib/hooks/use-fetch";
import type { ConventionsSummary } from "../../../../packages/shared/ui-lib/conventions/types";
import { formatRelative } from "@/lib/utils";
import { type OverviewPayload } from "./api";
import { ConventionsSettings } from "./ConventionsSettings";
import { RepoConventions } from "./RepoConventions";
import { RepoScopeFilter, useRepoInsightScope, type RepoInsightScope } from "@/components/repos/RepoScopeFilter";
import Link from "@/lib/navigation";

interface RepoRow {
  repo: string;
  summary: ConventionsSummary | null;
  mining: boolean;
}

function RepoListItem({ row, selected, onSelect }: { row: RepoRow; selected: boolean; onSelect: () => void }) {
  const [owner, name] = row.repo.split("/");
  const { summary } = row;
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-current={selected ? "true" : undefined}
      className="flex w-full items-center justify-between gap-2 rounded-[var(--radius)] px-3 py-2 text-left hover:bg-[var(--bg-elevated)]"
      style={{ background: selected ? "var(--accent-dim)" : undefined }}
    >
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm text-text">
          <span className="text-text-muted">{owner}/</span>
          {name}
        </span>
        {/* Badges sit under the name, not beside it: beside, they ate the row and truncated the repo to "sig…". */}
        <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-text-muted">
          <span>
            {row.mining
              ? "Learning…"
              : summary?.lastRunOk === false
                ? "Last run failed"
                : summary?.lastMinedAt
                  ? `Learned ${formatRelative(Date.parse(summary.lastMinedAt))}`
                  : "Not learned yet"}
          </span>
          {summary && summary.active > 0 ? <span className="badge badge-muted">{summary.active} active</span> : null}
        </span>
      </span>
    </button>
  );
}

function ConventionsPage({ embedded }: { embedded: boolean }) {
  const router = useRouter();
  const params = useSearchParams();
  const [query, setQuery] = useState("");
  const [showSettings, setShowSettings] = useState(false);
  const [showRepos, setShowRepos] = useState(false);
  const [scope, setScope] = useRepoInsightScope();

  const { data, error, isLoading, mutate } = useLive<OverviewPayload>("/api/conventions", {
    refreshInterval: 0,
  });

  const rows = useMemo<RepoRow[]>(() => {
    if (!data) return [];
    const mining = new Set(data.mining);
    const mined: RepoRow[] = data.repos.map((summary) => ({
      repo: summary.repo,
      summary,
      mining: mining.has(summary.repo.toLowerCase()),
    }));
    const known = new Set(mined.map((row) => row.repo.toLowerCase()));
    const candidates = new Map([...data.candidates, ...data.ownedRepos].map((repo) => [repo.toLowerCase(), repo]));
    const untouched: RepoRow[] = [...candidates.values()].filter((repo) => !known.has(repo.toLowerCase())).map((repo) => ({
      repo,
      summary: null,
      mining: mining.has(repo.toLowerCase()),
    }));
    mined.sort((a, b) => (b.summary?.active ?? 0) - (a.summary?.active ?? 0) || a.repo.localeCompare(b.repo));
    return [...mined, ...untouched];
  }, [data]);

  const needle = query.trim().toLowerCase();
  const requested = params.get("repo") ?? "";
  const ownedNames = new Set(data?.ownedRepos.map((repo) => repo.toLowerCase()) ?? []);
  // Explicit links remain useful even when they point outside the saved scope.
  const activeScope = requested && data && !ownedNames.has(requested.toLowerCase()) ? "all" : scope;
  const scoped = activeScope === "owned" ? rows.filter((row) => ownedNames.has(row.repo.toLowerCase())) : rows;
  const visible = needle ? scoped.filter((row) => row.repo.toLowerCase().includes(needle)) : scoped;
  const minedRows = visible.filter((row) => row.summary !== null);
  const untouchedRows = visible.filter((row) => row.summary === null);
  const selected = requested || scoped[0]?.repo || "";

  const changeScope = (next: RepoInsightScope): void => {
    setScope(next);
    setQuery("");
    if (!requested) return;
    const nextParams = new URLSearchParams(params.toString());
    nextParams.delete("repo");
    const query = nextParams.toString();
    const path = embedded ? "/repos" : "/conventions";
    router.replace(query ? `${path}?${query}` : path, { scroll: false });
  };

  const select = (repo: string): void => {
    const path = embedded ? "/repos?view=conventions&repo=" : "/conventions?repo=";
    router.replace(`${path}${encodeURIComponent(repo)}`, { scroll: false });
    setShowRepos(false);
  };

  return (
    <div className={embedded ? undefined : "page-wrapper"}>
      <header className="mb-5 flex items-start justify-between gap-3">
        <div className="min-w-0">
          {embedded ? <h2 className="page-title">Conventions</h2> : <h1 className="page-title">Conventions</h1>}
          <div className="page-subtitle" style={{ color: "var(--text-muted)" }}>
            The rules agents use when reviewing and creating PRs in your repos.
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            className="btn btn-ghost text-xs min-h-11 sm:min-h-8"
            aria-expanded={showSettings}
            onClick={() => setShowSettings((v) => !v)}
          >
            <Settings2 size={12} /> Settings
          </button>
        </div>
      </header>

      {showSettings ? <ConventionsSettings onClose={() => setShowSettings(false)} /> : null}

      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <RepoScopeFilter value={activeScope} onChange={changeScope} ownedCount={data?.ownedRepos.length} allCount={data ? rows.length : undefined} />
        <Link href="/repos?view=owned" className="inline-flex min-h-11 items-center text-xs text-text-muted hover:text-text sm:min-h-8">Manage owned repos</Link>
      </div>

      {error && !data ? <FetchError message={error.message} onRetry={() => void mutate()} /> : null}
      {isLoading && !data ? <SkeletonRows count={5} height={44} variant="list" /> : null}

      {data ? (
        scoped.length === 0 ? (
          <EmptyState
            icon={<ScrollText size={16} />}
            title={activeScope === "owned" ? "No owned repos yet" : "No repos to learn from yet"}
            subtitle={activeScope === "owned" ? "Add the repos you look after to see their conventions here." : "Clone a GitHub repo, or add an owned repo. Rules are learned as you review and create PRs."}
            action={activeScope === "owned" ? <Link href="/repos?view=owned" className="btn btn-primary text-xs">Add owned repos</Link> : undefined}
          />
        ) : (
          <div className="grid gap-5 lg:grid-cols-[18rem_minmax(0,1fr)]">
            <nav aria-label="Repositories with conventions" className="min-w-0">
              {selected ? (
                <div className="lg:hidden">
                  <button
                    type="button"
                    className="btn btn-ghost text-xs min-h-11"
                    aria-expanded={showRepos}
                    aria-controls="conventions-repo-list"
                    onClick={() => setShowRepos((value) => !value)}
                  >
                    {showRepos ? "Hide repo list" : "Change repo"}
                  </button>
                </div>
              ) : null}
              <div id="conventions-repo-list" className={selected && !showRepos ? "hidden lg:block" : ""}>
                <SearchInput value={query} onChange={setQuery} placeholder="Filter repos" wrapperClassName="mb-2" />
                <div className="max-h-40 overflow-y-auto overscroll-contain space-y-0.5 lg:max-h-[calc(100dvh-16rem)]">
                  {minedRows.map((row) => (
                    <RepoListItem key={row.repo} row={row} selected={row.repo.toLowerCase() === selected.toLowerCase()} onSelect={() => select(row.repo)} />
                  ))}
                  {untouchedRows.length > 0 ? (
                    <p className="px-3 pb-1 pt-3 text-xs font-medium text-text-muted">Not learned yet</p>
                  ) : null}
                  {untouchedRows.map((row) => (
                    <RepoListItem key={row.repo} row={row} selected={row.repo.toLowerCase() === selected.toLowerCase()} onSelect={() => select(row.repo)} />
                  ))}
                  {visible.length === 0 ? <p className="px-3 py-2 text-xs text-text-muted">{`No repo matches “${query}”.`}</p> : null}
                </div>
              </div>
            </nav>
            <div className="min-w-0 lg:border-l lg:border-border lg:pl-5">
              {selected ? (
                <RepoConventions key={selected} repo={selected} />
              ) : (
                <EmptyState
                  icon={<ScrollText size={16} />}
                  title="Pick a repo"
                  subtitle="Choose a repo to see its active rules, rejected candidates and the evidence behind each decision."
                />
              )}
            </div>
          </div>
        )
      ) : null}
    </div>
  );
}

export default function ConventionsClient({ embedded = false }: { embedded?: boolean } = {}) {
  // useSearchParams needs a boundary so the rest of the page can prerender.
  return (
    <Suspense fallback={<SkeletonRows count={5} height={44} variant="list" />}>
      <ConventionsPage embedded={embedded} />
    </Suspense>
  );
}
