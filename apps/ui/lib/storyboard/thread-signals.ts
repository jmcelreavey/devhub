import type { GithubPrRow } from "@shared/github/pr-types";
import type { TaskAgentRunRecord } from "@shared/tasks/agent-runs";
import { collectLinkedPrs, lookupGithubPr, pickPrimaryLinkedPr, prReviewState, type PrReviewState } from "@shared/ui-lib/github/pr-review-state";
import type { BoardCard } from "@shared/ui-lib/storyboard/notes-board-shared";
import { linkedPipeline, type LinkedPipeline } from "@/lib/github/linked-pipeline";

export interface ThreadSignals {
  pipeline?: LinkedPipeline;
  review?: PrReviewState;
  /** Something is broken: a failing pipeline, a failed run or an uncleared failure. */
  failing: boolean;
  /** A reviewer asked for changes, or feedback arrived on a finished task. */
  feedback: boolean;
  /** The current changes-requested finding was already handled by an agent or dismissed by the user. */
  feedbackHandled: boolean;
}

/** What makes a waiting thread urgent; the PR pill can still show GitHub's standing review decision after DevHub handles it. */
export function threadSignals(
  card: BoardCard,
  index: Map<string, GithubPrRow>,
  prRun?: Pick<TaskAgentRunRecord, "attention" | "attentionHandled">,
): ThreadSignals {
  const links = card.task?.links;
  const pipeline = linkedPipeline(links, index, card.prUrl, card.prState);
  const states = collectLinkedPrs({ links, prUrl: card.prUrl }).map((pr) => prReviewState(lookupGithubPr(index, pr.repo, pr.number), pr.href === card.prUrl ? card.prState : undefined));
  const review = pickPrimaryLinkedPr(states, (state) => state);
  const prAttention = prRun?.attention?.kind;
  const feedbackHandled = !prRun?.attention && prRun?.attentionHandled?.startsWith("changes-requested:") === true;
  return {
    pipeline,
    review,
    feedbackHandled,
    // The PR watcher's alert is what the row's red chip shows, so it counts here too.
    failing: pipeline?.state === "failing" || prAttention === "ci-failing" || card.attention?.reason === "failing" || (!!card.failure && !card.failure.cleared),
    feedback: (!feedbackHandled && review === "changes-requested") || prAttention === "changes-requested" || prAttention === "new-comments" || !!card.finishedFeedback,
  };
}

/**
 * When the thread last moved without you: the latest status change or agent activity.
 * There is no exact "your turn since" on a card, and `updatedAt` also moves on your own edits.
 */
export function waitingSince(card: BoardCard): number {
  const times = [card.statusSetAt, card.run?.updatedAt, card.auto?.updatedAt, card.agentNoteUpdate?.at]
    .map((value) => (value ? Date.parse(value) : Number.NaN))
    .filter((time) => Number.isFinite(time));
  return times.length > 0 ? Math.max(...times) : Date.parse(card.updatedAt);
}

/** Past this, a waiting thread's age turns amber. */
export const STALE_WAIT_MS = 2 * 24 * 60 * 60 * 1000;

function urgencyRank(signals: ThreadSignals): number {
  return signals.failing ? 0 : signals.feedback ? 1 : 2;
}

/** Waiting threads: broken first, then feedback to address, then whatever has waited longest. */
export function compareUrgency(left: { signals: ThreadSignals; since: number }, right: { signals: ThreadSignals; since: number }): number {
  return urgencyRank(left.signals) - urgencyRank(right.signals) || left.since - right.since;
}
