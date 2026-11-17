"use client";

import { AlertTriangle, ArrowDown, ArrowDownToLine, ArrowUp, CloudDownload, Copy, FolderGit2, GitBranch, RefreshCw, Search } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { EmptyState, FetchError, SkeletonRows } from "@/components";
import { RepoGitWorkspace } from "@/components/repo-git/RepoGitWorkspace";
import { CHECKOUT_AUTOSTASH, gitFailureMessage, markGitMutation, postGitAction, repoApi } from "@/components/repo-git/shared";
import { ContextMenu, useContextMenu, type ContextMenuGroup } from "@/components/shell/ContextMenu";
import { copyTextToClipboard } from "@/lib/clipboard";
import { useToast } from "@/lib/hooks/use-toast";
import { useRouter } from "@/lib/navigation";
import { jiraBrowseUrl } from "@/lib/utils";
import { needsAttention, relativeAge } from "@/lib/git/overview";
import { useLive } from "@/lib/hooks/use-fetch";
import { useStoredState } from "@/lib/hooks/use-stored-state";
import type { RepoGitOverviewPayload, RepoGitOverviewRepo } from "@shared/repos/types";

type RailFilter = "attention" | "conflicts" | "dirty" | "behind" | "unpushed" | "all";

const FILTERS: { id: RailFilter; label: string }[] = [
  { id: "attention", label: "Needs attention" },
  { id: "conflicts", label: "Conflicts" },
  { id: "dirty", label: "Changed" },
  { id: "behind", label: "Behind" },
  { id: "unpushed", label: "Unpushed" },
  { id: "all", label: "All" },
];

function matchesFilter(repo: RepoGitOverviewRepo, filter: RailFilter): boolean {
  switch (filter) {
    case "attention":
      return needsAttention(repo);
    case "conflicts":
      return repo.conflictCount > 0;
    case "dirty":
      return repo.dirtyCount > 0;
    case "behind":
      return repo.behind > 0;
    case "unpushed":
      return repo.ahead > 0;
    case "all":
      return true;
  }
}

function filterCount(repos: RepoGitOverviewRepo[], filter: RailFilter): number {
  return repos.filter((repo) => matchesFilter(repo, filter)).length;
}

/**
 * Cross-repo Git hub: one rail listing every local clone with its git state,
 * one pane with the full workflow for the selected repo. The pane is the same
 * RepoGitWorkspace used on /repos/:name — this page changes where you enter,
 * not what the workspace does.
 */
const OVERVIEW_CACHE_KEY = "devhub:git-hub:overview";

type SyncAction = "fetch-all" | "pull-all";

interface SyncResult {
  name: string;
  outcome: "fetched" | "pulled" | "up-to-date" | "skipped" | "failed";
  detail?: string;
}

/** `PTF-5468` out of `ptf-5468-finance-if-match`: the ticket a branch was cut for. */
function branchTicket(branch: string | null): string | null {
  const match = branch ? /(?:^|[/_-])([A-Za-z][A-Za-z0-9]{1,9}-\d{1,6})(?=$|[/_-])/.exec(branch) : null;
  return match?.[1] ? match[1].toUpperCase() : null;
}

function readCachedOverview(): RepoGitOverviewPayload | undefined {
  try {
    const raw = window.localStorage.getItem(OVERVIEW_CACHE_KEY);
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as RepoGitOverviewPayload;
    return Array.isArray(parsed.repos) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/** Ask the hub to show a repository; `id` changes per request so a repeat still lands. */
export interface GitHubRequest {
  id: number;
  repo: string;
  tab?: "history" | "changes" | "branches";
  compare?: { base?: string; head?: string; pr?: number; title?: string };
}

export function GitHubPage({ request = null }: { request?: GitHubRequest | null }) {
  // Paint the rail from the last snapshot immediately; the live fetch replaces it.
  const [cachedOverview] = useState(readCachedOverview);
  // The server drops a repo's snapshot when DevHub runs git on it; the poll
  // picks up work done in a terminal. useLive pauses it while the hub is hidden.
  const { data, error, isLoading, mutate } = useLive<RepoGitOverviewPayload>("/api/git/overview", {
    fallbackData: cachedOverview,
    refreshInterval: (latest) => (latest?.sync?.running ? 3_000 : 30_000),
  });
  const toast = useToast();
  const router = useRouter();
  const menu = useContextMenu<RepoGitOverviewRepo>();
  /** Repos with a rail action in flight, and what it is, for the row spinner. */
  const [busy, setBusy] = useState<Record<string, string>>({});
  const [syncing, setSyncing] = useState<SyncAction | null>(null);
  const [selectedName, setSelectedName] = useStoredState<string>(
    "devhub:git-hub:selected",
    "",
    (raw) => raw || undefined,
    String,
  );
  const [filter, setFilter] = useState<RailFilter>("attention");
  const [query, setQuery] = useState("");
  const [refreshing, setRefreshing] = useState(false);

  const repos = useMemo(() => data?.repos ?? [], [data]);
  useEffect(() => {
    if (!data) return;
    try {
      window.localStorage.setItem(OVERVIEW_CACHE_KEY, JSON.stringify(data));
    } catch {
      // private mode / quota — the live fetch still works
    }
  }, [data]);
  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return repos.filter(
      (repo) => matchesFilter(repo, filter) && (!needle || repo.name.toLowerCase().includes(needle)),
    );
  }, [repos, filter, query]);

  // "See changes" on a PR review note, or any other caller, picks the repo.
  // Tracked in state, not a ref: the stored selection is restored in a mount
  // effect, and this has to run after it on every pass to win.
  const [appliedRequest, setAppliedRequest] = useState(0);
  useEffect(() => {
    if (!request || !data || appliedRequest === request.id) return;
    setAppliedRequest(request.id);
    if (!repos.some((repo) => repo.name === request.repo)) {
      toast.error(`No local clone named ${request.repo}.`);
      return;
    }
    setSelectedName(request.repo);
    setFilter("all");
    setQuery("");
  }, [request, data, repos, appliedRequest, setSelectedName, toast]);

  const selected = repos.find((repo) => repo.name === selectedName) ?? null;
  // Keep a valid selection without fighting the user: only auto-pick when the
  // stored repo is gone (deleted/renamed) or nothing was ever selected.
  useEffect(() => {
    if (selected || visible.length === 0) return;
    setSelectedName(visible[0]!.name);
  }, [selected, visible, setSelectedName]);

  async function refreshNow() {
    if (refreshing) return;
    setRefreshing(true);
    try {
      const res = await fetch("/api/git/overview?refresh=1");
      if (res.ok) await mutate((await res.json()) as RepoGitOverviewPayload, { revalidate: false });
    } catch {
      // Leave the last snapshot in place; the rail's age label says how old it is.
    } finally {
      setRefreshing(false);
    }
  }

  /**
   * Fetch every clone, or fast-forward the ones that can take it. The server
   * returns the rescanned overview, so the rail updates in the same response.
   */
  const syncAll = useCallback(async (action: SyncAction, opts?: { silent?: boolean }) => {
    setSyncing(action);
    try {
      const res = await fetch("/api/git/overview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      markGitMutation();
      const json = (await res.json()) as { results?: SyncResult[]; overview?: RepoGitOverviewPayload; error?: string };
      if (!res.ok || !json.results) throw new Error(json.error ?? "Sync failed");
      if (json.overview) await mutate(json.overview, { revalidate: false });
      if (opts?.silent) return;
      const count = (outcome: SyncResult["outcome"]) => json.results!.filter((result) => result.outcome === outcome).length;
      const failed = json.results.filter((result) => result.outcome === "failed");
      const skipped = json.results.filter((result) => result.outcome === "skipped" && result.detail !== "no upstream");
      const parts = action === "fetch-all"
        ? [`Fetched ${count("fetched")} repo${count("fetched") === 1 ? "" : "s"}`]
        : [count("pulled") > 0 ? `Pulled ${count("pulled")} repo${count("pulled") === 1 ? "" : "s"}` : "Nothing to pull"];
      if (skipped.length) parts.push(`${skipped.length} skipped (${[...new Set(skipped.map((result) => result.detail))].join(", ")})`);
      if (failed.length) parts.push(`${failed.length} failed`);
      (failed.length ? toast.error : toast.success)(parts.join(" · "));
      for (const failure of failed.slice(0, 3)) toast.error(`${failure.name}: ${failure.detail ?? "failed"}`);
    } catch (err) {
      if (!opts?.silent) toast.error(err instanceof Error ? err.message : "Sync failed");
    } finally {
      setSyncing(null);
    }
  }, [mutate, toast]);

  /**
   * Fetch all runs on the server, not in this request: it returns at once and
   * the overview carries its progress. The server skips clones fetched in the
   * last ten minutes unless forced, so asking again is nearly free.
   */
  const startFetchAll = useCallback(async (force: boolean) => {
    try {
      const res = await fetch("/api/git/overview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "fetch-all", background: true, force }),
      });
      if (res.ok) void mutate();
    } catch {
      // An unreachable server shows up everywhere else; the counts just stay as they were.
    }
  }, [mutate]);

  // "5 behind" is only as true as the last fetch, so opening the hub tops it up.
  const autoFetched = useRef(false);
  useEffect(() => {
    if (autoFetched.current || !data) return;
    autoFetched.current = true;
    void startFetchAll(false);
  }, [data, startFetchAll]);

  // When a background fetch finishes, the last few repos' counts need one more read.
  const fetchRunning = data?.sync?.running === true;
  const wasFetching = useRef(false);
  useEffect(() => {
    if (wasFetching.current && !fetchRunning) void mutate();
    wasFetching.current = fetchRunning;
  }, [fetchRunning, mutate]);

  /** One git action on one repo from the rail's context menu. */
  const runRepoAction = useCallback(async (
    repo: RepoGitOverviewRepo,
    label: string,
    steps: Record<string, unknown>[],
    done: string,
  ) => {
    setBusy((prev) => ({ ...prev, [repo.name]: label }));
    try {
      for (const body of steps) {
        const result = await postGitAction(repoApi(repo.name, "/branches"), body, { signal: AbortSignal.timeout(180_000) });
        if (!result.ok) throw new Error(gitFailureMessage(result));
      }
      toast.success(`${repo.name}: ${done}`);
    } catch (err) {
      toast.error(`${repo.name}: ${err instanceof Error ? err.message : "failed"}`);
    } finally {
      setBusy((prev) => {
        const next = { ...prev };
        delete next[repo.name];
        return next;
      });
      void mutate();
    }
  }, [mutate, toast]);

  const menuTarget = menu.target;
  const menuGroups = useMemo((): ContextMenuGroup[] => {
    const repo = menuTarget;
    if (!repo) return [];
    const inFlight = Boolean(busy[repo.name]);
    const base = repo.defaultBranch ?? null;
    const onBase = base !== null && repo.branch === base;
    return [
      {
        id: "sync",
        items: [
          {
            id: "pull",
            label: repo.behind > 0 ? `Pull ${repo.behind} commit${repo.behind === 1 ? "" : "s"}` : "Pull",
            description: "Fast-forward only; local changes are stashed and re-applied.",
            icon: <ArrowDownToLine size={12} />,
            disabled: inFlight || !repo.upstream,
            disabledReason: !repo.upstream ? "no upstream" : undefined,
            onSelect: () => void runRepoAction(repo, "Pulling", [{ action: "pull" }], "pulled"),
          },
          {
            id: "fetch",
            label: "Fetch",
            icon: <CloudDownload size={12} />,
            disabled: inFlight,
            onSelect: () => void runRepoAction(repo, "Fetching", [{ action: "fetch" }], "fetched"),
          },
        ],
      },
      {
        id: "branch",
        items: [
          {
            id: "switch-base",
            label: base ? `Switch to ${base}` : "Switch to default branch",
            description: "Your changes come with you.",
            icon: <GitBranch size={12} />,
            disabled: inFlight || !base || onBase,
            disabledReason: !base ? "unknown" : onBase ? "already on it" : undefined,
            onSelect: () => void runRepoAction(repo, "Switching", [{ action: "checkout", branch: base, ...CHECKOUT_AUTOSTASH }], `on ${base}`),
          },
          {
            id: "switch-base-pull",
            label: base ? `Switch to ${base} and pull` : "Switch to default branch and pull",
            icon: <ArrowDownToLine size={12} />,
            disabled: inFlight || !base,
            disabledReason: !base ? "unknown" : undefined,
            onSelect: () =>
              void runRepoAction(
                repo,
                "Updating",
                [...(onBase ? [] : [{ action: "checkout", branch: base, ...CHECKOUT_AUTOSTASH }]), { action: "fetch" }, { action: "pull" }],
                `${base} is up to date`,
              ),
          },
        ],
      },
      {
        id: "open",
        items: [
          { id: "repo-page", label: "Open repo page", icon: <FolderGit2 size={12} />, onSelect: () => router.push(`/repos/${encodeURIComponent(repo.name)}`) },
          {
            id: "copy-path",
            label: "Copy path",
            icon: <Copy size={12} />,
            onSelect: async () => {
              try {
                await copyTextToClipboard(repo.path);
                toast.success("Path copied");
              } catch (err) {
                toast.error(err instanceof Error ? err.message : "Couldn’t copy the path.");
              }
            },
          },
        ],
      },
    ];
  }, [menuTarget, busy, runRepoAction, router, toast]);

  const requested = request !== null && selected !== null && request.repo === selected.name;
  // Work that is still uncommitted on the requested branch is not in any
  // commit range, so show the working tree instead of an empty comparison.
  const compareRefs =
    requested && request.compare && !(!request.compare.pr && selected.branch === request.compare.head && selected.dirtyCount > 0)
      ? request.compare
      : null;

  const attentionCount = filterCount(repos, "attention");
  const behindCount = filterCount(repos, "behind");

  if (error && !data) {
    return (
      <div className="git-hub git-hub-loading">
        <FetchError message={error.message} onRetry={() => void mutate()} />
      </div>
    );
  }
  if (isLoading && !data) {
    return (
      <div className="git-hub git-hub-loading">
        <SkeletonRows count={8} />
      </div>
    );
  }

  return (
    <div className="git-hub">
      <aside className="git-hub-rail" aria-label="Repositories">
        <div className="git-hub-rail-head">
          <label className="git-hub-search">
            <Search size={13} aria-hidden />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={`Filter ${repos.length} repo${repos.length === 1 ? "" : "s"}…`}
              aria-label="Filter repositories"
              spellCheck={false}
            />
          </label>
          <button
            type="button"
            className="btn btn-ghost git-hub-refresh"
            onClick={() => void startFetchAll(true)}
            disabled={syncing !== null || fetchRunning}
            title="Fetch all: update every repository's remote branches"
            aria-label="Fetch all repositories"
          >
            <CloudDownload size={13} className={fetchRunning ? "git-hub-pulse" : undefined} aria-hidden />
          </button>
          <button
            type="button"
            className="btn btn-ghost git-hub-refresh"
            onClick={() => void syncAll("pull-all")}
            disabled={syncing !== null}
            title={`Pull all: fast-forward every repository that is behind${behindCount > 0 ? ` (${behindCount})` : ""}. Diverged branches are left alone.`}
            aria-label="Pull all repositories"
          >
            <ArrowDownToLine size={13} className={syncing === "pull-all" ? "git-hub-pulse" : undefined} aria-hidden />
          </button>
          <button
            type="button"
            className="btn btn-ghost git-hub-refresh"
            onClick={() => void refreshNow()}
            disabled={refreshing}
            title="Rescan every repository"
            aria-label="Rescan repositories"
          >
            <RefreshCw size={13} className={refreshing ? "animate-spin" : undefined} aria-hidden />
          </button>
        </div>

        <div className="git-hub-filters" role="group" aria-label="Filter repositories by git state">
          {FILTERS.map((entry) => {
            const count = filterCount(repos, entry.id);
            const active = filter === entry.id;
            return (
              <button
                key={entry.id}
                type="button"
                className="git-hub-filter"
                data-active={active || undefined}
                data-zero={(!active && count === 0) || undefined}
                onClick={() => setFilter(entry.id)}
                aria-pressed={active}
              >
                {entry.label}
                <span className="git-hub-filter-count">{count}</span>
              </button>
            );
          })}
        </div>

        <ul className="git-hub-list">
          {visible.map((repo) => {
            const ticket = branchTicket(repo.branch);
            return (
            <li key={repo.name} className="git-hub-item" {...menu.bindRow(repo)}>
              <button
                type="button"
                className="git-hub-row"
                data-active={repo.name === selected?.name || undefined}
                onClick={() => setSelectedName(repo.name)}
                title={repo.path}
              >
                <span className="git-hub-row-main">
                  <span className="git-hub-row-name">{repo.name}</span>
                  <span className="git-hub-row-branch">
                    <GitBranch size={10} aria-hidden />
                    {repo.branch ?? "detached"}
                    {repo.ahead > 0 ? (
                      <span className="git-hub-pill" data-kind="ahead" title={`${repo.ahead} unpushed`}>
                        <ArrowUp size={9} aria-hidden />
                        {repo.ahead}
                      </span>
                    ) : null}
                    {repo.behind > 0 ? (
                      <span className="git-hub-pill" data-kind="behind" title={`${repo.behind} behind`}>
                        <ArrowDown size={9} aria-hidden />
                        {repo.behind}
                      </span>
                    ) : null}
                  </span>
                </span>
                <span className="git-hub-row-meta">
                  {repo.error ? (
                    <span className="git-hub-pill" data-kind="conflict" title="git status failed or timed out — state unknown">
                      ?
                    </span>
                  ) : null}
                  {repo.conflictCount > 0 ? (
                    <span className="git-hub-pill" data-kind="conflict" title={`${repo.conflictCount} conflicted`}>
                      <AlertTriangle size={9} aria-hidden />
                      {repo.conflictCount}
                    </span>
                  ) : null}
                  {repo.dirtyCount > 0 ? (
                    <span className="git-hub-pill" data-kind="dirty" title={`${repo.dirtyCount.toLocaleString()} changed`}>
                      ±{repo.dirtyCount.toLocaleString()}
                    </span>
                  ) : null}
                  {busy[repo.name] ? (
                    <span className="git-hub-row-age" role="status">
                      <RefreshCw size={10} className="animate-spin" aria-hidden /> {busy[repo.name]}…
                    </span>
                  ) : (
                    <span className="git-hub-row-age">{relativeAge(repo.lastActivityMs)}</span>
                  )}
                </span>
              </button>
              {ticket ? (
                <a
                  className="git-hub-ticket"
                  href={jiraBrowseUrl(ticket)}
                  target="_blank"
                  rel="noreferrer"
                  title={`Open ${ticket} in Jira`}
                >
                  {ticket}
                </a>
              ) : null}
            </li>
            );
          })}
          {visible.length === 0 ? (
            <li className="git-hub-list-empty">
              {repos.length === 0
                ? "No repositories in the scan folder."
                : "Nothing matches this filter."}
            </li>
          ) : null}
        </ul>

        <footer className="git-hub-rail-foot">
          {attentionCount > 0
            ? `${attentionCount} repo${attentionCount === 1 ? "" : "s"} need attention`
            : "Everything is pushed and clean"}
          {syncing === "pull-all" ? <span> · pulling…</span> : null}
          {fetchRunning && data?.sync ? <span> · fetching remotes {data.sync.done}/{data.sync.total}</span> : null}
          {data ? <time dateTime={data.scannedAt}> · scanned {relativeAge(Date.parse(data.scannedAt)) === "now" ? "just now" : `${relativeAge(Date.parse(data.scannedAt))} ago`}</time> : null}
        </footer>
      </aside>

      <ContextMenu
        open={menuTarget !== null}
        position={menu.position}
        onClose={menu.close}
        label={menuTarget ? `Actions for ${menuTarget.name}` : "Repository actions"}
        groups={menuGroups}
      />

      <section className="git-hub-main" aria-label="Selected repository">
        {selected ? (
          <RepoGitWorkspace
            key={requested ? `${selected.name}:${request.id}` : selected.name}
            repoName={selected.name}
            repoPath={selected.path}
            dirtyCount={selected.dirtyCount}
            unpushedCount={selected.ahead}
            onMutate={() => void mutate()}
            variant="page"
            hideTrigger
            initialTab={requested ? (compareRefs ? "history" : request.tab ?? "changes") : undefined}
            compareRequest={requested && compareRefs ? { id: request.id, ...compareRefs } : null}
          />
        ) : (
          <div className="git-hub-main-empty">
            <EmptyState
              icon={<GitBranch size={32} />}
              title="Pick a repository"
              subtitle="The rail lists every local clone. Select one to open its git workspace."
            />
          </div>
        )}
      </section>
    </div>
  );
}
