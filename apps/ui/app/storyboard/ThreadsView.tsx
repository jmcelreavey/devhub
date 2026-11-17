"use client";

import Link from "@/lib/navigation";
import { useRef, useState, type ReactNode } from "react";
import { CheckCircle2, Circle } from "lucide-react";
import { requestAgentRun } from "@/lib/agent-handoff";
import { THREAD_STAGES, threadProgress } from "@/lib/storyboard/thread-progress";
import type { BatchMember, BatchView } from "@shared/ui-lib/storyboard/batches";
import { openNoteHrefInPanel, wantsFullPage } from "@/lib/notes/open-in-panel";
import { isRowOpenClick } from "@/lib/row-open";
import { ENTITY_CHIP_SELECTOR, RowMenuKebab } from "@/components/shell/ContextMenu";
import { WorkActionButton } from "@/components/storyboard/WorkActionButton";
import { MergePrButton } from "@/components/storyboard/MergePrButton";
import { JiraKeyChip, JiraParentChip } from "@/components/jira/JiraKeyChip";
import { TaskRowChrome } from "@/components/tasks/TaskRowChrome";
import { useLinkedPrIndex } from "@/lib/github/use-linked-pr-index";
import type { LinkedPipeline } from "@/lib/github/linked-pipeline";
import type { GithubPrRow } from "@shared/github/pr-types";
import { useLive } from "@/lib/hooks/use-fetch";
import { TASK_AGENT_RUNS_KEY } from "@/lib/tasks/use-task-agent-runs";
import type { TaskAgentRunSummaries } from "@shared/tasks/agent-runs";
import { useTaskActionPending } from "@/lib/storyboard/task-action";
import { BatchSelectBox, useBatchSelection } from "@/components/storyboard/BatchWorkbench";
import { isTaskOpen, isTaskOwnershipBlocked } from "@shared/tasks/types";
import { stripLinkedJiraKeyFromText } from "../../../../packages/shared/ui-lib/tasks/task-text";
import { formatRelative } from "@/lib/utils";
import type { BoardCard } from "../../../../packages/shared/ui-lib/storyboard/notes-board-shared";
import type { NextAction } from "../../../../packages/shared/ui-lib/storyboard/next-action";
import { storyboardHrefForTask } from "../../../../packages/shared/ui-lib/storyboard/orchestration";
import { taskEvidenceHref } from "../../../../packages/shared/ui-lib/storyboard/task-detail";
import { resolveWorkPresentation } from "../../../../packages/shared/ui-lib/storyboard/work-summary";
import { collectLinkedPrs, lookupGithubPr, pickPrimaryLinkedPr, prReviewState, type PrReviewState } from "../../../../packages/shared/ui-lib/github/pr-review-state";
import type { TaskWorkflow } from "../../../../packages/shared/ui-lib/workflows/types";
import { runCardAction, type CardHandlers } from "./NoteCard";
import styles from "./storyboard.module.css";

import type { ThreadSeen } from "@/lib/storyboard/thread-seen";
import { compareUrgency, STALE_WAIT_MS, threadSignals, waitingSince } from "@/lib/storyboard/thread-signals";
import { batchForCard, threadState, type ThreadState } from "@/lib/storyboard/thread-state";
import { isWorkerPoolWait, threadReason, threadStatusText } from "@/lib/storyboard/thread-status";
const GROUPS: Array<{ state: ThreadState; label: string; hint: string }> = [
  { state: "needs-you", label: "Waiting for you", hint: "Needs a decision from you." },
  { state: "blocked", label: "Blocked", hint: "Waiting on something outside the task." },
  { state: "running", label: "Running", hint: "An agent is working on these now." },
  { state: "queued", label: "Queued", hint: "Waiting for a worker." },
  { state: "idle", label: "Not running", hint: "Nothing is driving these." },
  { state: "done", label: "Done", hint: "" },
];

/** The row's button column is a fixed width so stages and ages line up; the menu keeps the full wording. */
function rowAction(action: NextAction): NextAction {
  return action.kind === "reopen-feedback" ? { ...action, label: "Address feedback" } : action;
}

function linkedPrHref(card: BoardCard, index: Map<string, GithubPrRow>): string | undefined {
  const prs = collectLinkedPrs({ links: card.task?.links, prUrl: card.prUrl }).map((pr) => {
    const row = lookupGithubPr(index, pr.repo, pr.number);
    return { href: row?.url ?? pr.href, state: prReviewState(row, pr.href === card.prUrl ? card.prState : undefined) };
  });
  return pickPrimaryLinkedPr(prs, (pr) => pr.state)?.href ?? card.prUrl;
}

/**
 * Where the task is in the pipeline, as seven ticks and the current stage's name. Hover, focus or a
 * click opens the named stages, where each one that ran still opens its conversation.
 */
function StageTrack({ stage, state, active, runIds }: { stage: number; state: ThreadState; active: boolean; runIds: ReadonlyArray<string | undefined> }) {
  const [open, setOpen] = useState(false);
  const current = THREAD_STAGES[stage];
  const stepOf = (index: number) => (index < stage || state === "done" ? "done" : index === stage ? "current" : "todo");
  return (
    <div
      className={styles.stage}
      data-open={open || undefined}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(false);
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !open) return;
        event.stopPropagation();
        setOpen(false);
      }}
    >
      <button type="button" className={styles.stageSummary} aria-expanded={open} aria-label={`Stage: ${current}. Show every stage`} onClick={() => setOpen((value) => !value)}>
        <span className={styles.ticks} aria-hidden>
          {THREAD_STAGES.map((label, index) => <i key={label} data-step={stepOf(index)} data-active={(index === stage && active) || undefined} />)}
        </span>
        <span className={styles.stageLabel}>{current}</span>
      </button>
      <ol className={styles.track} aria-label={`Stage: ${current}`}>
        {THREAD_STAGES.map((label, index) => (
          <li key={label} data-step={stepOf(index)} data-active={(index === stage && active) || undefined} aria-current={index === stage ? "step" : undefined}>
            {runIds[index] ? <button type="button" data-stage={label} onClick={() => requestAgentRun(runIds[index]!)} title={label === "Checks" ? "Open implementation conversation; checks run on the host" : `Open ${label} conversation`} aria-label={`Open ${label} conversation`}>{label}</button> : <span data-stage={label}>{label}</span>}
          </li>
        ))}
      </ol>
    </div>
  );
}

function Thread({ card, state, focused, boardBusy, handlers, workflow, now, batch, actions, prHref, prReview, prFeedbackHandled, pipeline, since, unread, batchSelectable, onSeen }: { card: BoardCard; state: ThreadState; focused: boolean; boardBusy: boolean; handlers: CardHandlers; workflow?: TaskWorkflow; now: number; batch?: BatchView; actions?: (member: BatchMember) => ReactNode; prHref?: string; prReview?: PrReviewState; prFeedbackHandled: boolean; pipeline?: LinkedPipeline; since: number; unread: boolean; batchSelectable: boolean; onSeen?: () => void }) {
  const rowRef = useRef<HTMLLIElement>(null);
  const pending = useTaskActionPending(card.taskId, handlers.profile);
  const busy = boardBusy || pending;
  const presentation = resolveWorkPresentation(card, workflow, now);
  const activity = batch?.activity?.items[card.taskId];
  const { stage, runIds, currentRunId } = threadProgress(card, activity, batch?.children[card.taskId]?.auto?.runs);
  const member = batch?.members.find((item) => item.taskId === card.taskId);
  const awaitingFirstStep = !!member && !batch?.children[card.taskId];
  const pendingStage = member?.mode === "implement" && member.hasPlan ? 2 : 1;
  const active = activity ? activity.state === "active" : [card.run, ...card.steps].some((run) => run?.status === "running");
  const poolWait = isWorkerPoolWait(activity?.reason);
  const status = threadStatusText(state, presentation, activity);
  const reason = threadReason(state, presentation, activity);
  const decision = state === "needs-you" && presentation.action && !poolWait ? presentation.action : null;
  const failedRun = decision && (decision.kind === "retry" || decision.kind === "auto-retry") && card.failure?.runId;
  const batchActions = member && actions?.(member);
  const jiraKey = card.task?.jiraKey ?? card.jira?.[0];
  const parentJira = card.parentJira && card.parentJira !== jiraKey ? card.parentJira : undefined;
  const title = jiraKey ? stripLinkedJiraKeyFromText(card.title, jiraKey) : card.title;
  const waiting = state === "needs-you";
  const batchSelection = useBatchSelection();
  const batchItem = { kind: "task" as const, id: card.taskId };
  const selectedForBatch = batchSelection?.selected.some((item) => item.kind === "task" && item.id === card.taskId) ?? false;
  const canSelectForBatch = !!card.task && isTaskOpen(card.task) && !isTaskOwnershipBlocked(card.task);
  const showBatchSelect = batchSelectable && (selectedForBatch || Boolean(batchSelection?.selecting && canSelectForBatch));
  const detailHref = handlers.detailHref?.(card) ?? card.noteHref ?? storyboardHrefForTask(card.taskId);
  /** True when the detail opened in a panel; false leaves a link to navigate. */
  const openDetail = () => {
    if (!handlers.onOpenNote) return openNoteHrefInPanel(detailHref);
    handlers.onOpenNote(card);
    return true;
  };
  const openMenu = (x: number, y: number, host?: HTMLElement | null) => {
    const row = host ?? rowRef.current;
    if (!row || !card.task) return;
    handlers.onMenu?.(card, x, y, row);
  };
  const actionButton = (action: NextAction) => {
    const review = prHref && action.kind === "review" && (action.label === "Review" || action.label === "Open review");
    const resolve = review || (!card.auto || card.auto.phase === "ready") && ["retry", "auto-retry"].includes(action.kind);
    const resolvePrHref = resolve && (review || !prFeedbackHandled) && prReview === "changes-requested" && card.task && handlers.onResolvePrFeedback ? prHref : undefined;
    const fixPipelineHref = review && prReview !== "changes-requested" && prReview !== "approved" && prReview !== "merged" && prReview !== "closed" && pipeline?.state === "failing" && handlers.onFixPipeline ? pipeline.href.replace(/\/checks$/, "") : undefined;
    const button = review && prReview === "approved"
      ? <MergePrButton key={prHref} taskId={card.taskId} date={card.date} url={prHref} profile={handlers.profile} disabled={busy} />
      : resolvePrHref
      ? <button type="button" className="btn btn-ghost" disabled={busy} aria-busy={busy || undefined} aria-label="Resolve PR feedback with agent" title="Start an agent to address requested changes. Replies need your approval." onClick={() => handlers.onResolvePrFeedback?.(card, resolvePrHref)}>{busy ? "Starting…" : "Resolve"}</button>
      : fixPipelineHref
      ? <button type="button" className="btn btn-ghost" disabled={busy} aria-busy={busy || undefined} title="Start an agent to investigate and fix this PR's failing checks." onClick={() => handlers.onFixPipeline?.(card, fixPipelineHref)}>{busy ? "Starting…" : "Fix pipeline"}</button>
      : <WorkActionButton action={review ? { ...action, label: "Review", href: taskEvidenceHref(card.taskId), external: false } : rowAction(action)} quiet pending={busy} onAction={(next) => runCardAction(card, handlers, next)} onOpen={handlers.onOpenNote ? () => handlers.onOpenNote?.(card) : undefined} detailHref={handlers.detailHref?.(card)} ariaLabel={review ? "Open review" : undefined} />;
    if (review || resolvePrHref) return <div className={styles.threadActionSplit}>{button}<a className="btn btn-ghost" href={prHref} aria-label="Open PR" target="_blank" rel="noopener noreferrer">PR</a></div>;
    return button;
  };
  return (
    <li
      ref={rowRef}
      id={`card-${card.taskId}`}
      className={styles.thread}
      data-board
      data-state={state}
      data-failure={failedRun ? true : undefined}
      data-pool-wait={poolWait || undefined}
      data-focused={focused || undefined}
      data-context-menu-host={handlers.onMenu && card.task ? true : undefined}
      // A state update in the capture phase resets the controlled batch checkbox before its change fires, so the tick is lost.
      onClickCapture={onSeen ? (event) => { if (!(event.target instanceof HTMLInputElement)) onSeen(); } : undefined}
      // The whole row opens the task, like Jira and PR review rows; its links, chips and buttons keep their own click.
      onClick={(event) => { if (isRowOpenClick(event)) openDetail(); }}
      onContextMenu={handlers.onMenu && card.task ? (event) => {
        if (event.target instanceof Element && event.target.closest(ENTITY_CHIP_SELECTOR)) return;
        event.preventDefault();
        event.stopPropagation();
        openMenu(event.clientX, event.clientY, event.currentTarget);
      } : undefined}
    >
      {showBatchSelect ? (
        <span className={styles.threadBatchSelect}><BatchSelectBox item={batchItem} label={card.title} /></span>
      ) : card.task && handlers.onToggle ? (
        <button
          type="button"
          className={styles.threadToggle}
          aria-label={card.taskDone || card.task.abandonedAt ? "Mark task incomplete" : "Mark task complete"}
          disabled={busy}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            handlers.onToggle?.(card);
          }}
        >
          {card.taskDone || card.task.abandonedAt ? <CheckCircle2 size={16} className="text-success" aria-hidden /> : <Circle size={16} className="text-text-subtle" aria-hidden />}
        </button>
      ) : <span className={styles.threadToggle} aria-hidden />}
      <div className={styles.threadHead}>
        {unread ? <span className={styles.threadUnread} title="Changed since you last opened it"><span className="sr-only">Changed since you last opened it</span></span> : null}
        {jiraKey && !card.task?.abandonedAt ? <JiraKeyChip jiraKey={jiraKey} done={card.taskDone} /> : null}
        <Link
          className={styles.title}
          href={detailHref}
          onClick={(event) => {
            if (wantsFullPage(event)) return;
            if (openDetail()) event.preventDefault();
          }}
        >{title}</Link>
        {/* One short reason on the row; the full status is the tooltip and what a screen reader hears. */}
        {reason || status ? (
          <p className={styles.threadReason} title={status} role={waiting ? "status" : undefined}>
            {reason === status ? reason : <><span aria-hidden>{reason}</span><span className="sr-only">{status}</span></>}
          </p>
        ) : null}
        {parentJira && !card.task?.abandonedAt ? <JiraParentChip parent={{ key: parentJira, summary: parentJira }} done={card.taskDone} /> : null}
      </div>
      <div className={styles.threadChrome}>
        {card.task ? (
          <TaskRowChrome
            task={card.task}
            date={card.date}
            repoName={card.repo}
            notePath={card.notePath}
            prUrl={card.prUrl}
            prState={card.prState}
            onOpenNote={handlers.onOpenNote ? () => handlers.onOpenNote?.(card) : undefined}
            jiraStatus={card.jiraStatus}
            profile={handlers.profile}
            onJiraChanged={handlers.onJiraChanged}
            pipeline
            showAgentStatus={!awaitingFirstStep}
          />
        ) : null}
      </div>
      <StageTrack stage={awaitingFirstStep ? pendingStage : stage} state={state} active={active} runIds={awaitingFirstStep ? [] : runIds} />
      <span className={styles.threadAge} data-stale={(waiting && now - since >= STALE_WAIT_MS) || undefined} title={Number.isFinite(since) ? `${waiting ? "Waiting since" : "Updated"} ${new Date(since).toLocaleString("en-GB")}` : undefined}>
        <span className="sr-only">{waiting ? "Waiting since " : "Updated "}</span>{formatRelative(since)}
      </span>
      <div className={styles.threadActions}>
        <div className={styles.threadAction}>
          {batchActions || (awaitingFirstStep ? <button type="button" className="btn btn-ghost" onClick={openDetail}>View progress</button> : decision ? actionButton(decision) : (state === "running" || waiting) && currentRunId ? <button type="button" className="btn btn-ghost" onClick={() => requestAgentRun(currentRunId)}>Open conversation</button> : presentation.action ? actionButton(presentation.action) : null)}
        </div>
        {handlers.onMenu && card.task ? <RowMenuKebab label={`Actions for ${card.title}`} onOpen={(x, y) => openMenu(x, y)} /> : null}
      </div>
    </li>
  );
}

/**
 * The board's cards as running threads: one row per task, grouped by whether it needs you, is running or
 * is idle, each with its place in the pipeline. Status changes go through the row menu or the Jira status pill.
 */
export function ThreadsView({ cards, focusedTask, busy, handlers, workflows, now, batch, batches, actions, revealDone = false, batchSelectable = true, seen }: { cards: BoardCard[]; focusedTask: string | null; busy: ReadonlySet<string>; handlers: CardHandlers; workflows?: ReadonlyMap<string, TaskWorkflow>; now: number; batch?: BatchView; batches?: readonly BatchView[]; actions?: (member: BatchMember) => ReactNode; /** When the page already provides a Done heading (the history filter), list those rows instead of collapsing them under a second group. */ revealDone?: boolean; /** Batch workbench rows are review-only; normal board rows can be added to a new batch. */ batchSelectable?: boolean; /** The board's unread marks; without them no row shows the dot. */ seen?: ThreadSeen }) {
  const prIndex = useLinkedPrIndex();
  // The same summary every row's chip reads (one shared key), so the sort agrees with the red chip.
  const agentRuns = useLive<{ tasks: TaskAgentRunSummaries }>(TASK_AGENT_RUNS_KEY).data?.tasks;
  const batchFor = (card: BoardCard) => batch ?? batchForCard(card, batches);
  const stateOf = (card: BoardCard): ThreadState => threadState(card, batchFor(card), workflows?.get(card.taskId), now);
  const byState = new Map<ThreadState, BoardCard[]>();
  for (const card of cards) byState.set(stateOf(card), [...(byState.get(stateOf(card)) ?? []), card]);
  return (
    <div className={`thread-groups ${styles.threads}`}>
      {GROUPS.map(({ state, label, hint }) => {
        const group = byState.get(state) ?? [];
        if (group.length === 0) return null;
        const waiting = state === "needs-you";
        // Waiting threads sort by what hurts most; every other group keeps the board's own order.
        const ranked = group.map((card) => ({ card, signals: threadSignals(card, prIndex, agentRuns?.[card.taskId]?.latestRun ?? undefined), since: waiting ? waitingSince(card) : Date.parse(card.updatedAt) }));
        if (waiting) ranked.sort(compareUrgency);
        const failing = waiting ? ranked.filter((item) => item.signals.failing).length : 0;
        const feedback = waiting ? ranked.filter((item) => !item.signals.failing && item.signals.feedback).length : 0;
          const rows = <ul className={`thread-list ${styles.threadList}`} data-board>{ranked.map(({ card, signals, since }) => <Thread key={card.taskId} card={card} state={state} focused={card.taskId === focusedTask} boardBusy={busy.has(card.taskId)} handlers={handlers} workflow={workflows?.get(card.taskId)} now={now} batch={batchFor(card)} actions={actions} prHref={linkedPrHref(card, prIndex)} prReview={signals.review} prFeedbackHandled={signals.feedbackHandled} pipeline={signals.pipeline} since={since} unread={waiting && !!seen?.unread(card)} batchSelectable={batchSelectable} onSeen={seen ? () => seen.mark(card.taskId) : undefined} />)}</ul>;
        if (state === "done" && revealDone) return <div key={state}>{rows}</div>;
        // On the open board, done rows are listed in the page-level Done section, not here.
        return state === "done" ? (
          <details key={state} className="thread-group" open={group.some((card) => card.taskId === focusedTask) || undefined}>
            <summary className="thread-group-head">{label}<span className="thread-count">{group.length}</span></summary>
            {rows}
          </details>
        ) : (
          <section key={state} className="thread-group" aria-label={label}>
            <h3 className="thread-group-head" data-state={state}>
              {label}<span className="thread-count">{group.length}</span>
              {failing > 0 ? <small data-tone="danger">{failing} failing</small> : null}
              {feedback > 0 ? <small data-tone="warning">{feedback} with feedback</small> : null}
              <small>{hint}</small>
            </h3>
            {rows}
          </section>
        );
      })}
    </div>
  );
}
