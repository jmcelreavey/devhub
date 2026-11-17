"use client";

import { lazy, memo, Suspense, useCallback, useEffect, useMemo, useRef, useState, useTransition, type KeyboardEvent } from "react";
import Link from "@/lib/navigation";
import { useHistory, useSearchParams } from "@/lib/navigation";
import { Columns3, GitPullRequest, MoreHorizontal, Ticket } from "lucide-react";
import { TaskDetailProvider } from "@/components/storyboard/TaskDetailProvider";
import { BatchSelectionProvider } from "@/components/storyboard/BatchWorkbench";
import { WorkHeaderContext, type WorkHeader } from "@/components/storyboard/WorkHeaderSlot";
import { useWorkReviewCount } from "./use-review-count";
import { FetchError } from "@/components/ui/FetchError";
import { SkeletonRows } from "@/components/ui/SkeletonRows";
import { useLive } from "@/lib/hooks/use-fetch";
import type { SetupGateStatus } from "../../../../packages/shared/ui-lib/navigation/nav";
import type { TaskProfileOverview } from "@shared/tasks/profile-types";
import { jiraBrowseUrl } from "@/lib/utils";
import { openInBrowser } from "@/lib/desktop/bridge";
import { canonicalWorkHref, resolveWorkTab, type WorkTab } from "@/lib/storyboard/work-target";
import styles from "./Work.module.css";

function WorkTabSkeleton({ tab }: { tab: WorkTab }) {
  if (tab === "board") {
    return (
      <div role="status" aria-label="Loading board">
        <SkeletonRows count={5} height={64} variant="list" />
      </div>
    );
  }
  const label = tab === "jira" ? "Loading Jira tickets" : "Loading work";
  return <div role="status" aria-label={label}><SkeletonRows count={tab === "jira" ? 5 : 4} height={tab === "jira" ? 64 : 52} variant="list" /></div>;
}

function WorkLoading() {
  return <WorkTabSkeleton tab="board" />;
}

const StoryboardBoard = lazy(() => import("@/app/storyboard/client").then((module) => ({ default: module.StoryboardBoard })));
const WorkReviews = lazy(() => import("./WorkReviews"));
const TicketsPage = lazy(() => import("@/components/jira/TicketsPage"));

const BoardPane = memo(function BoardPane() {
  return <StoryboardBoard embedded />;
});
const ReviewsPane = memo(function ReviewsPane() {
  return <WorkReviews />;
});

function preloadWorkTab(id: WorkTab) {
  if (id === "board") void import("@/app/storyboard/client");
  else if (id === "reviews") void import("./WorkReviews");
  else if (id === "jira") void import("@/components/jira/TicketsPage");
}

interface LinkedTicket {
  key: string;
  summary: string;
  status: { name: string };
  issuetype?: string;
}

async function fetchLinkedTicket(url: string): Promise<LinkedTicket | null> {
  const response = await fetch(url, { signal: AbortSignal.timeout(60_000) });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Jira returned ${response.status}`);
  return response.json() as Promise<LinkedTicket>;
}

function LinkedTicketView({ ticketKey, onClear }: { ticketKey: string; onClear: () => void }) {
  const valid = ticketKey.length <= 100 && /^[A-Z][A-Z0-9]+-\d+$/.test(ticketKey);
  const { data, error, mutate } = useLive<LinkedTicket | null>(
    valid ? `/api/jira/ticket/${encodeURIComponent(ticketKey)}` : null,
    { refreshInterval: 0, fetcher: fetchLinkedTicket, keepPreviousData: false },
  );

  return (
    <div className={styles.embedded}>
      <div className="page-header">
        <h2 className="page-title">Linked Jira ticket</h2>
        <button type="button" className="btn btn-ghost" onClick={onClear}>View assigned tickets</button>
      </div>
      {!valid ? <p role="alert">This Jira ticket link is invalid.</p>
        : error ? <FetchError message="Couldn't load this Jira ticket." onRetry={() => void mutate()} />
        : data === undefined ? <WorkLoading />
        : data === null ? <p role="status">This Jira ticket couldn’t be found or is unavailable.</p>
        : <div className="card card-body space-y-2">
          <a href={jiraBrowseUrl(data.key)} className="text-accent hover:underline" target="_blank" rel="noopener noreferrer" onClick={(event) => {
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            event.preventDefault();
            void openInBrowser(jiraBrowseUrl(data.key));
          }}>{data.key}</a>
          <p>{data.summary}</p>
          <p className="text-sm text-text-muted">{data.issuetype ? `${data.issuetype} · ` : ""}{data.status.name}</p>
        </div>}
    </div>
  );
}

const WORK_TABS = [
  { id: "board", label: "Board", icon: Columns3 },
  { id: "reviews", label: "PR reviews", icon: GitPullRequest },
  { id: "jira", label: "Jira", icon: Ticket },
] as const;

/** The pages reached now and then (reports, QA lab) share one menu, so they do not hold the header's main slot. */
function WorkMore() {
  return (
    <details className={styles.reports}>
      <summary className="btn btn-ghost" aria-label="More Work pages" title="Reports and QA lab">
        <MoreHorizontal size={16} aria-hidden />
      </summary>
      <div className={styles.reportsMenu} role="menu" aria-label="More Work pages">
        <Link role="menuitem" href="/review">Weekly review</Link>
        <Link role="menuitem" href="/review/rep">Daily rep</Link>
        <Link role="menuitem" href="/qa">QA lab</Link>
      </div>
    </details>
  );
}

export default function WorkPage({ initialTab = "board" }: { initialTab?: WorkTab } = {}) {
  const searchParams = useSearchParams();
  const history = useHistory();
  const ticket = searchParams.get("ticket");
  const requestedProfile = searchParams.get("taskProfile") ?? searchParams.get("profile");
  const tab = resolveWorkTab(searchParams, initialTab);
  const [uiTab, setUiTab] = useState<WorkTab>(tab);
  const [visited, setVisited] = useState<ReadonlySet<WorkTab>>(() => new Set([tab]));
  const [, startTransition] = useTransition();
  const tabsRef = useRef<HTMLDivElement>(null);
  const profileRequired = requestedProfile !== null && searchParams.has("task");
  const profile = useLive<TaskProfileOverview>("/api/tasks/profiles", { refreshInterval: 5000, keepPreviousData: false });
  const activeProfile = profile.data ? profile.data.active ?? "legacy" : undefined;
  const profileMismatch = profileRequired && activeProfile !== undefined && requestedProfile !== activeProfile;
  const profileReady = !!profile.data && !profile.error && !profileMismatch;
  const { data: setup, error: setupError, mutate: refreshSetup } = useLive<SetupGateStatus>("/api/setup/status", { refreshInterval: 0 });
  const reviewCount = useWorkReviewCount(profileReady ? activeProfile : undefined);
  // Jira is intake only, so it is a button on the board rather than a standing tab. Its tab shows while it is open, to say where you are.
  const visibleTabs = WORK_TABS.filter((item) => item.id !== "jira" || tab === "jira" || uiTab === "jira");
  const [headerSlot, setHeaderSlot] = useState<HTMLElement | null>(null);
  const [reviewsSlot, setReviewsSlot] = useState<HTMLElement | null>(null);
  const jiraConnected = !!setup?.jira;
  const openJira = useCallback(() => {
    const params = new URLSearchParams(window.location.search);
    params.set("tab", "jira");
    history.push(`?${params.toString()}${window.location.hash}`, null);
  }, [history]);
  const workHeader = useMemo<WorkHeader>(() => ({ slot: headerSlot, reviewsSlot, openJira: jiraConnected ? openJira : undefined }), [headerSlot, reviewsSlot, jiraConnected, openJira]);

  useEffect(() => {
    const href = canonicalWorkHref("/work", searchParams.toString());
    if (href && href !== `/work${searchParams.toString() ? `?${searchParams}` : ""}`) {
      history.replace(href, null);
    }
  }, [searchParams, history]);

  useEffect(() => {
    setUiTab(tab);
    setVisited((current) => current.has(tab) ? current : new Set([...current, tab]));
  }, [tab]);
  useEffect(() => {
    tabsRef.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [uiTab]);
  useEffect(() => {
    const preload = () => {
      for (const id of ["board", "reviews", "jira"] as const) preloadWorkTab(id);
    };
    const ric = globalThis.requestIdleCallback;
    if (typeof ric === "function") {
      const id = ric(preload, { timeout: 4000 });
      return () => cancelIdleCallback(id);
    }
    const id = globalThis.setTimeout(preload, 1200);
    return () => clearTimeout(id);
  }, []);

  function changeTab(next: WorkTab) {
    if (next === uiTab) return;
    setUiTab(next);
    startTransition(() => {
      setVisited((current) => current.has(next) ? current : new Set([...current, next]));
      const params = new URLSearchParams(searchParams.toString());
      if (next === "board") params.delete("tab");
      else params.set("tab", next);
      if (next !== "jira") params.delete("ticket");
      history.push(`?${params.toString()}${window.location.hash}`, null);
    });
  }

  function clearTicket() {
    const params = new URLSearchParams(searchParams.toString());
    params.delete("ticket");
    params.set("tab", "jira");
    history.push(`?${params.toString()}${window.location.hash}`, null);
  }

  function onTabKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const nextIndex = event.key === "ArrowRight" ? (index + 1) % visibleTabs.length
      : event.key === "ArrowLeft" ? (index + visibleTabs.length - 1) % visibleTabs.length
      : event.key === "Home" ? 0
      : event.key === "End" ? visibleTabs.length - 1
      : null;
    if (nextIndex === null) return;
    event.preventDefault();
    const next = visibleTabs[nextIndex];
    changeTab(next.id);
    tabsRef.current?.querySelector<HTMLButtonElement>(`#work-tab-${next.id}`)?.focus();
  }

  function renderTab(id: WorkTab) {
    if (id === "reviews") return <ReviewsPane />;
    if (!profileReady && (profile.error || profileMismatch || (profileRequired && !profile.data))) {
      return profile.error ? <FetchError message="Couldn't confirm the active task profile." onRetry={() => void profile.mutate()} />
        : profileMismatch ? <p role="alert" className="tone-panel tone-panel--warning">This link belongs to task profile {requestedProfile}; the active profile is {activeProfile}. Switch profiles to open it.</p>
        : <WorkTabSkeleton tab={id} />;
    }
    if (id === "board") return <BoardPane />;
    return setup?.jira ? ticket !== null ? <LinkedTicketView ticketKey={ticket} onClear={clearTicket} />
      : <div className={styles.embedded}><TicketsPage embedded boardIntake={false} /></div>
      : setup === undefined && !setupError ? <WorkLoading />
      : !setupError ? <p className={styles.empty}>Connect Jira in <Link href="/setup" className="text-accent hover:underline">Setup</Link> to see your tickets.</p> : null;
  }

  return (
    <BatchSelectionProvider key={activeProfile ?? "loading"} profile={activeProfile ?? ""}>
    <div className={`page-wrapper ${styles.page}`}>
      {/* One row: title, tabs, then the board's status and the overflow menu. The tabs already say what the page holds. */}
      <div className={styles.header}>
      <h1 className={`page-title ${styles.title}`}>Work</h1>
      <div ref={tabsRef} className={styles.tabs} role="tablist" aria-label="Work views">
        {visibleTabs.map(({ id, label, icon: Icon }, index) => (
          <button key={id} id={`work-tab-${id}`} type="button" role="tab"
            aria-selected={uiTab === id} aria-controls={`work-panel-${id}`}
            tabIndex={uiTab === id ? 0 : -1} className={styles.tab}
            onPointerEnter={() => preloadWorkTab(id)}
            onClick={() => changeTab(id)} onKeyDown={(event) => onTabKeyDown(event, index)}>
            <Icon size={15} aria-hidden />
            {label}
            {id === "reviews" && reviewCount ? <span className={styles.count} aria-label={`${reviewCount} ready for you`}>{reviewCount}</span> : null}
          </button>
        ))}
      </div>
      <div className={styles.headerRight}>
        <div ref={setHeaderSlot} className={styles.headerSlot} hidden={uiTab !== "board"} />
        <div ref={setReviewsSlot} className={styles.headerSlot} hidden={uiTab !== "reviews"} />
        <WorkMore />
      </div>
      </div>
      {uiTab !== "board" && setupError && <FetchError message="Couldn't check the Jira connection." onRetry={() => void refreshSetup()} bare />}
      <WorkHeaderContext.Provider value={workHeader}>
      <TaskDetailProvider>
        {visibleTabs.map(({ id }) => {
          const active = id === uiTab;
          const ready = visited.has(id);
          return (
            <div key={id} id={`work-panel-${id}`} role="tabpanel" aria-labelledby={`work-tab-${id}`} hidden={!active} tabIndex={active ? 0 : undefined} className={styles.panel}>
              <Suspense fallback={<WorkTabSkeleton tab={id} />}>
                {ready ? renderTab(id) : active ? <WorkTabSkeleton tab={id} /> : null}
              </Suspense>
            </div>
          );
        })}
      </TaskDetailProvider>
      </WorkHeaderContext.Provider>
    </div>
    </BatchSelectionProvider>
  );
}
