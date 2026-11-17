import type { BatchMember } from "../../../../../packages/shared/ui-lib/storyboard/batches";
import { buildEntityRefFromInput } from "../../../../../packages/shared/ui-lib/entity-links/build-ref";
import { taskStorage } from "../../domains/storage/tasks";
import { getActiveTasksDir } from "../notes/dir";
import { patchTaskAgentRun, setTaskAgentHandoff } from "../../domains/tasks/task-agent-runs";
import { updateTaskNoteSections } from "../../domains/tasks/task-note-sections";
import { mutateOrchestration, readOrchestration } from "../storyboard/orchestration-store";
import { stopPreview } from "../storyboard/preview";
import { readWorkflow, updateWorkflow } from "../workflows/store";
import { mutateBatch, readBatch } from "./store";
import { recoverNativeBuildLease, nativeBuildOwnedBy } from "./native-work";
import { getNotesDir } from "../notes/dir";
import { withPluginMutationLock } from "../plugins/lock";
import path from "node:path";
import { acknowledgeSourceContext, readSourceContext, taskBriefIdentity } from "../../domains/tasks/source-context";
import { batchScopeDigest } from "./service";

// The card prints this under the task title, so it must not repeat the title.
const CLOSEOUT_SUMMARY: Record<NonNullable<BatchMember["terminal"]>, string> = {
  "plan-ready": "Plan reviewed and ready.",
  "ready-for-pr": "Reviewed and ready for a PR.",
  published: "PR published. Ready for your review.",
};

export async function requestBatchTerminal(batchId: string, taskId: string, terminal: NonNullable<BatchMember["terminal"]>) {
  const child = readOrchestration(taskId);
  if (!child || child.batchId !== batchId) throw new Error("Terminal closeout needs the exact owned child.");
  await mutateBatch(batchId, (batch) => {
    const member = batch.members.find((item) => item.taskId === taskId)!;
    member.terminal = terminal;
    member.closeout ??= { generation: child.auto?.cycleId ?? child.createdAt, receipts: [] };
  });
}

/** A terminal marker is an intent. Claims remain held until every owning pathway has a receipt. */
export async function recoverBatchCloseout(batchId: string, taskId: string) {
  return withPluginMutationLock(path.join(getNotesDir(), ".config", "orchestration-batches", "closeout", batchId, taskId), () => closeoutOwnedMember(batchId, taskId));
}
async function closeoutOwnedMember(batchId: string, taskId: string) {
  const batch = readBatch(batchId), member = batch.members.find((item) => item.taskId === taskId)!;
  if (!member.terminal || member.closeout?.completedAt) return;
  const child = readOrchestration(taskId);
  if (!child?.auto || child.batchId !== batchId) throw new Error("Terminal closeout cannot find its owned child.");
  const generation = child.auto.cycleId ?? child.createdAt;
  if (member.closeout && member.closeout.generation !== generation) throw new Error("Terminal closeout belongs to another child generation.");
  if (!member.closeout) await requestBatchTerminal(batchId, taskId, member.terminal);
  const step = async (key: string, write: () => Promise<unknown>) => {
    if (readBatch(batchId).members.find((item) => item.taskId === taskId)!.closeout!.receipts.includes(key)) return;
    await write();
    await mutateBatch(batchId, (current) => { const receipts = current.members.find((item) => item.taskId === taskId)!.closeout!.receipts; if (!receipts.includes(key)) receipts.push(key); });
  };
  await step("resources", async () => { await recoverNativeBuildLease(batchId, taskId, true); if (nativeBuildOwnedBy(batchId, taskId)) throw new Error("Owned native cleanup is still active."); stopPreview(taskId); await mutateBatch(batchId, (current) => { current.members.find((item) => item.taskId === taskId)!.cleanup = "Stopped owned preview and check processes. Kept the leased device, owned build outputs, checkout, branch and evidence; no shared service was stopped."; }); });
  if (member.terminal === "published") {
    if (!member.pr || !member.artifact || member.pr.head !== member.artifact.head || member.pr.state !== "OPEN") throw new Error("Closeout requires the verified published PR and exact head.");
    const ref = buildEntityRefFromInput("pr", member.pr.url);
    await step("task-pr", async () => taskStorage(getActiveTasksDir()).withWriteLock(async (storage) => {
      const task = await storage.find(taskId);
      if (!task) throw new Error("Canonical task disappeared before PR closeout.");
      const links = task.links ?? [];
      if (!links.some((link) => link.kind === "pr" && link.id === ref.id && link.href === ref.href)) await storage.patch(taskId, { links: [...links.filter((link) => !(link.kind === "pr" && link.id === ref.id)), ref] });
    }));
    await step("source-pr", async () => {
      if (!member.sourceRevision) return;
      const source = readSourceContext(taskId);
      if (source.snapshot?.revision !== member.sourceRevision || source.snapshot.source.truncated) throw new Error("Jira changed before recording the published PR link.");
      const identity = taskBriefIdentity(taskId, [], ref);
      if (identity.revision === member.briefRevision && !source.stale) return;
      if (!identity.beforeOwnedOutputLink.includes(member.briefRevision ?? "")) throw new Error("The task brief changed beyond its exact published PR link.");
      await acknowledgeSourceContext(taskId, member.sourceRevision, identity.revision);
      await mutateBatch(batchId, (current) => {
        const saved = current.members.find((item) => item.taskId === taskId)!;
        const latest = readSourceContext(taskId);
        if (saved.sourceRevision !== member.sourceRevision || saved.briefRevision !== member.briefRevision || latest.snapshot?.revision !== member.sourceRevision || latest.briefRevision !== identity.revision) throw new Error("The source or brief changed while recording the PR link.");
        saved.briefRevision = identity.revision;
        if (current.grant) current.grant.digest = batchScopeDigest(current);
      });
    });
    await step("run-pr", async () => {
      const implementer = child.auto!.runs.filter((run) => ["implement", "fix"].includes(run.phase)).at(-1);
      if (!implementer || !await patchTaskAgentRun(taskId, implementer.runId, { prUrl: member.pr!.url, prState: "open", cwd: member.artifact!.cwd, codeFingerprint: member.artifact!.fingerprint })) throw new Error("The linked implementation run is missing from PR closeout.");
    });
    await step("note-pr", async () => updateTaskNoteSections({ taskId, date: member.date }, { op: "set_meta", addLinks: [ref] }));
  }
  await step("workflow", async () => updateWorkflow(taskId, undefined, (workflow) => {
    const summary = `Batch ${batchId}: ${member.terminal}; PR ${member.pr?.url ?? "not published"}; head ${member.artifact?.head ?? "plan"}; Jira ${member.jira?.status ?? "not linked"}`;
    if (workflow.events.some((event) => event.summary === summary)) return;
    workflow.stage = member.terminal === "plan-ready" ? "plan" : member.terminal === "published" ? "draft-pr" : "approve";
    workflow.status = "waiting-user";
    return summary;
  }));
  await step("child", async () => mutateOrchestration(taskId, null, (current) => {
    if (!current?.auto || current.batchId !== batchId || (current.auto.cycleId ?? current.createdAt) !== generation) throw new Error("Child generation changed during closeout.");
    current.auto.phase = "ready"; current.status = "ready-for-review"; delete current.lastError; return current;
  }));
  const checks = readWorkflow(taskId).checks.filter((check) => member.verification?.checkIds.includes(check.id));
  const handoff = `Batch ${batchId}: ${member.terminal}.\nPR: ${member.pr?.url ?? "Not published"}. Exact head: ${member.artifact?.head ?? "Reviewed plan"}. Artifact: ${member.artifact?.fingerprint ?? "none"}.\nChecks: ${checks.map((check) => `${check.command}: ${check.outcome} (exit ${check.exitCode ?? "unknown"}, ${check.runtime ?? "runtime in receipt"}; ${check.logPath ?? "no log"}; ${check.detail ?? "no extra execution detail"})`).join("; ") || "Plan review only"}. Remote checks: ${member.pr?.checks ?? "not applicable"}.\nIndependent review: ${member.review?.verdict ?? "missing"}, ${member.review?.runId ?? "missing"}, ${member.review?.notePath ?? "missing"}.\nJira: ${member.jira ? `${member.jira.key} — ${member.jira.status}` : "Not linked"}.\nAcceptance gaps: ${member.gaps.join("; ") || "None recorded"}.\nCleanup: ${readBatch(batchId).members.find((item) => item.taskId === taskId)!.cleanup}`;
  await step("handoff", async () => setTaskAgentHandoff(taskId, handoff, { mode: "append" }));
  await step("note", async () => {
    await updateTaskNoteSections({ taskId, date: member.date }, { op: "set_status", status: member.terminal === "plan-ready" ? "planning" : "ready-for-review" });
    await updateTaskNoteSections({ taskId, date: member.date }, { op: "set_status_update", statusUpdate: { summary: CLOSEOUT_SUMMARY[member.terminal!], whatChanged: member.pr ? `Published ${member.pr.url} at ${member.pr.head}.` : "Saved the independently reviewed artifact without publication.", currentState: handoff, nextStep: member.terminal === "plan-ready" ? "Choose implementation separately." : "Human review; merge and completion are separate actions." } });
  });
  await mutateBatch(batchId, (current) => { const saved = current.members.find((item) => item.taskId === taskId)!; saved.closeout!.completedAt = new Date().toISOString(); if (saved.blocker?.startsWith("Closeout needs recovery") || saved.blocker?.startsWith("Terminal closeout")) delete saved.blocker; });
}
