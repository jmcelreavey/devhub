import type { BatchItemActivity, BatchOperation, BatchView } from "../../../../../packages/shared/ui-lib/storyboard/batches";
import type { BatchBriefDrift } from "./brief-drift";
import { orchestrationFailureReason } from "../../../../../packages/shared/ui-lib/storyboard/orchestration";
import { githubWaitSummary } from "./github-wait";
import { readWorkflow } from "../workflows/store";
import { batchMemberQaRuns } from "./capacity";
import { batchOperationActive } from "./store";
import { taskBriefIdentity } from "../../domains/tasks/source-context";

/** Read projection only: phase and activity remain owned by the existing execution records. */
export function batchActivity(view: BatchView, briefDrift: Record<string, BatchBriefDrift> = {}): NonNullable<BatchView["activity"]> {
  const items = Object.fromEntries(view.members.map((member) => {
    const child = view.children[member.taskId];
    const workflow = readWorkflow(member.taskId);
    const checks = workflow.checks.filter((check) => member.verification?.checkIds.includes(check.id));
    const workers = view.workers?.filter((worker) => worker.taskId === member.taskId) ?? [];
    const worker = workers.findLast((run) => run.state === "running");
    const queuedWorker = workers.findLast((run) => ["queued", "starting"].includes(run.state));
    const check = checks.find((check) => check.outcome === "running" && check.executionStarted && processAlive(check.ownerPid));
    const queuedCheck = checks.find((check) => check.outcome === "running" && !check.executionStarted && processAlive(check.ownerPid));
    const qaRuns = batchMemberQaRuns(view.id, member);
    const qa = qaRuns.findLast((run) => run.state === "running" && processAlive(run.ownerPid));
    const interrupted = checks.some((check) => check.outcome === "running" && !processAlive(check.ownerPid)) || qaRuns.some((run) => run.state === "running" && !processAlive(run.ownerPid));
    const phase = child?.auto?.phase;
    const awaitingChecks = phase === "verify" && !child?.auto?.runs?.some((run) => run.phase === "verify" && run.round === child.auto!.round);
    const pendingOperation = member.operations.findLast((operation) => ["intent", "outcome-unknown", "waiting"].includes(operation.state));
    const waitReason = pendingOperation?.state === "waiting" ? githubWaitSummary(pendingOperation) : undefined;
    const hostOperation = pendingOperation && batchOperationActive(view.id, member.taskId, pendingOperation.key);
    const label: BatchItemActivity["phase"] = member.terminal ? "Ready" : check || queuedCheck || awaitingChecks ? "Checks" : qa ? "Reviewing" : phase === "plan" || phase === "baseline" ? "Planning" : phase === "implement" ? "Implementing" : phase === "fix" ? "Fixing" : phase === "verify" ? "Reviewing" : phase === "draft-pr" ? "Publishing" : phase === "ready" ? "Ready" : "Prepared";
    const pipelinePending = !!member.pr?.pipelineFirst && !member.terminal && !["passing", "failing"].includes(member.pr.checks);
    const active = !!(worker || check || qa || hostOperation || pipelinePending);
    const approval = phase === "implement" && (view.settings.pauseAfterPlan || !view.settings.agentJudgement) && (!member.planApproved || member.planApprovalRevision !== taskBriefIdentity(member.taskId).revision) ? "plan-approval" as const : phase === "verify" && member.artifact && member.review?.verdict === "pass" && (view.settings.pauseBeforePublication || !view.settings.agentJudgement) && member.publicationApproved !== member.artifact.content ? "publication-approval" as const : undefined;
    const queuedReason = child?.auto?.waiting?.kind === "queued" ? child.auto.waiting.reason : undefined;
    const rawReason = waitReason ?? member.blocker ?? (interrupted ? "A check or QA worker stopped responding. Review its diagnostics before retrying." : undefined) ?? (queuedReason ? undefined : child?.auto?.waiting?.reason ?? child?.lastError) ?? (approval === "plan-approval" ? "Waiting for approval of the current saved plan." : approval === "publication-approval" ? "Waiting for approval to publish the reviewed artifact." : undefined);
    const reason = rawReason?.includes("brief changed outside this owned plan") ? briefDrift[member.taskId] === "plan-owned" ? "The planner updated the saved plan. Jira and the rest of the brief are unchanged; it is safe to acknowledge and retry." : "The task brief changed, or its original planning context is missing. Review the task note and Jira context before continuing." : rawReason ? orchestrationFailureReason(rawReason) : undefined;
    const state: BatchItemActivity["state"] = active ? "active" : member.closeout?.completedAt ? "complete" : reason || pendingOperation ? "waiting" : queuedCheck || queuedWorker || view.state === "running" && (queuedReason || child?.status === "starting" || !child && !member.terminal) ? "queued" : "idle";
    const step = check ? check.command : qa ? "Browser QA" : worker?.action === "discuss" ? "Checking the next decision" : worker ? `${label} worker` : queuedCheck ? queuedCheck.detail ?? `Queued: ${queuedCheck.command}` : queuedWorker ? "Worker queued" : pendingOperation ? operationSummary(pendingOperation) : member.terminal ? member.closeout?.completedAt ? "Work completed" : "Saving the final result" : approval === "plan-approval" ? "Review the saved plan" : approval === "publication-approval" ? "Review publication" : reason ? "Needs attention" : pipelinePending ? "PR pipeline running; independent review continues" : view.state === "paused" ? "Paused before the next step" : view.state === "cancelled" ? "Cancelled" : view.state === "prepared" ? "Review launch scope" : "Waiting for the next available worker";
    const evidence: BatchItemActivity["evidence"] = [
      { label: member.hasPlan ? "Plan and task note" : "Task note", href: "/notes/" + member.notePath },
      { label: "Activity and workflow", href: `/work?tab=orchestrate&batch=${view.id}&task=${encodeURIComponent(member.taskId)}&taskSection=activity&taskProfile=${encodeURIComponent(view.profile)}` },
      { label: "Task logs", href: `/work?tab=orchestrate&batch=${view.id}&task=${encodeURIComponent(member.taskId)}&taskSection=logs&taskProfile=${encodeURIComponent(view.profile)}` },
      ...checks.map((check) => ({ label: check.command, state: check.stale ? "stale" : check.outcome, path: check.logPath, href: `/work?tab=orchestrate&batch=${view.id}&task=${encodeURIComponent(member.taskId)}&taskSection=evidence&taskProfile=${encodeURIComponent(view.profile)}` })),
      ...workers.slice(-6).map((worker) => ({ label: worker.action ?? "Worker", state: worker.state, href: "/agents?run=" + worker.id })),
      ...(member.review ? [{ label: "Independent review", state: member.review.verdict, href: "/notes/" + member.review.notePath }] : []),
      ...(member.pr ? [{ label: member.pr.isDraft ? "Draft PR" : "Published PR", state: member.pr.checks, href: member.pr.url }] : []),
    ];
    const recent = [...workflow.events.map((event) => ({ at: event.at, text: event.summary })), ...member.operations.map((operation) => ({ at: operation.at, text: operationSummary(operation) }))].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 12);
    const updatedAt = [child?.updatedAt, ...workers.map((run) => new Date(run.updatedAt).toISOString()), ...recent.map((event) => event.at)].filter((at): at is string => !!at).sort().at(-1) ?? view.updatedAt;
    return [member.taskId, { taskId: member.taskId, phase: label, state, step, reason, waitingFor: approval, updatedAt, evidence, recent } satisfies BatchItemActivity];
  }));
  const activeCount = Object.values(items).filter((item) => item.state === "active").length;
  return {
    generatedAt: new Date().toISOString(), items, activeCount,
    scheduler: view.state === "paused" ? activeCount ? "Paused — finishing active steps" : "Paused — no new dispatch" : view.state === "running" ? "Host scheduler enabled" : view.state === "prepared" ? "Awaiting launch approval" : view.state === "cancelled" ? activeCount ? "Cancelled — finishing owned work" : "Cancelled" : "Settled",
    decision: view.workers?.some((worker) => worker.action === "discuss" && worker.state === "running") ? "active" : "idle",
    recent: [...view.events.map((event) => ({ ...event, text: batchEventSummary(event.text, view) })), ...Object.values(items).flatMap((item) => item.recent.map((event) => ({ ...event, taskId: item.taskId })))].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 40),
  };
}
function operationSummary(operation: BatchOperation): string {
  const kind = operation.key.split(":")[0];
  const label = ({ jira: "Jira status update", "local-commit": "Local commit", push: "Branch push", pr: "Pull request", "open-cursor": "Opening Cursor" } as Record<string, string>)[kind] ?? "Saved operation";
  if (operation.state === "waiting") return githubWaitSummary(operation);
  return label + ({ intent: " is in progress", succeeded: " completed", failed: " failed", "outcome-unknown": " needs confirmation before retrying" } as const)[operation.state];
}
function batchEventSummary(text: string, view: BatchView): string {
  const [action, taskId] = text.split(": ");
  const label = ({ pause: "Batch paused", resume: "Batch resumed", cancel: "Batch cancelled", retry: "Retry requested", "approve-plan": "Saved plan approved", "approve-publication": "Publication approved", "refresh-source": "Jira context refreshed", "acknowledge-source": "Task note and Jira context acknowledged", "refresh-jira": "Jira choices refreshed", "map-jira": "Jira destination saved" } as Record<string, string>)[action];
  return label ? label + (taskId ? ` · ${view.members.find((member) => member.taskId === taskId)?.title ?? "Batch item"}` : "") : text;
}
function processAlive(pid?: number) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code !== "ESRCH"; }
}
