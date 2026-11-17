import { createHash } from "node:crypto";
import type { Notification } from "../../../../../packages/shared/notifications/types";

export const notificationVersion = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

export function notification(item: Omit<Notification, "read" | "dismissed">): Notification {
  return { ...item, read: false, dismissed: false };
}

export function taskLink(taskId: string): string {
  return `/work?task=${encodeURIComponent(taskId)}`;
}

export function batchLink(batchId: string): string {
  return `/work?batch=${encodeURIComponent(batchId)}`;
}

function shortReason(reason: string | undefined, fallback: string): string {
  if (!reason?.trim()) return fallback;
  const first = reason.trim().split(/(?<=\.)\s/)[0] ?? reason.trim();
  return first.length > 140 ? `${first.slice(0, 137)}…` : first;
}

export interface TaskInfo {
  id: string;
  text: string;
  repo?: string;
}

export interface NeedsYouRow {
  taskId: string;
  status: string;
  updatedAt: string;
  repoName?: string;
  prUrl?: string;
  auto?: { waiting?: { kind: string; reason?: string } };
}

export interface WorkflowReviewRow {
  taskId: string;
  reviews: Array<{ runId: string; verdict: "pass" | "changes-requested" | string; findings?: string; recordedAt: string; stale?: boolean }>;
}

export interface AuthoredPrRow {
  title: string;
  url: string;
  repo: string;
  author?: { login: string; avatarUrl?: string };
  updatedAt?: string;
  createdAt?: string;
  headSha?: string;
  checks?: string;
  reviewDecision?: string;
  approved?: boolean;
  draft?: boolean;
  feedback?: HumanFeedback;
}

export interface HumanFeedbackActivity {
  author: string;
  at: string;
  body?: string;
  state?: string;
  bot?: boolean;
}

export interface HumanFeedback {
  url: string;
  self?: string;
  activity?: HumanFeedbackActivity[];
}

export interface BatchRow {
  id: string;
  state: string;
  updatedAt: string;
  profile?: string;
  members?: Array<{ title?: string; pr?: { url?: string } }>;
}

export interface PrCreatedRow {
  taskId: string;
  status: string;
  updatedAt: string;
  repoName?: string;
  prUrl?: string;
}

const WAITING_FALLBACK: Record<string, string> = {
  failure: "A run failed and stopped",
  questions: "An agent is asking a question",
  "plan-approval": "A plan needs your approval",
};

/** One notification per task currently parked on the orchestration needs-you status. */
export function needsYouNotifications(rows: readonly NeedsYouRow[], tasks: ReadonlyMap<string, TaskInfo>): Notification[] {
  return rows.flatMap(row => {
    if (row.status !== "needs-you") return [];
    const task = tasks.get(row.taskId);
    const waiting = row.auto?.waiting;
    const reason = shortReason(waiting?.reason, WAITING_FALLBACK[waiting?.kind ?? ""] ?? "Auto mode needs a decision");
    return [notification({
      id: `task:${row.taskId}`,
      version: notificationVersion(["needs-you", waiting?.kind, waiting?.reason]),
      source: "agent",
      severity: waiting?.kind === "failure" ? "urgent" : "action",
      title: task?.text || "A task needs you",
      reason,
      repo: task?.repo ?? row.repoName,
      link: row.prUrl || taskLink(row.taskId),
      createdAt: row.updatedAt,
    })];
  });
}

/** Latest independent/auto review verdict per task, once per review (id+version). */
export function autoReviewNotifications(rows: readonly WorkflowReviewRow[], tasks: ReadonlyMap<string, TaskInfo>): Notification[] {
  return rows.flatMap(row => {
    const latest = [...row.reviews].sort((a, b) => b.recordedAt.localeCompare(a.recordedAt))[0];
    if (!latest) return [];
    const task = tasks.get(row.taskId);
    const verdict = latest.verdict === "pass" ? "approved" : latest.verdict === "changes-requested" ? "requested changes" : latest.verdict;
    return [notification({
      id: `review:${row.taskId}`,
      version: notificationVersion([latest.runId, latest.verdict, latest.recordedAt]),
      source: "github",
      severity: latest.verdict === "changes-requested" ? "action" : "info",
      title: task?.text || "Review finished",
      reason: `Auto review ${verdict}`,
      repo: task?.repo,
      link: taskLink(row.taskId),
      createdAt: latest.recordedAt,
    })];
  });
}

function latestHumanReview(feedback: HumanFeedback | undefined): HumanFeedbackActivity | undefined {
  const self = feedback?.self?.toLowerCase();
  const humans = (feedback?.activity ?? []).filter(item => !item.bot && item.author && item.author.toLowerCase() !== self);
  return humans.sort((a, b) => b.at.localeCompare(a.at))[0];
}

function humanReviewReason(activity: HumanFeedbackActivity): string {
  const state = (activity.state ?? "").toUpperCase();
  const who = activity.author ? ` by @${activity.author}` : "";
  if (state === "CHANGES_REQUESTED" || state === "REQUEST_CHANGES") return `Changes requested${who}`;
  if (state === "APPROVED" || state === "APPROVE") return `Approved${who}`;
  return `Reviewed${who}`;
}

/** CI failures and human review/approve/changes on PRs the owner authored. */
export function authoredPrNotifications(authored: readonly AuthoredPrRow[], feedback: readonly HumanFeedback[] = []): Notification[] {
  const feedbackByUrl = new Map(feedback.map(item => [item.url.toLowerCase(), item]));
  return authored.flatMap(pr => {
    const snapshot = pr.feedback ?? feedbackByUrl.get(pr.url.toLowerCase());
    const human = latestHumanReview(snapshot);
    const failing = pr.checks === "failing";
    const changes = pr.reviewDecision === "CHANGES_REQUESTED";
    const ready = !pr.draft && (pr.approved === true || pr.reviewDecision === "APPROVED") && (pr.checks === "passing" || pr.checks === "none" || !pr.checks);
    if (!failing && !changes && !ready && !human) return [];
    const reason = failing ? "Your PR has failing checks"
      : changes ? "Changes requested on your PR"
      : ready ? "Your PR is ready to merge"
      : humanReviewReason(human!);
    return [notification({
      id: `${failing ? "ci" : "pr"}:${pr.url.toLowerCase()}`,
      version: notificationVersion([reason, pr.updatedAt, pr.headSha, pr.checks, pr.reviewDecision, human?.at, human?.state]),
      source: failing ? "ci" : "github",
      severity: failing ? "urgent" : "action",
      title: pr.title,
      reason,
      author: pr.author,
      repo: pr.repo,
      link: pr.url,
      createdAt: pr.updatedAt ?? pr.createdAt ?? human?.at ?? "1970-01-01T00:00:00.000Z",
    })];
  });
}

const PR_CREATED_STATUSES = new Set(["pr-created", "ready-for-review"]);

/** A task reached PR-created / ready-for-review. Version is the item and its state, not the record's latest write time. */
export function prCreatedNotifications(rows: readonly PrCreatedRow[], tasks: ReadonlyMap<string, TaskInfo>): Notification[] {
  return rows.flatMap(row => {
    if (!PR_CREATED_STATUSES.has(row.status)) return [];
    const task = tasks.get(row.taskId);
    return [notification({
      id: `orch:${row.taskId}:pr-created`,
      version: notificationVersion([row.status, row.prUrl]),
      source: "github",
      severity: "info",
      title: task?.text || "A PR is ready",
      reason: row.status === "pr-created" ? "PR created" : "Ready for review",
      repo: task?.repo ?? row.repoName,
      link: row.prUrl || taskLink(row.taskId),
      createdAt: row.updatedAt,
    })];
  });
}

/** A work batch settled (finished). Version is the settled state, not the ledger's latest write time. */
export function batchFinishedNotifications(rows: readonly BatchRow[], profile?: string): Notification[] {
  return rows.flatMap(row => {
    if (row.state !== "settled") return [];
    if (profile && row.profile && row.profile !== profile) return [];
    const named = (row.members ?? []).map(member => member.title).filter(Boolean);
    const title = named.length === 1 ? named[0]! : named.length > 1 ? `${named[0]} and ${named.length - 1} more` : "Work batch finished";
    const prUrl = (row.members ?? []).map(member => member.pr?.url).find(Boolean);
    return [notification({
      id: `batch:${row.id}`,
      version: notificationVersion([row.state]),
      source: "agent",
      severity: "info",
      title,
      reason: "Work batch finished",
      link: prUrl || batchLink(row.id),
      createdAt: row.updatedAt,
    })];
  });
}

/** Last write per id wins, so a repeated poll cannot add a second copy of the same event. */
export function dedupeNotifications(items: readonly Notification[]): Notification[] {
  return [...new Map(items.map(item => [item.id, item])).values()];
}
