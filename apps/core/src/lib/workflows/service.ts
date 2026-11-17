import { randomUUID } from "node:crypto";
import { workflowActionSchema } from "../../../../../packages/shared/actions/workflows";
import { listAgentRuns, readAgentRun } from "../agent-runs/store";
import { validateAgentCwd } from "../agent-runs/dispatch";
import { execExternal } from "../exec-external";
import { listTaskAgentRuns, latestImplementationRun, taskRunRole, upsertTaskAgentRun, patchTaskAgentRun, mapAgentRunStateToTaskStatus } from "../../domains/tasks/task-agent-runs";
import { contentHash, evidenceReady, invalidateEvidence, readWorkflow, recordWorkflowRun, updateWorkflow } from "./store";
import { readOrchestration } from "../storyboard/orchestration-store";
import { readBatchLedger } from "../orchestration-batches/store";
import { worktreeFingerprint } from "./fingerprint";
import type { TaskWorkflow } from "../../../../../packages/shared/ui-lib/workflows/types";

export const WorkflowAction = workflowActionSchema;
export type { WorkflowActionInput } from "../../../../../packages/shared/actions/workflows";
import type { WorkflowActionInput } from "../../../../../packages/shared/actions/workflows";

export async function recoverWorkflowRuns(taskId: string, aliases: Set<string>): Promise<void> {
  for (const run of listAgentRuns(Number.MAX_SAFE_INTEGER).sort((a, b) => a.status.updatedAt - b.status.updatedAt)) {
    if (!run.spec.activity?.taskId || !aliases.has(run.spec.activity.taskId)) continue;
    await upsertTaskAgentRun({ taskId, runId: run.spec.id, role: taskRunRole(run.spec.activity.action), provider: run.spec.provider, startedAt: new Date(run.spec.createdAt).toISOString(), sessionId: run.status.sessionId, status: mapAgentRunStateToTaskStatus(run.status.state) });
    await patchTaskAgentRun(taskId, run.spec.id, { cwd: run.spec.cwd });
    await recordWorkflowRun({ ...run.spec, activity: { ...run.spec.activity, taskId } }, run.status);
  }
}

export function implementationForTask(taskId: string) {
  const linked = latestImplementationRun(listTaskAgentRuns(taskId));
  const run = linked ? readAgentRun(linked.runId) : null;
  if (!run) throw new Error("Start an implementation run before recording evidence.");
  // Auto mode pins one checkout for the whole task. Later draft-PR retries are also "implement" runs and can start elsewhere,
  // which changed the fingerprint and marked finished checks and reviews out of date.
  const pinned = readOrchestration(taskId)?.auto?.work;
  const pinnedCwd = pinned?.worktree?.path ?? pinned?.cwd;
  let cwd: string | null = null;
  if (pinnedCwd) { try { cwd = validateAgentCwd(pinnedCwd); } catch { cwd = null; } }
  return { run, cwd: cwd ?? validateAgentCwd(run.spec.cwd) };
}

function applyWorkflowEvidence(state: TaskWorkflow, fingerprint: string): boolean {
  const before = JSON.stringify(state);
  invalidateEvidence(state, fingerprint);
  for (const check of state.checks) {
    let owned = false;
    if (check.ownerPid) { try { process.kill(check.ownerPid, 0); owned = true; } catch { /* A dead process cannot finish its saved check. */ } }
    if (check.outcome === "running" && !check.batchId && !owned && (!check.executionStarted || Date.parse(check.startedAt) < Date.now() - (check.timeoutMs ?? 600000) - 60000)) {
      check.outcome = "interrupted";
      check.finishedAt = new Date().toISOString();
      check.detail = "No completion was recorded. Inspect the checkout before running checks again.";
      if (!["paused", "complete", "abandoned"].includes(state.status)) state.status = "blocked";
    }
  }
  return JSON.stringify(state) !== before;
}

/** Publication receipts describe the released task branch, not whatever now occupies its shared checkout. */
function closedPublishedBatch(taskId: string, workflow: TaskWorkflow): boolean {
  const published = workflow.stage === "draft-pr" && workflow.status === "waiting-user";
  const lastChange = workflow.events.findLast((event) => !["Updates read", "Marked unread"].includes(event.summary));
  const invalidated = workflow.stage === "verify" && workflow.status === "blocked" && lastChange?.summary === "Evidence changed or verification was interrupted";
  if (!published && !invalidated) return false;
  const child = readOrchestration(taskId);
  if (!child?.batchId || child.status !== "ready-for-review" || child.auto?.phase !== "ready") return false;
  const ledger = readBatchLedger();
  const batch = ledger.batches.find((item) => item.id === child.batchId);
  const member = batch?.members.find((item) => item.taskId === taskId);
  if (!batch || member?.terminal !== "published" || !member.closeout?.completedAt || member.closeout.generation !== (child.auto.cycleId ?? child.createdAt) || ledger.claims[`${batch.profile}:${taskId}`]) return false;
  if (!member.artifact || member.pr?.head !== member.artifact.head || member.review?.verdict !== "pass" || member.review.fingerprint !== member.artifact.fingerprint || member.verification?.fingerprint !== member.artifact.fingerprint) return false;
  if (!member.verification.checkIds.includes(workflow.checks.at(-1)?.id ?? "") || workflow.reviews.at(-1)?.runId !== member.review.runId) return false;
  const closeout = workflow.events.findLastIndex((event) => event.summary.startsWith(`Batch ${batch.id}: published; PR ${member.pr!.url}; head ${member.artifact!.head}; Jira `));
  if (closeout < 0 || workflow.events.slice(closeout + 1).some((event) => !["Updates read", "Marked unread", "Evidence changed or verification was interrupted", "Restored the published batch result after its shared checkout was released"].includes(event.summary))) return false;
  const implementation = latestImplementationRun(listTaskAgentRuns(taskId));
  return !!implementation && child.auto.runs.some((run) => run.runId === implementation.runId && ["implement", "fix"].includes(run.phase));
}

/** Read-time recovery never reruns an uncertain command. */
export async function refreshWorkflowEvidence(taskId: string): Promise<TaskWorkflow> {
  const current = readWorkflow(taskId);
  if (!current.checks.length && !current.proposals.length) return current;
  if (["complete", "abandoned"].includes(current.status)) return current;
  if (closedPublishedBatch(taskId, current)) {
    if (current.stage === "draft-pr" && current.status === "waiting-user") return current;
    return updateWorkflow(taskId, undefined, (state) => {
      if (!closedPublishedBatch(taskId, state)) return;
      state.stage = "draft-pr"; state.status = "waiting-user";
      return "Restored the published batch result after its shared checkout was released";
    });
  }
  let fingerprint: string;
  try {
    fingerprint = await worktreeFingerprint(implementationForTask(taskId).cwd);
  } catch {
    fingerprint = "checkout-unavailable";
  }
  if (!applyWorkflowEvidence(structuredClone(current), fingerprint)) return current;
  return updateWorkflow(taskId, undefined, (state) => {
    if (applyWorkflowEvidence(state, fingerprint)) return "Evidence changed or verification was interrupted";
  });
}

export async function actOnWorkflow(input: WorkflowActionInput): Promise<{ workflow: TaskWorkflow; checkId?: string }> {
  if (input.action === "seen" || input.action === "unseen" || input.action === "status") {
    const workflow = await updateWorkflow(input.taskId, input.revision, (state) => {
      if (input.action === "unseen") {
        // The write bumps revision past this, so the latest update reads as new again.
        if (state.seenRevision < state.revision) return;
        state.seenRevision = state.revision;
        return "Marked unread";
      }
      if (input.action === "seen") {
        if (state.seenRevision === state.revision) return;
        state.seenRevision = state.revision + 1;
        return "Updates read";
      }
      state.status = input.status;
      return "Workflow " + input.status;
    });
    return { workflow };
  }
  const { run, cwd } = implementationForTask(input.taskId);
  const fingerprint = await worktreeFingerprint(cwd);
  let checkId: string | undefined;
  const workflow = await updateWorkflow(input.taskId, input.revision, (state) => {
    if (["paused", "complete", "abandoned"].includes(state.status) && input.action !== "receipt") throw new Error("Resume the workflow before continuing.");
    invalidateEvidence(state, fingerprint);
    if (input.action === "verify") {
      // Only the batch owner can prove a running or uncertain command has stopped.
      if (state.checks.some((check) => check.batchId && check.outcome === "running")) throw new Error("A batch still owns verification for this task. Recover or cancel its checks in Work > Orchestrate before using normal Verify.");
      if (state.checks.some((check) => check.outcome === "running" && Date.parse(check.startedAt) > Date.now() - 660000)) throw new Error("Verification is already running.");
      for (const check of state.checks) if (check.outcome === "running") check.outcome = "interrupted";
      checkId = randomUUID();
      state.checks.push({ id: checkId, runId: run.spec.id, cwd, fingerprint, command: "npm run verify", startedAt: new Date().toISOString(), exitCode: null, outcome: "running" });
      state.stage = "verify";
      state.status = "active";
      return "Verification started";
    }
    if (input.action === "review") {
      const reviewRun = listTaskAgentRuns(input.taskId).find((item) => item.runId === input.runId && item.role === "review");
      if (!reviewRun || reviewRun.status !== "done") throw new Error("Choose a completed reviewer linked to this task.");
      if (reviewRun.codeFingerprint !== fingerprint) throw new Error("The code changed after this review started. Request another review.");
      const check = state.checks.at(-1);
      if (check?.outcome !== "passed" || check.stale || check.fingerprint !== fingerprint) throw new Error("Verify this code before recording a review.");
      state.reviews.push({ runId: input.runId, fingerprint, verdict: input.verdict, findings: input.findings, recordedAt: new Date().toISOString() });
      state.stage = input.verdict === "pass" ? "approve" : "implement";
      state.status = input.verdict === "pass" ? "waiting-user" : "blocked";
      return input.verdict === "pass" ? "Review accepted" : "Review requires changes";
    }
    if (input.action === "propose") {
      if (!evidenceReady(state, fingerprint)) throw new Error("Passing checks and an independent review of this code are required.");
      state.proposals.push({ id: randomUUID(), kind: input.kind, runId: run.spec.id, fingerprint, destination: input.destination, content: input.content, contentHash: contentHash(input.content), expiresAt: new Date(Date.now() + 15 * 60000).toISOString(), state: "pending" });
      state.stage = "approve";
      state.status = "waiting-user";
      return "Approval requested: " + input.kind;
    }
    const proposal = state.proposals.find((item) => item.id === input.proposalId);
    if (!proposal) throw new Error("Proposal not found.");
    if (input.action === "receipt") {
      if (proposal.state !== "outcome-unknown") throw new Error("Start the approved action before recording its outcome.");
      proposal.state = input.succeeded ? "succeeded" : "failed";
      if (input.succeeded && proposal.kind === "draft-pr") state.stage = "draft-pr";
      if (input.succeeded && proposal.kind === "task-completion") state.status = "complete";
      else state.status = input.succeeded ? "waiting-user" : "blocked";
      return (input.succeeded ? "Completed: " : "Failed: ") + proposal.kind + " — " + input.detail;
    }
    if (input.action === "begin") {
      if (proposal.runId !== run.spec.id || contentHash(proposal.content) !== proposal.contentHash) throw new Error("The implementation or proposal changed. Request a fresh approval.");
      if (proposal.state !== "approved") throw new Error("This approval has already been used or is not approved.");
      if (!evidenceReady(state, fingerprint) || proposal.fingerprint !== fingerprint || Date.parse(proposal.expiresAt) <= Date.now()) throw new Error("Approval expired or code changed. Request a fresh approval.");
      proposal.state = "outcome-unknown";
      return "Action started: " + proposal.kind + ". Check its destination before retrying after a timeout.";
    }
    if (proposal.state !== "pending") throw new Error("This proposal is no longer pending.");
    if (!evidenceReady(state, fingerprint) || proposal.fingerprint !== fingerprint || Date.parse(proposal.expiresAt) <= Date.now()) throw new Error("The proposal expired or its evidence changed. Create a new proposal.");
    if (contentHash(proposal.content) !== proposal.contentHash) throw new Error("Proposal content changed.");
    proposal.state = input.approve ? "approved" : "rejected";
    state.status = input.approve ? "active" : "blocked";
    return (input.approve ? "Approved: " : "Rejected: ") + proposal.kind;
  });
  return { workflow, checkId };
}

export async function executeWorkflowCheck(taskId: string, checkId: string): Promise<void> {
  let claimed = false;
  const claimedState = await updateWorkflow(taskId, undefined, (state) => {
    const check = state.checks.find((item) => item.id === checkId && item.outcome === "running");
    if (!check || check.executionStarted) return;
    check.executionStarted = true;
    claimed = true;
    return "Verification command started";
  });
  const savedCheck = claimedState.checks.find((check) => check.id === checkId);
  if (!claimed || !savedCheck) return;
  let cwd: string | undefined;
  let exitCode: number | null = 0;
  let detail: string | undefined;
  try {
    const checkCwd = savedCheck.cwd ?? readAgentRun(savedCheck.runId)?.spec.cwd;
    if (!checkCwd) throw new Error("Implementation run disappeared before checks started.");
    cwd = validateAgentCwd(checkCwd);
    await execExternal("npm", ["run", "verify"], { cwd, timeoutMs: 600000, maxBuffer: 8 * 1024 * 1024, label: "workflow:verify" });
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    exitCode = typeof code === "number" ? code : null;
    // Build output may contain secrets. Keep it in the command's own logs.
    detail = exitCode === null ? "Verification was interrupted or could not start. Inspect the checkout and retry." : "Verification failed. Fix the failing checks in the checkout and retry.";
  }
  let fingerprint: string | undefined;
  let currentCwd: string | undefined;
  try {
    if (cwd) fingerprint = await worktreeFingerprint(cwd);
    currentCwd = implementationForTask(taskId).cwd;
  } catch { detail = "Could not inspect the worktree after verification."; }
  await updateWorkflow(taskId, undefined, (state) => {
    const check = state.checks.find((item) => item.id === checkId);
    if (!check || check.outcome !== "running") return;
    const unchanged = cwd !== undefined && cwd === currentCwd && check.fingerprint === fingerprint;
    check.finishedAt = new Date().toISOString();
    check.exitCode = exitCode;
    check.outcome = exitCode === 0 && unchanged ? "passed" : exitCode === null || !unchanged ? "interrupted" : "failed";
    check.detail = unchanged || fingerprint === undefined ? detail : "Code changed during verification. Run checks again.";
    if (!["paused", "abandoned", "complete"].includes(state.status)) {
      state.stage = check.outcome === "passed" ? "review" : "implement";
      state.status = check.outcome === "passed" ? "waiting-user" : "blocked";
    }
    return "Verification " + check.outcome;
  });
}
