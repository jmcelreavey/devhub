import type { BatchRole, BatchSettings, BatchSelection, NativePolicy } from "../../actions/orchestration-batches.ts";
import type { OrchestrationSummary } from "./orchestration.ts";
import type { SourceContextView } from "../../tasks/source-context.ts";
import type { TaskImplementReadyValue } from "../../actions/task-agent.ts";

export interface BatchOperation {
  key: string;
  state: "intent" | "succeeded" | "failed" | "outcome-unknown" | "waiting";
  at: string;
  detail?: string;
  value?: string;
  retryAt?: string;
  waitStartedAt?: string;
  waitAttempt?: number;
}
/**
 * Workers a batch may run at once. Unset runs one per distinct repository, 2 to 4: members in one repository take
 * turns on its shared checkout anyway, while different repositories never contend.
 */
export function batchConcurrency(batch: { settings: Pick<BatchSettings, "concurrency">; members: Array<Pick<BatchMember, "repo">> }): number {
  if (batch.settings.concurrency) return batch.settings.concurrency;
  const repos = new Set(batch.members.flatMap((member) => member.repo ? [member.repo.cwd] : [])).size;
  return Math.min(4, Math.max(2, repos));
}
export interface BatchMember {
  taskId: string;
  date: string;
  title: string;
  mode: "plan-only" | "implement";
  repo?: { name: string; cwd: string; remote: string; branch: string; sha: string; fetchedAt: string; destination: string; native?: NativePolicy };
  jira?: { key: string; status: string; kickoff?: { id: string; to: string }; publication?: { id: string; to: string }; transitions?: Array<{ id: string; name: string; to: string; statusCategory?: string }> };
  sourceRevision?: string;
  briefRevision?: string;
  planInput?: { sourceRevision: string; briefRevision: string; outsidePlan: string };
  planApprovalRevision?: string;
  notePath: string;
  hasPlan: boolean;
  dependencies: string[];
  childId?: string;
  workflowId?: string;
  blocker?: string;
  operations: BatchOperation[];
  planApproved?: boolean;
  publicationApproved?: string;
  artifact?: { fingerprint: string; content: string; cwd: string; base: string; head: string };
  actualRoles?: Partial<Record<"orchestrator" | "implementer" | "reviewer", BatchRole & { runId: string; conversationId: string; at: string }>>;
  /** `fixedFrom`: the reviewer fixed its findings, so `fingerprint` is the post-fix artifact it vouches for and `fixedFrom` the one it was given. */
  review?: { runId: string; fingerprint: string; verdict: "pass" | "changes-requested"; findings: string; notePath: string; fixed?: string; fixedFrom?: string };
  pr?: { url: string; head: string; base: string; state: string; checks: string; checkedAt?: string; isDraft?: boolean; pipelineFirst?: boolean; ciUnreportedSince?: string };
  gaps: string[];
  cleanup?: string;
  decisions?: Array<{ key: string; runId: string; notePath: string; verdict?: "proceed" | "wait"; reason?: string }>;
  /** The last "wait" verdict and a hash of what it judged, so an unchanged retry does not pay for the same answer. */
  lastWait?: { key: string; context: string; reason: string };
  verification?: { fingerprint: string; checkIds: string[] };
  terminal?: "plan-ready" | "ready-for-pr" | "published";
  publicationDraft?: { title: string; body: string; commitMessage: string; fingerprint: string };
  decisionAttempt?: number;
  closeout?: { generation: string; receipts: string[]; completedAt?: string };
}
export interface OrchestrationBatch {
  version: 1;
  id: string;
  requestId: string;
  profile: string;
  revision: number;
  state: "prepared" | "running" | "paused" | "cancelled" | "settled";
  createdAt: string;
  updatedAt: string;
  origin: string;
  settings: BatchSettings;
  selections: BatchSelection[];
  duplicates: string[];
  members: BatchMember[];
  grant?: { at: string; expiresAt: string; digest: string };
  events: Array<{ at: string; text: string }>;
}
export interface BatchView extends OrchestrationBatch {
  /** Derived from the owning child, worker, QA and TaskWorkflow records on every read. */
  activity?: BatchActivity;
  readiness?: Record<string, TaskImplementReadyValue>;
  sourceContexts?: Record<string, SourceContextView>;
  children: Record<string, OrchestrationSummary>;
  workers?: Array<{ id: string; taskId?: string; action?: string; state: string; updatedAt: number; conversationId?: string; actualRuntime?: BatchRole & { verifiedAt: string }; inputTokens?: number; outputTokens?: number; costUsd?: number; error?: string }>;
  skillFollowups?: Array<{ id: string; skill: string; reason: string; waiting: boolean; unavailable?: string }>;
}

export interface BatchItemActivity {
  taskId: string;
  phase: "Prepared" | "Planning" | "Implementing" | "Checks" | "Reviewing" | "Fixing" | "Publishing" | "Ready";
  state: "active" | "queued" | "waiting" | "idle" | "complete";
  step: string;
  reason?: string;
  waitingFor?: "plan-approval" | "publication-approval";
  updatedAt: string;
  evidence: Array<{ label: string; href?: string; path?: string; state?: string }>;
  recent: Array<{ at: string; text: string }>;
}
export interface BatchActivity {
  generatedAt: string;
  scheduler: string;
  decision: "active" | "idle";
  activeCount: number;
  items: Record<string, BatchItemActivity>;
  recent: Array<{ at: string; text: string; taskId?: string }>;
}

export interface BatchJiraTransitionChoice {
  id: string;
  name: string;
  to: string;
  statusCategory?: string;
}

export function batchJiraTransitionAllowed(transition: Pick<BatchJiraTransitionChoice, "to" | "statusCategory">): boolean {
  if (transition.statusCategory === "done" || /^(done|closed|resolved|cancelled|completed)$/i.test(transition.to)) return false;
  return transition.statusCategory === "indeterminate" || /^(in progress|(in )?code review|in review|review)$/i.test(transition.to);
}

export function defaultBatchJiraTransition<T extends BatchJiraTransitionChoice>(
  transitions: readonly T[],
  stage: "kickoff" | "publication",
): T | undefined {
  const allowed = transitions.filter(batchJiraTransitionAllowed);
  if (stage === "kickoff") {
    const matches = allowed.filter((item) => /^in progress$/i.test(item.to));
    return matches.length === 1 ? matches[0] : undefined;
  }
  const codeReview = allowed.filter((item) => /^(in )?code review$/i.test(item.to));
  if (codeReview.length === 1) return codeReview[0];
  const review = allowed.filter((item) => /^(in )?code review$|^in review$|^review$/i.test(item.to));
  return review.length === 1 ? review[0] : undefined;
}

export function formatJiraTransitionChoice(choice: BatchJiraTransitionChoice): string {
  const sameName = choice.name.trim().toLowerCase() === choice.to.trim().toLowerCase();
  const base = sameName ? choice.to : `${choice.to} (${choice.name})`;
  if (choice.statusCategory === "done" || /^(done|closed|resolved|cancelled|completed)$/i.test(choice.to)) {
    return `${base} (outside batch scope)`;
  }
  if (!batchJiraTransitionAllowed(choice)) {
    return `${base} (not an active stage)`;
  }
  return base;
}
