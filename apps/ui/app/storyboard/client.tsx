"use client";

import { decidePlan } from "./board-actions";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, ChevronRight, ListFilter, SlidersHorizontal, Ticket, X } from "lucide-react";
import { useWorkHeader } from "@/components/storyboard/WorkHeaderSlot";
import { usePathname, useRouter, useSearchParams } from "@/lib/navigation";
import { TASK_NOTE_STATUS_LABEL, type TaskNoteStatus } from "@shared/task-note/meta.ts";
import { PageHeader } from "@/components/shell/PageHeader";
import { useDecision } from "@/components/shell/ConfirmDialog";
import { EmptyState } from "@/components/ui/EmptyState";
import { FetchError } from "@/components/ui/FetchError";
import { SearchInput } from "@/components/ui/SearchInput";
import { SkeletonRows } from "@/components/ui/SkeletonRows";
import { useToast } from "@/lib/hooks/use-toast";
import type { CardAttention } from "../../../../packages/shared/ui-lib/storyboard/attention";
import { BOARD_FILTER_KEYS, boardFilterOptions, cardMatchesFilters, compareCards, moveCheck, NO_JIRA, rankPlan, type BoardCard, type BoardFilters } from "../../../../packages/shared/ui-lib/storyboard/notes-board-shared";
import { ThreadsView } from "./ThreadsView";
import { ToggleGroup } from "@/components/ui/ToggleGroup";
import { statusLine } from "./NoteCard";
import { ModelTierPicker } from "./ModelTierPicker";
import { rankBetween } from "@shared/task-note/rank.ts";
import { createPr, clearRun, createCardNote, fixPrPipeline, resolvePrFeedback, retryWork, setCardRank, setCardStatus, setUiOverride, startAuto, undoCompleteTask, type ActionResult } from "./board-actions";
import { OrchestratorStatus } from "./OrchestratorStatus";
import { CardMenu, type CardMenuActions } from "./CardMenu";
import { TaskDetailProvider, useTaskDetail } from "@/components/storyboard/TaskDetailProvider";
import { useContextMenu } from "@/components/shell/ContextMenu";
import { useTaskCompletion } from "@/components/storyboard/useTaskCompletion";
import { resolveWorkPresentation, workSummary } from "../../../../packages/shared/ui-lib/storyboard/work-summary";
import { useThreadSeen } from "@/lib/storyboard/thread-seen";
import { batchForCard, threadState } from "@/lib/storyboard/thread-state";
import { matchesCardQuery, storyboardUrl, workFilters } from "@/lib/storyboard/view-state";
import { cardIsOpen, cardMatchesWorkScope, parseWorkRange, parseWorkScope, workRangeBounds } from "@/lib/storyboard/work-scope";
import { todayISO } from "@/lib/utils";
import { SegmentedProgressBar } from "@/components/tasks/TaskList";
import { ProfileOverlayTasks } from "@/components/tasks/ProfileOverlayTasks";
import { isTaskOpen, isTaskOwnershipBlocked } from "@shared/tasks/types";
import { JiraTransitionModal } from "@/components/jira/JiraTransitionModal";
import { useMinuteTick } from "@/lib/tickers";
import { StoryboardCapture } from "@/components/storyboard/StoryboardCapture";
import { requestStartOnAuto } from "@/lib/storyboard/start-on-auto-request";
import { useProfileWork } from "@/lib/storyboard/use-profile-work";
import { profileKey } from "@shared/tasks/profile-scope";
import { homeWorkKey, homeWorkSummary } from "../../../../packages/shared/ui-lib/storyboard/home-summary";
import { WorkSummaryCard } from "@/components/storyboard/WorkSummaryCard";
import { RefreshUpdated } from "@/components/storyboard/RefreshUpdated";
import { WorkCost } from "@/components/storyboard/WorkCost";
import { BatchSelectionBar, BatchWorkbench, batchLabel, useBatchSelection } from "@/components/storyboard/BatchWorkbench";
import { useLive } from "@/lib/hooks/use-fetch";
import type { BatchView } from "@shared/ui-lib/storyboard/batches";
import styles from "./storyboard.module.css";

const ALL = "";
/**
 * Storyboard: a threads view over task notes. Each row is a task and its note,
 * so the board and the notes cannot drift. Nothing is stored here.
 * See lib/storyboard/notes-board.ts for the decisions (task-only cards,
 * screenshot priority, no Evidence tab).
 */
export default function StoryboardClient() {
  return <TaskDetailProvider><StoryboardBoard /></TaskDetailProvider>;
}

export function StoryboardBoard({ embedded = false }: { embedded?: boolean } = {}) {
  const detail = useTaskDetail();
  const workHeader = useWorkHeader();
  // On the Work page the board's status sits on the page's header row; standalone, it stays in the toolbar.
  const headerSlot = embedded ? workHeader?.slot ?? null : null;
  const inHeader = (node: ReactNode) => (headerSlot ? createPortal(node, headerSlot) : node);
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const toast = useToast();
  const decide = useDecision();
  const batchId = params.get("batch") ?? (params.get("tab") === "orchestrate" ? "new" : "");
  const scope = parseWorkScope(params.get("scope"));
  const range = parseWorkRange(params.get("range"));
  const bounds = workRangeBounds(range, { from: params.get("from") ?? undefined, to: params.get("to") ?? undefined });
  const showAllDone = scope !== "open" || range !== "today" || !!batchId || params.get("done") === "all";
  const focusedTask = params.get("task");
  const { board, inbox, prs, owned, profileId, profile } = useProfileWork({ allDone: showAllDone, includePrs: true });
  const batchSelection = useBatchSelection();
  const batches = useLive<{ batches: BatchView[] }>(embedded && profileId ? `/api/work/orchestrations?profile=${encodeURIComponent(profileId)}` : null, { refreshInterval: 5000, keepPreviousData: false });
  const focusedGroup = params.get("attention") === "review-requested" ? "review-requested" : params.get("attention") === "blocked" ? "blocked" : null;
  const needsYouOnly = params.get("attention") === "needs-you";
  const queue = params.get("queue") === "running" ? "running" : params.get("queue") === "next" ? "next" : null;
  const complete = useTaskCompletion(profileId);

  const urlQuery = params.get("q") ?? "";
  const [search, setSearch] = useState({ source: urlQuery, value: urlQuery });
  const query = search.source === urlQuery ? search.value : urlQuery;
  const date = params.get("date") ?? "";
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const inFlight = useRef(new Set<string>());
  const menu = useContextMenu<string>();
  /** The card whose menu is (or was last) open; its menu stays mounted so a dialog it opened survives the menu closing. */
  const [menuCardId, setMenuCardId] = useState<string | null>(null);
  const [transitionPrompt, setTransitionPrompt] = useState<BoardCard | null>(null);
  const [doneOpen, setDoneOpen] = useState(false);
  const settingsRef = useRef<HTMLDetailsElement>(null);
  const filterRef = useRef<HTMLDetailsElement>(null);

  // Model pills in task notes link to ?settings=model-tiers: open Board settings at the tier picker.
  const wantsSettings = params.get("settings") === "model-tiers";
  useEffect(() => {
    if (!wantsSettings || !settingsRef.current) return;
    settingsRef.current.open = true;
    settingsRef.current.querySelector<HTMLElement>("[aria-label='Model tiers'] select")?.focus();
    // Moving the status into the Work header remounts the panel, so reopen it there.
  }, [wantsSettings, headerSlot]);

  // Board settings and the filter panel float over the board, so Escape and a click elsewhere close them.
  useEffect(() => {
    const panels = () => [settingsRef.current, filterRef.current].filter((panel): panel is HTMLDetailsElement => !!panel);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      for (const panel of panels()) {
        if (!panel.open) continue;
        panel.open = false;
        panel.querySelector("summary")?.focus();
      }
    };
    const onPointerDown = (event: PointerEvent) => {
      for (const panel of panels()) {
        if (panel.open && event.target instanceof Node && !panel.contains(event.target)) panel.open = false;
      }
    };
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, []);

  const data = board.data;
  const seen = useThreadSeen(data?.cards);
  const now = useMinuteTick() || (data ? Date.parse(data.generatedAt) : 0);
  const summary = useMemo(() => workSummary(data?.cards ?? [], inbox.data?.items ?? [], now), [data?.cards, inbox.data?.items, now]);
  const home = useMemo(() => homeWorkSummary(data?.cards ?? [], inbox.data?.items ?? [], prs.data?.reviews ?? [], now, prs.data?.authored, owned.data?.repos.map((repo) => repo.fullName), prs.data?.feedbackPrs), [data?.cards, inbox.data?.items, prs.data, now, owned.data]);
  const groupIds = useMemo(() => focusedGroup ? new Set(home[focusedGroup].map(({ card }) => card.taskId)) : null, [home, focusedGroup]);
  const queueIds = useMemo(() => queue ? new Set(home[queue].map(({ card }) => card.taskId)) : null, [home, queue]);
  const peerReviews = useMemo(() => home["needs-you"].filter((work) => work.kind === "pr"), [home]);
  const needsYouCount = summary.needsYou.length + peerReviews.length;
  const workflows = summary.workflows;
  const attentionIds = useMemo(() => new Set(summary.needsYou.map(({ card }) => card.taskId)), [summary.needsYou]);
  // Work that finished while its task was never ticked off still needs you, so it belongs with the open work.
  // Under Done it was two clicks away and looked settled. The Done filter still lists it.
  const unfinished = useMemo(
    () => new Set((data?.cards ?? []).filter((card) => !cardIsOpen(card) && !card.taskDone && resolveWorkPresentation(card, workflows.get(card.taskId), now).needsYou).map((card) => card.taskId)),
    [data?.cards, workflows, now],
  );
  const surfaced = useMemo(() => (scope === "done" ? new Set<string>() : unfinished), [scope, unfinished]);
  const focusedCard = focusedTask ? data?.cards.find((card) => card.taskId === focusedTask) : undefined;
  const focusedId = focusedCard?.taskId;
  // Keyed on the id, not the card: every poll returns fresh card objects, and re-scrolling on those dragged the page back every 15s.
  useEffect(() => {
    if (focusedId) document.getElementById(`card-${focusedId}`)?.scrollIntoView({ block: "center", behavior: "auto" });
  }, [focusedId]);

  // Filters live in the URL so a filtered board can be shared or bookmarked.
  const filterKey = [...BOARD_FILTER_KEYS, "parent"].map((key) => params.get(key) ?? "").join("\u0000");
  // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the filter values, not the params object
  const filters: BoardFilters = useMemo(() => workFilters(params), [filterKey]);
  const options = useMemo(() => boardFilterOptions(data?.cards ?? []), [data?.cards]);
  const visible = useMemo(
    () => {
      const cards = (data?.cards ?? []).filter((card) => matchesCardQuery(card, query) && cardMatchesFilters(card, filters) && (cardMatchesWorkScope(card, scope, bounds) || surfaced.has(card.taskId)) && (!date || card.date === date) && (!needsYouOnly || attentionIds.has(card.taskId)) && (!queueIds || queueIds.has(card.taskId)) && (!groupIds || groupIds.has(card.taskId))).sort((left, right) => queue === "next" ? compareCards({ ...left, rank: left.rank ?? left.task?.rank }, { ...right, rank: right.rank ?? right.task?.rank }) : compareCards(left, right));
      if (!needsYouOnly) return cards;
      const order = new Map(summary.needsYou.map(({ card }, index) => [card.taskId, index]));
      return cards.sort((left, right) => (order.get(left.taskId) ?? 0) - (order.get(right.taskId) ?? 0));
    },
    [data?.cards, query, filters, date, needsYouOnly, attentionIds, summary.needsYou, queueIds, queue, groupIds, scope, bounds, surfaced],
  );
  const openVisible = useMemo(() => visible.filter((card) => cardIsOpen(card) || surfaced.has(card.taskId)), [visible, surfaced]);
  const doneVisible = useMemo(() => visible.filter((card) => !cardIsOpen(card) && !surfaced.has(card.taskId)), [visible, surfaced]);
  // Counts for the Open/Done switch, over the same search and filters as the list. Done counts the range that
  // tab opens on (today widens to this week).
  const scopeCounts = useMemo(() => {
    if (!data) return null;
    const base = data.cards.filter((card) => matchesCardQuery(card, query) && cardMatchesFilters(card, filters) && (!date || card.date === date));
    const doneBounds = range === "today" ? workRangeBounds("week") : bounds;
    return { open: base.filter((card) => cardIsOpen(card) || unfinished.has(card.taskId)).length, done: base.filter((card) => cardMatchesWorkScope(card, "done", doneBounds)).length };
  }, [data, query, filters, date, range, bounds, unfinished]);
  // Feedback on a finished task stays under Done; the Done heading says how many, so it is not missed.
  const doneWithFeedback = useMemo(() => doneVisible.filter((card) => card.finishedFeedback).length, [doneVisible]);
  const today = todayISO();
  const todayCounts = useMemo(() => {
    const cards = data?.cards ?? [];
    const isToday = (card: BoardCard) => card.date === today || (card.task?.completedAt ?? card.task?.abandonedAt ?? "").startsWith(today);
    return {
      open: cards.filter((card) => isToday(card) && cardIsOpen(card)).length,
      done: cards.filter((card) => isToday(card) && card.taskDone).length,
      abandoned: cards.filter((card) => isToday(card) && card.task?.abandonedAt).length,
    };
  }, [data?.cards, today]);
  const visiblePeerReviews = needsYouOnly ? peerReviews.filter(({ pr }) => !date && !filters.tag && !filters.jira && !filters.parentJira && (!filters.repo || pr.repo.toLowerCase() === filters.repo.toLowerCase() || pr.repo.toLowerCase().endsWith(`/${filters.repo.toLowerCase()}`)) && query.toLowerCase().split(/\s+/).every((word) => `${pr.title} ${pr.repo} #${pr.number} ${pr.author?.login ?? ""}`.toLowerCase().includes(word))) : [];
  const activeFilters = Object.keys(filters).length;
  const filtering = Boolean(query || date || queue) || activeFilters > 0 || needsYouOnly || !!focusedGroup || scope !== "open" || range !== "today";

  const run = useCallback(async (card: BoardCard, work: () => Promise<ActionResult>, success: string, optimistic?: (cards: BoardCard[]) => BoardCard[]) => {
    if (inFlight.current.has(card.taskId)) return false;
    inFlight.current.add(card.taskId);
    const cardElement = () => document.getElementById(`card-${card.taskId}`);
    // The card's controls are disabled while it works and it can re-mount in another column, which drops keyboard focus to the page.
    const hadFocus = cardElement()?.contains(document.activeElement) ?? false;
    setBusy((current) => new Set(current).add(card.taskId));
    const before = board.data;
    if (optimistic) void board.mutate((current) => current && { ...current, cards: optimistic(current.cards) }, { revalidate: false });
    try {
      const result = await work();
      if (result.ok) {
        if (result.warning) toast.info(result.warning);
        else if (success) toast.success(success);
      } else {
        if (optimistic && before) await board.mutate(before, { revalidate: false });
        toast.error(result.error ?? "That didn’t work.");
      }
      // Clear Working… once the action is recorded; the board refetch lands on its own.
      void board.mutate();
      if (hadFocus) requestAnimationFrame(() => {
        if (!new URLSearchParams(window.location.search).has("task")) cardElement()?.focus();
      });
      return result.ok;
    } catch {
      toast.error("Couldn't confirm the update. Refresh before retrying.");
      return false;
    } finally {
      inFlight.current.delete(card.taskId);
      setBusy((current) => {
        const next = new Set(current);
        next.delete(card.taskId);
        return next;
      });
    }
  }, [board, toast]);

  const focusTask = useCallback((taskId: string) => {
    detail?.openTask(taskId);
  }, [detail]);

  /** Drag, drop or Alt+arrow: writes the note's status, the same call as the note's own status picker. */
  const move = useCallback((card: BoardCard, status: TaskNoteStatus) => {
    const check = moveCheck(card, status);
    if (!check.ok) {
      if (status !== card.status) toast.info(check.reason);
      return;
    }
    void (async () => {
      if (card.status === "needs-you" && status === "in-progress" && card.auto?.status === "needs-you") {
        const canRetry = card.auto.waiting?.kind === "failure" || card.auto.waiting?.kind === "cap";
        const choice = await decide({
          title: "Continue this task",
          message: `Auto is waiting at ${card.auto.label}. Choose how to continue.`,
          options: [
            ...(canRetry ? [{ value: "retry", label: card.auto.waiting?.kind === "cap" ? "Run another fix round" : `Retry ${card.auto.label}`, description: "Continue on Auto from the current step; the completed plan is kept." }] : []),
            { value: "details", label: "Open task details", description: "Review the failure, questions or plan before continuing." },
            { value: "manual", label: "Move to In progress manually", description: "Pause Auto and move the card without starting an agent." },
          ],
        });
        if (choice === "details") { focusTask(card.taskId); return; }
        if (choice === "retry") {
          await run(card, () => retryWork(card, "auto-retry", profileId, batches.data?.batches), `Retrying ${card.auto.label}.`);
          return;
        }
        if (choice !== "manual") return;
      }
      await run(
        card,
        () => setCardStatus(card, status, profileId),
        `Moved to ${TASK_NOTE_STATUS_LABEL[status]}.`,
        (cards) => cards.map((item) => (item.taskId === card.taskId ? { ...item, status, statusSetAt: new Date().toISOString(), attention: null } : item)),
      );
    })();
  }, [run, toast, profileId, decide, focusTask, batches.data?.batches]);

  /** Drag within a column or Alt+Up/Down: writes the card's rank (and, the first time, ranks for never-ranked cards above it). */
  const reorder = useCallback((card: BoardCard, index: number) => {
    const column = visible.filter((item) => item.status === card.status);
    const plan = rankPlan(column, card, index, rankBetween);
    if (plan.length === 0) return;
    const ranks = new Map(plan.map((entry) => [entry.taskId, entry.rank]));
    const byId = new Map(column.map((item) => [item.taskId, item]));
    void run(
      card,
      async () => {
        // Neighbours first, the moved card last, so a failure part-way leaves the card where it was.
        for (const entry of [...plan.slice(0, -1), plan.at(-1)!]) {
          const result = await setCardRank(byId.get(entry.taskId) ?? card, entry.rank);
          if (!result.ok) return result;
        }
        return { ok: true };
      },
      "",
      (cards) => cards.map((item) => (ranks.has(item.taskId) ? { ...item, rank: ranks.get(item.taskId) } : item)).sort(compareCards),
    );
  }, [visible, run]);

  const columnOrder = useMemo(() => (data?.columns ?? []).map((column) => column.status), [data?.columns]);
  // Recreated each render so event handlers can close over `run`/`move` (which
  // read refs) without putting those calls inside a useMemo render path.
  const handlers = {
    profile: profileId,
    onStep: (card: BoardCard, direction: -1 | 1) => {
      const target = columnOrder[columnOrder.indexOf(card.status) + direction];
      if (target) move(card, target);
    },
    onReorder: (card: BoardCard, direction: -1 | 1) => {
      const column = visible.filter((item) => item.status === card.status);
      const at = column.findIndex((item) => item.taskId === card.taskId) + direction;
      if (at < 0 || at >= column.length) return;
      reorder(card, at);
    },
    onDragStart: () => {},
    onDragEnd: () => {},
    onCreateNote: (card: BoardCard) => void run(card, () => createCardNote(card), "Note created."),
    onAttention: (card: BoardCard, attention: CardAttention) => {
      const { action } = attention;
      if (action.kind === "retry" || action.kind === "auto-retry") {
        void run(card, () => retryWork(card, action.kind, profileId, batches.data?.batches), action.label === "One more round" ? "One more fix round." : "Retrying.");
      } else if (action.kind === "clear") void run(card, () => clearRun(action.taskId, action.runId, profileId), "Idle run cleared.");
    },
    onResolvePrFeedback: (card: BoardCard, prUrl: string) => void run(card, () => resolvePrFeedback(card, prUrl, profileId), "Agent started to resolve PR feedback."),
    onFixPipeline: (card: BoardCard, prUrl: string) => void run(card, () => fixPrPipeline(card, prUrl, profileId), "Agent started to fix the PR pipeline."),
    // Focus the card so the header shows its progress (and the repo picker, if auto mode needs one).
    onStartAuto: (card: BoardCard, pauseAfterPlan?: boolean) => {
      // The plain Start on auto opens the launch sheet (Run on auto checked); only an explicit "no plan review" start goes straight through.
      if (pauseAfterPlan !== false && requestStartOnAuto(card)) return;
      focusTask(card.taskId);
      void run(card, () => startAuto(card, { pauseAfterPlan: pauseAfterPlan ?? true }, profileId), "On auto.");
    },
    onCreatePr: (card: BoardCard) => void run(card, () => createPr(card, profileId), "Opening the PR."),
    onApprovePlan: (card: BoardCard) => void run(card, () => decidePlan(card, "approve", profileId), "Plan approved. Continuing on Auto."),
    onComplete: (card: BoardCard) => {
      void complete(card).then((result) => {
        if (result.ok) setDoneOpen(true);
      });
    },
    onToggle: (card: BoardCard) => {
      if (card.taskDone || card.task?.abandonedAt) {
        void undoCompleteTask(card.taskId, card.date, profileId).then((result) => {
          if (!result.ok) toast.error(result.error ?? "Couldn't reopen the task.");
          else toast.success("Task reopened.");
          void board.mutate();
        });
        return;
      }
      if (card.task?.jiraKey) {
        setTransitionPrompt(card);
        return;
      }
      void complete(card).then((result) => {
        if (result.ok) setDoneOpen(true);
      });
    },
    onJiraChanged: () => { void board.mutate(); },
    onUiToggle: (card: BoardCard, ui: boolean | null) =>
      void run(card, () => setUiOverride(card.taskId, ui), ui === null ? "Back to detected." : ui ? "Marked as a UI change." : "Marked as not a UI change."),
    onMenu: (card: BoardCard, x: number, y: number, host: HTMLElement) => {
      if (!card.task) return;
      setMenuCardId(card.taskId);
      menu.openAtPoint(x, y, card.taskId, host);
    },
    onOpenNote: (card: BoardCard) => {
      detail?.openTask(card.taskId);
    },
    detailHref: (card: BoardCard) => detail?.hrefForTask(card.taskId) ?? `/storyboard?task=${encodeURIComponent(card.taskId)}`,
  };

  const menuCard = menuCardId ? data?.cards.find((card) => card.taskId === menuCardId) ?? null : null;
  const menuColumn = menuCard ? visible.filter((card) => card.status === menuCard.status) : [];
  const menuActions: CardMenuActions = {
    move,
    reorder: (card, direction) => handlers.onReorder(card, direction),
    attention: (card, attention) => handlers.onAttention(card, attention),
    complete: (card) => handlers.onComplete(card),
    toggle: (card) => handlers.onToggle(card),
    openNote: (card) => detail?.openTask(card.taskId, "note"),
    run: (card, work, success) => void run(card, work, success),
  };

  const groupedIds = new Set(home["review-requested"].map((work) => work.card.taskId));
  const threadCards = scope === "done" ? doneVisible : openVisible;
  const stageVisible = filtering ? threadCards : threadCards.filter((card) => !groupedIds.has(card.taskId));
  const batchItems = stageVisible
    .filter((card) => card.task && isTaskOpen(card.task) && !isTaskOwnershipBlocked(card.task))
    .map((card) => ({ kind: "task" as const, id: card.taskId }));
  const batchPicking = Boolean(batchSelection?.selecting || batchSelection?.selected.length);
  function setParams(changes: Record<string, string | null>) {
    router.replace(storyboardUrl(pathname, params.toString(), changes, window.location.hash), { scroll: false });
  }
  const setParam = (key: string, value: string | null) => setParams({ [key]: value });
  const clearFilters = () => {
    setSearch({ source: urlQuery, value: "" });
    setParams(Object.fromEntries([...BOARD_FILTER_KEYS, "parent", "attention", "queue", "q", "date", "scope", "range", "from", "to", "done"].map((key) => [key, null])));
  };
  const jiraValue = filters.parentJira ? `parent:${filters.parentJira}` : filters.jira === NO_JIRA ? NO_JIRA : filters.jira ? `ticket:${filters.jira}` : ALL;
  const filterChips: Array<{ key: string; label: string; clear: Record<string, null> }> = [
    ...(filters.tag ? [{ key: "tag", label: `#${filters.tag}`, clear: { tag: null } }] : []),
    ...(filters.repo ? [{ key: "repo", label: filters.repo, clear: { repo: null } }] : []),
    ...(filters.parentJira ? [{ key: "parent", label: `${filters.parentJira} and children`, clear: { parent: null, parentJira: null } }] : []),
    ...(filters.jira ? [{ key: "jira", label: filters.jira === NO_JIRA ? "No Jira" : filters.jira, clear: { jira: null } }] : []),
  ];

  const headerActions = <div className={styles.headerActions}>
    {!batchId && <OrchestratorStatus cards={stageVisible} workflows={workflows} now={now} batches={batches.data?.batches} ticket={focusedTask ?? ""} progress={focusedCard?.auto ? statusLine(focusedCard, now) : undefined} />}
  </div>;

  const toolbar = (
    <div className={styles.toolbar}>
      <div className={styles.captureRow}>
        <StoryboardCapture empty={!focusedTask && data?.cards.length === 0} />
        {/* Jira is where tasks come from, so it is a way in beside Add task rather than a tab of its own. */}
        {embedded && workHeader?.openJira ? <button type="button" className="btn btn-ghost" title="Bring a Jira ticket onto the board" onClick={workHeader.openJira}><Ticket size={14} aria-hidden />From Jira</button> : null}
      </div>
      <SegmentedProgressBar open={todayCounts.open} done={todayCounts.done} abandoned={todayCounts.abandoned}>
        <span className={styles.muted}>{todayCounts.done} done today{todayCounts.open ? ` · ${todayCounts.open} open today` : ""}</span>
      </SegmentedProgressBar>
      <div className={styles.search}>
        <SearchInput value={query} onChange={(value) => { setSearch({ source: urlQuery, value }); setParam("q", value || null); }} placeholder="Search title, tag, repo or summary" wrapperClassName={styles.searchWrap} />
      </div>
      {/* Nothing blocked is the normal case; a "Blocked (0)" button only took a slot. */}
      {home.blocked.length > 0 || focusedGroup === "blocked" ? <button type="button" className="btn btn-ghost" aria-pressed={focusedGroup === "blocked"} onClick={() => setParams({ attention: focusedGroup === "blocked" ? null : "blocked", queue: null })}>Blocked ({home.blocked.length})</button> : null}
      {embedded && batchSelection && <label className={styles.field}><span className="sr-only">Batch</span><select className="input" style={{ maxWidth: "24rem" }} value={batchId} onChange={(event) => {
        setSearch({ source: urlQuery, value: "" });
        setParams({ ...Object.fromEntries([...BOARD_FILTER_KEYS, "parent", "attention", "queue", "q", "date", "task", "taskSection"].map((key) => [key, null])), tab: null, batch: event.target.value || null });
      }}><option value="">Any batch</option><option value="new">New batch…</option>{batches.data?.batches.map((batch) => <option key={batch.id} value={batch.id}>{batchLabel(batch)}</option>)}{batchId && batchId !== "new" && !batches.data?.batches.some((batch) => batch.id === batchId) && <option value={batchId}>Selected batch</option>}</select></label>}
      {needsYouOnly ? <button type="button" className="btn btn-ghost" aria-pressed onClick={() => setParam("attention", null)}>Needs you ({needsYouCount})</button> : null}
      {queue ? <span className="badge badge-muted">{queue === "running" ? "Running" : "Next"}</span> : null}
      {/* Tag, repo and Jira filters sit behind one button, so the toolbar stays on a line when a docked panel narrows the board. What is active shows beside it as chips. */}
      {options.tags.length + options.repos.length + options.jira.length + options.parents.length > 0 || activeFilters > 0 ? <details className={styles.boardSettings} ref={filterRef}>
        <summary className="btn btn-ghost"><ListFilter size={14} aria-hidden />Filter{activeFilters > 0 ? <span className="badge badge-muted">{activeFilters}</span> : null}<ChevronDown size={14} aria-hidden /></summary>
        <div className={`${styles.settingsPanel} ${styles.filterPanel}`}>
      {options.tags.length + options.repos.length > 0 || filters.tag || filters.repo ? (
        <label className={styles.field}>
          <span>Tag or repo</span>
          <select
            className="input"
            value={filters.tag ? `tag:${filters.tag}` : filters.repo ? `repo:${filters.repo}` : ALL}
            onChange={(event) => {
              const [kind, ...rest] = event.target.value.split(":");
              const value = rest.join(":");
              setParams({ tag: kind === "tag" ? value : null, repo: kind === "repo" ? value : null });
            }}
          >
            <option value={ALL}>Any tag or repo</option>
            {options.tags.length > 0 ? <optgroup label="Tags">{options.tags.map((item) => <option key={item} value={`tag:${item}`}>#{item}</option>)}</optgroup> : null}
            {options.repos.length > 0 ? <optgroup label="Repos">{options.repos.map((item) => <option key={item} value={`repo:${item}`}>{item}</option>)}</optgroup> : null}
            {filters.tag && !options.tags.includes(filters.tag) ? <option value={`tag:${filters.tag}`}>#{filters.tag}</option> : null}
            {filters.repo && !options.repos.includes(filters.repo) ? <option value={`repo:${filters.repo}`}>{filters.repo}</option> : null}
          </select>
        </label>
      ) : null}
      {options.jira.length + options.parents.length > 0 || filters.jira || filters.parentJira ? (
        <label className={styles.field}>
          <span>Jira</span>
          <select
            className="input"
            value={jiraValue}
            onChange={(event) => {
              const value = event.target.value;
              const [kind, ...rest] = value.split(":");
              const key = rest.join(":");
              setParams({ parent: null, parentJira: kind === "parent" ? key : null, jira: value === NO_JIRA ? NO_JIRA : kind === "ticket" ? key : null });
            }}
          >
            <option value={ALL}>Any Jira ticket</option>
            {options.noJira || filters.jira === NO_JIRA ? <option value={NO_JIRA}>No Jira</option> : null}
            {options.parents.length > 0 ? <optgroup label="Parent (epic)">{options.parents.map((key) => <option key={key} value={`parent:${key}`}>{key} and children</option>)}</optgroup> : null}
            {options.jira.length > 0 ? <optgroup label="Tickets">{options.jira.map((key) => <option key={key} value={`ticket:${key}`}>{key}</option>)}</optgroup> : null}
            {/* A shared link can name a ticket this board doesn't show (yet); keep the picker honest about the filter. */}
            {filters.parentJira && !options.parents.includes(filters.parentJira) ? <option value={jiraValue}>{filters.parentJira} and children</option> : null}
            {filters.jira && filters.jira !== NO_JIRA && !options.jira.includes(filters.jira) ? <option value={jiraValue}>{filters.jira}</option> : null}
          </select>
        </label>
      ) : null}
        </div>
      </details> : null}
      {filterChips.map((chip) => <button key={chip.key} type="button" className={styles.filterChip} aria-label={`Remove filter: ${chip.label}`} onClick={() => setParams(chip.clear)}>{chip.label}<X size={11} aria-hidden /></button>)}
      <ToggleGroup
        aria-label="Status"
        size="md"
        options={[{ value: "open", label: "Open", count: scopeCounts?.open }, { value: "done", label: "Done", count: scopeCounts?.done }, { value: "all", label: "All" }]}
        value={scope}
        onChange={(value) => setParams({ scope: value === "open" ? null : value, ...(value === "done" && range === "today" ? { range: "week" } : {}) })}
      />
      <ToggleGroup
        aria-label="Date range"
        size="md"
        options={[{ value: "today", label: "Today" }, { value: "week", label: "This week" }, { value: "custom", label: "Custom" }]}
        value={range}
        onChange={(value) => setParams({ range: value === "today" ? null : value, ...(value !== "custom" ? { from: null, to: null } : {}) })}
      />
      {range === "custom" ? (
        <span className={styles.field}>
          <label><span className="sr-only">From date</span><input type="date" className="input" value={params.get("from") ?? ""} onChange={(event) => setParam("from", event.target.value || null)} /></label>
          <label><span className="sr-only">To date</span><input type="date" className="input" value={params.get("to") ?? ""} onChange={(event) => setParam("to", event.target.value || null)} /></label>
        </span>
      ) : null}
      {filtering ? <button type="button" className="btn btn-ghost" onClick={clearFilters}>Clear filters</button> : null}
      {/* On the date-range line, so picking tasks for a batch costs the board no row of its own. */}
      {!batchId && batchSelection ? <BatchSelectionBar items={batchItems} className="" /> : null}
      {date ? <label className={styles.field}><span>Date</span><input type="date" className="input" value={date} onChange={(event) => setParam("date", event.target.value || null)} /></label> : null}
      {inHeader(<div className={styles.toolbarMeta} data-in-header={headerSlot ? true : undefined}>
      {data ? <WorkCost cost={data.cost} /> : null}
      {embedded ? headerActions : null}
      {data ? <RefreshUpdated at={data.generatedAt} onRefresh={async () => {
        void board.mutate(); void inbox.mutate(); void owned.mutate();
        const prsUrl = profileKey("/api/github/prs?refresh=1", profileId) ?? "/api/github/prs?refresh=1";
        void fetch(prsUrl).then(() => prs.mutate(), () => { void prs.mutate(); });
      }} /> : null}
      <details className={styles.boardSettings} ref={settingsRef}>
        <summary className="btn btn-ghost"><SlidersHorizontal size={14} aria-hidden />Settings<ChevronDown size={14} aria-hidden /></summary>
        <div className={styles.settingsPanel}>
          <ModelTierPicker />
        </div>
      </details>
      </div>)}
    </div>
  );

  if (profile.error || (profileId && params.get("profile") && params.get("profile") !== profileId)) return <div className={embedded ? undefined : "page-wrapper"}>{!embedded ? <PageHeader title="Storyboard" /> : null}<p role="alert" className="tone-panel tone-panel--warning">{profile.error ? "Couldn't confirm the active task profile." : `This view belongs to ${params.get("profile")}, but the active profile is ${profileId}.`}</p><button type="button" className="btn btn-ghost" onClick={() => { setParam("profile", null); void profile.mutate(); }}>Show active profile</button></div>;

  return (
    <div className={embedded ? styles.page : "page-wrapper " + styles.page}>
      {embedded ? <h2 className="sr-only">Board</h2> : <PageHeader
        title="Storyboard"
        subtitle="Capture, organise and follow your work in one place."
        actions={headerActions}
      />}
      {toolbar}
      {inbox.error ? <FetchError bare message="Couldn't refresh workflow decisions. Needs you may be incomplete." onRetry={() => void inbox.mutate()} /> : null}
      {needsYouOnly && (prs.error || prs.data?.stale) ? <FetchError bare message="GitHub unavailable. Last-known review requests are shown." onRetry={() => void prs.mutate()} /> : null}
      {needsYouOnly && owned.error ? <FetchError bare message="Owned repositories unavailable. Review totals are unavailable." onRetry={() => void owned.mutate()} /> : null}
      {needsYouOnly && visiblePeerReviews.length > 0 ? <section aria-label="Pull requests needing you">{visiblePeerReviews.map((work) => <WorkSummaryCard key={homeWorkKey(work)} work={work} profile={profileId} onRefresh={() => void prs.mutate()} />)}</section> : null}
      {batchId && batchSelection ? <BatchWorkbench key={batchId}>{(batch, actions) => {
        const members = new Set(batch.members.map((member) => member.taskId));
        const cards = visible.filter((card) => members.has(card.taskId));
        return !data ? <SkeletonRows count={4} height={64} variant="list" /> : <>
          {board.error && <FetchError bare message="Couldn't refresh batch tasks. Showing the last loaded board." onRetry={() => void board.mutate()} />}
          <ThreadsView cards={cards} batch={batch} actions={actions} focusedTask={focusedTask} busy={busy} handlers={handlers} workflows={workflows} now={now} batchSelectable={false} seen={seen} />
          {!cards.length && <p className={styles.muted}>No tasks match these filters.</p>}
        </>;
      }}</BatchWorkbench> : board.error && !data ? (
        <FetchError message={board.error.message} onRetry={() => void board.mutate()} />
      ) : !data ? (
        <div role="status" aria-busy="true" aria-label="Loading board">
          <SkeletonRows count={4} height={52} variant="list" />
        </div>
      ) : (
        <>
          {board.error ? <p role="alert" className="tone-panel tone-panel--warning-banner">Couldn’t refresh ({board.error.message}). Showing the board as of {new Date(data.generatedAt).toLocaleTimeString("en-GB")}. <button type="button" className="btn btn-ghost" onClick={() => void board.mutate()}>Retry</button></p> : null}
          {needsYouOnly && visible.length + visiblePeerReviews.length < needsYouCount ? <p className={styles.muted}>{needsYouCount - visible.length - visiblePeerReviews.length} tasks needing you are hidden by other filters. <button type="button" className="btn btn-ghost" onClick={clearFilters}>Clear filters</button></p> : null}
          {data.errors.length > 0 ? <details className="tone-panel tone-panel--warning"><summary>{data.errors.length} source{data.errors.length === 1 ? "" : "s"} could not be read — those cards are missing, not empty</summary><ul className={styles.notes}>{data.errors.map((error) => <li key={error}>{error}</li>)}</ul></details> : null}
          {focusedTask && !focusedId ? (
            <p role="status" className="tone-panel tone-panel--warning-banner">
              That task isn’t on the board{showAllDone ? "." : ", most likely because it finished more than 14 days ago."}{" "}
              {!showAllDone ? <button type="button" className="btn btn-ghost" onClick={() => setParams({ scope: "all", range: "custom", done: "all" })}>Show older done</button> : null}
            </p>
          ) : null}
          {data.cards.length === 0 && visiblePeerReviews.length === 0 ? (
            <EmptyState title="No tasks yet" subtitle="Paste a link, a Jira key or an @ mention above, or type a title and press Enter." action={<button type="button" className="btn btn-ghost" onClick={() => document.getElementById("storyboard-capture")?.focus()}>Add a task</button>} />
          ) : (
            <>
              {filtering && visible.length === 0 && visiblePeerReviews.length === 0 ? <p className={styles.muted}>No card matches those filters.</p> : null}
              {focusedGroup && !batchPicking ? <section aria-label={focusedGroup === "blocked" ? "Blocked" : "Review requested"}><h2 className="text-sm font-semibold mb-3">{focusedGroup === "blocked" ? "Blocked · action needed" : "Review requested"}</h2>{visible.map((card) => <WorkSummaryCard key={card.taskId} work={home[focusedGroup].find((item) => item.card.taskId === card.taskId)!} profile={profileId} onRefresh={() => { void board.mutate(); void inbox.mutate(); }} />)}</section> : scope !== "done" ? <ThreadsView cards={stageVisible} batches={batches.data?.batches} focusedTask={focusedTask} busy={busy} handlers={handlers} workflows={workflows} now={now} seen={seen} /> : null}
              {scope !== "open" || doneVisible.length > 0 ? (
                <section aria-label="Done">
                  <button
                    type="button"
                    className={styles.doneToggle}
                    aria-expanded={scope === "done" || doneOpen}
                    onClick={() => setDoneOpen((open) => !open)}
                  >
                    {scope === "done" || doneOpen ? <ChevronDown size={14} aria-hidden /> : <ChevronRight size={14} aria-hidden />}
                    Done{` (${doneVisible.length})`}
                    {doneWithFeedback > 0 ? <span className={styles.doneFlag}>{doneWithFeedback} with new feedback</span> : null}
                  </button>
                  {(scope === "done" || doneOpen) && doneVisible.length === 0 ? <p className={styles.muted}>No finished tasks in this range.</p> : null}
                  {(scope === "done" || doneOpen) && doneVisible.length > 0 ? <ThreadsView cards={doneVisible} batches={batches.data?.batches} focusedTask={focusedTask} busy={busy} handlers={handlers} workflows={workflows} now={now} revealDone seen={seen} /> : null}
                </section>
              ) : null}
              <ProfileOverlayTasks />
            </>
          )}
        </>
      )}
      {transitionPrompt?.task?.jiraKey ? (
        <JiraTransitionModal
          open
          jiraKey={transitionPrompt.task.jiraKey}
          title="Completed — update Jira?"
          suggest="Done"
          onCancel={() => setTransitionPrompt(null)}
          onConfirm={(transitionId) => {
            const card = transitionPrompt;
            setTransitionPrompt(null);
            void (async () => {
              if (transitionId && card.task?.jiraKey) {
                try {
                  const res = await fetch(`/api/jira/ticket/${card.task.jiraKey}/transition`, {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ transitionId }),
                  });
                  if (!res.ok) throw new Error(await res.text());
                } catch {
                  toast.error("Couldn't update the Jira state, but the task will still be marked done.");
                }
              }
              const result = await complete(card);
              if (result.ok) setDoneOpen(true);
              setDoneOpen(true);
              void board.mutate();
            })();
          }}
        />
      ) : null}
      {menuCard?.task ? (
        <CardMenu
          key={menuCard.taskId}
          card={menuCard}
          task={menuCard.task}
          open={menu.target === menuCard.taskId}
          position={menu.position}
          onClose={menu.close}
          columns={columnOrder}
          place={{ index: menuColumn.findIndex((card) => card.taskId === menuCard.taskId), count: menuColumn.length }}
          actions={menuActions}
          // Waiting threads sort by urgency, so a manual position would not stick there.
          reorderable={threadState(menuCard, batchForCard(menuCard, batches.data?.batches), workflows.get(menuCard.taskId), now) !== "needs-you"}
          busy={busy.has(menuCard.taskId)}
        />
      ) : null}
    </div>
  );
}
