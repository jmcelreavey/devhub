import type { BatchMember, OrchestrationBatch } from "../../../../../packages/shared/ui-lib/storyboard/batches";
import { listCapacityRuns } from "../agent-runs/store";
import { readWorkflow } from "../workflows/store";
import { readOrchestration } from "../storyboard/orchestration-store";
import { listRuns } from "../qa/store";
import { nativeBuildOwnedBy } from "./native-work";

export function batchMemberQaRuns(batchId: string, member: BatchMember) {
  const child = readOrchestration(member.taskId);
  if (child?.batchId !== batchId) return [];
  const generation = child.auto?.cycleId ?? child.createdAt;
  return listRuns().filter((run) => run.taskId === member.taskId && run.orchestrationId === generation);
}
export function batchMemberQaRunning(batchId: string, member: BatchMember) {
  return batchMemberQaRuns(batchId, member).some((run) => run.state === "running");
}

export function batchMemberChecksRunning(member: BatchMember): boolean {
  const owned = readOrchestration(member.taskId)?.batchId;
  return !!owned && nativeBuildOwnedBy(owned, member.taskId) || !!member.verification && readWorkflow(member.taskId).checks.some((check) => member.verification!.checkIds.includes(check.id) && check.outcome === "running");
}
export function batchWorkSlots(batch: OrchestrationBatch): number {
  return listCapacityRuns().filter((run) => run.spec.batchId === batch.id).length + batch.members.filter(batchMemberChecksRunning).length + batch.members.reduce((count, member) => count + batchMemberQaRuns(batch.id, member).filter((run) => run.state === "running").length, 0);
}

/** Get unfinished implementation into CI before spending every free slot on serial reviews. */
export function batchDispatchOrder(batch: OrchestrationBatch): BatchMember[] {
  if (batch.settings.endpoint !== "ready-pr" || !batch.settings.agentJudgement || batch.settings.pauseBeforePublication) return batch.members;
  const priority = (member: BatchMember) => {
    if (member.terminal || member.blocker || member.mode === "plan-only") return 3;
    const child = readOrchestration(member.taskId);
    const phase = child?.batchId === batch.id ? child.auto?.phase : undefined;
    if (!member.pr && (!phase || ["plan", "baseline", "implement", "fix"].includes(phase))) return 0;
    return phase === "fix" ? 1 : 2;
  };
  return batch.members.map((member, index) => ({ member, index, priority: priority(member) }))
    .sort((a, b) => a.priority - b.priority || a.index - b.index).map(({ member }) => member);
}
