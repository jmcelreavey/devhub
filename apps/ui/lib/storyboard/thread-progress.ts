import type { BoardCard } from "@shared/ui-lib/storyboard/notes-board-shared";
import { isNoCodeAuto } from "@shared/ui-lib/storyboard/notes-board-shared";
import type { BatchItemActivity } from "@shared/ui-lib/storyboard/batches";
import { hasLiveWork } from "@shared/ui-lib/storyboard/next-action";
import { reviewApproves } from "@shared/ui-lib/storyboard/work-summary";

export const THREAD_STAGES = ["To do", "Plan", "Build", "Checks", "Review", "PR", "Done"] as const;
const stageForPhase: Record<string, number> = { Prepared: 0, plan: 1, baseline: 1, discuss: 1, Planning: 1, implement: 2, fix: 2, Implementing: 2, Fixing: 2, Checks: 3, review: 4, verify: 4, Reviewing: 4, "draft-pr": 5, Publishing: 5, ready: 6, Ready: 6 };
const stageForStatus: Record<string, number> = { todo: 0, planning: 1, "in-progress": 2, "draft-pr": 5, "ready-for-review": 4 };

type ProgressCard = Pick<BoardCard, "status" | "auto" | "run" | "steps" | "usage"> & Partial<Pick<BoardCard, "prUrl" | "prState" | "review" | "taskDone">>;

function stageForRun(run: { role?: string; phase?: string; label?: string }): number {
  return run.label === "Draft PR" || run.label === "Open PR" ? 5 : stageForPhase[run.role ?? run.phase ?? ""] ?? 0;
}

function reviewPassed(card: ProgressCard): boolean {
  const notes = [card.review?.gist, card.review?.notes].filter(Boolean).join("\n");
  if (!notes) return false;
  if (reviewApproves(notes)) return true;
  const verdict = /\bverdict\b[^\n]{0,200}/i.exec(notes)?.[0] ?? notes.slice(0, 600);
  return /\bpass\b/i.test(verdict) && !/(changes? (?:are )?(?:required|requested)|request(?:s|ed)? changes|needs? changes|must[- ]fix [1-9]|do not (?:ship|merge))/i.test(verdict);
}

/** Open or merged PR plus a passing review is Done. A closed PR still counts while the card stays ready for review. */
function prReviewReachedDone(card: ProgressCard): boolean {
  if (!card.prUrl || !reviewPassed(card)) return false;
  if (card.prState === "open" || card.prState === "merged" || !card.prState) return true;
  return card.prState === "closed" && (card.status === "ready-for-review" || card.status === "done");
}

function genuineDone(card: ProgressCard): boolean {
  return card.taskDone === true || card.status === "done";
}

function hasPr(card: ProgressCard): boolean {
  if (!card.prUrl) return false;
  return card.prState !== "closed" || card.status === "ready-for-review" || card.status === "done";
}

/** Build, Checks and PR only count when there was a real diff or a PR — not a plan-only investigation. */
function hasCodeProgress(card: ProgressCard, history: Array<{ role?: string; phase?: string; label?: string }>, runs?: readonly { phase: string }[]): boolean {
  if (hasPr(card)) return true;
  if (isNoCodeAuto(card.auto?.qaSkipped)) return false;
  return history.some((run) => stageForRun(run) >= 2) || !!runs?.some((run) => (stageForPhase[run.phase] ?? 0) >= 2 && run.phase !== "ready" && run.phase !== "Ready");
}

function creditedStage(raw: number, card: ProgressCard, history: Array<{ role?: string; phase?: string; label?: string }>, runs?: readonly { phase: string }[]): number {
  if (raw >= 6) {
    if (genuineDone(card) || prReviewReachedDone(card)) return 6;
    if (hasPr(card)) return 5;
    if (!hasCodeProgress(card, history, runs)) return 1;
    return 4;
  }
  if (raw >= 2 && raw !== 4 && !hasCodeProgress(card, history, runs)) return 1;
  return raw;
}

function isLive(card: ProgressCard, activity?: BatchItemActivity): boolean {
  return activity?.state === "active" || hasLiveWork(card);
}

export function threadProgress(card: ProgressCard, activity?: BatchItemActivity, runs?: readonly { runId: string; phase: string }[]) {
  // Card steps are newest first. Usage only includes priced runs, so merge rather than replacing history.
  const history = [...card.steps, ...(card.usage ?? []).filter((run) => !card.steps.some((step) => step.runId === run.runId))];
  const phase = card.auto?.phase;
  const liveRaw = activity ? stageForPhase[activity.phase] : phase === "verify" ? history[0]?.role === "review" ? 4 : 3 : phase ? stageForPhase[phase] : stageForStatus[card.status] ?? stageForPhase[history[0]?.role ?? ""] ?? 0;
  const durable = Math.max(
    genuineDone(card) ? 6 : 0,
    prReviewReachedDone(card) ? 6 : 0,
    hasPr(card) && card.prState !== "closed" ? 5 : 0,
    ...history.map((run) => creditedStage(stageForRun(run), card, history, runs)),
    ...(runs ?? []).map((run) => creditedStage(stageForPhase[run.phase] ?? 0, card, history, runs)),
  );
  // An active run always shows over the high-water mark (a new implement on a Done card is Build).
  // A cancelled or failed follow-up must not move the pill backwards.
  const stage = isLive(card, activity) ? (liveRaw ?? 0) : Math.max(creditedStage(liveRaw ?? 0, card, history, runs), durable);
  const latest = runs?.at(-1)?.runId ?? card.run?.runId ?? history[0]?.runId;
  const runIds = THREAD_STAGES.map((_, index) => {
    // Checks run on the host; their pill opens the worker that produced the artifact.
    const target = index === 3 ? 2 : index;
    const owned = runs?.findLast((run) => stageForPhase[run.phase] === target)?.runId;
    const step = history.find((run) => stageForRun(run) === target)?.runId;
    return owned ?? step ?? (index === 1 ? card.auto?.planRunId : undefined) ?? (index === stage ? latest : undefined);
  });
  return { stage, runIds, currentRunId: runIds[stage] ?? latest };
}
