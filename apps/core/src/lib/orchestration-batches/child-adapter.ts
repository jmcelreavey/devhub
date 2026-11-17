import path from "node:path";
import { taskWebpageOutputInstruction } from "../../../../../packages/shared/ui-lib/tasks/output-format";
import type { AutoDeps } from "../storyboard/auto-mode";
import type { OrchestrationRecord } from "../../../../../packages/shared/ui-lib/storyboard/types";
import type { Task } from "../../../../../packages/shared/tasks/types";
import type { BatchMember } from "../../../../../packages/shared/ui-lib/storyboard/batches";
import { batchConcurrency } from "../../../../../packages/shared/ui-lib/storyboard/batches";
import { dispatchAgentRun } from "../agent-runs/dispatch";
import { readAgentRun } from "../agent-runs/store";
import { ensureRunWorktree } from "../agent-runs/git";
import { mutateBatch, readBatch, readBatchLedger, batchClaim, batchOperation } from "./store";
import { activeTaskProfile } from "../../domains/tasks/profile-request";
import { readSourceContext, acknowledgeSourceContext, taskBriefIdentity } from "../../domains/tasks/source-context";
import { worktreeFingerprint, artifactContentFingerprint } from "../workflows/fingerprint";
import { runGitRepoAsync } from "../git/repo-local";
import { actOnWorkflow } from "../workflows/service";
import { mutateOrchestration } from "../storyboard/orchestration-store";
import { contentHash, readWorkflow, evidenceReady, invalidateEvidence, updateWorkflow } from "../workflows/store";
import { decisionReceiptSchema, reviewReceiptSchema, savedReceipt, requireHumanReview } from "./receipts";
import { buildImplementReviewPrompt } from "../../domains/tasks/implement-review-prompt";
import { TASK_FOCUSED_CHECK_INSTRUCTION, TASK_NATIVE_QA_INSTRUCTION, TASK_REVIEW_TEST_INSTRUCTION } from "../../../../../packages/shared/ui-lib/tasks/implement-prompt";
import { BatchVerificationFailure, ensureBatchChecks } from "./evidence";
import { preexistingCheckGap } from "./preexisting-check";
import { batchWorkSlots } from "./capacity";
import { expectedRoleRuntime, lightReviewRole, readReviewScope, routineDependencyReviewNote } from "./review-scope";
import { enterTaskBranch, taskBranchName } from "../agent-runs/task-branch";
import { collectOpenPrerequisiteBlockers, checkTaskImplementReady } from "../../domains/tasks/implement-ready-gather";
import { cancelManagedRun } from "../paseo/lifecycle";
import { getStorage } from "../storage-server";
import { splitTaskNote } from "../../../../../packages/shared/task-note/sections";
import { blocksToText } from "../../../../../packages/shared/markdown-convert";
import { openPathInCursor } from "../editor/cursor-open";
import { assertBatchGrant, commitReadyBatchMember, publishBatchMember, publishBatchDraft, pipelineFirstAllowed, transitionBatchJira, resolveBatchJiraTransition } from "./publication";
import { ensurePublishedChecks } from "./ci-evidence";
import { batchScopeDigest } from "./service";
import { requestBatchTerminal, recoverBatchCloseout } from "./closeout";
import { activeHeavyJobCount } from "../storyboard/heavy-jobs";
import { HEAVY_JOB_LIMIT, stepForPhase } from "../storyboard/auto-mode";
import { batchBriefDrift, BRIEF_DRIFT_BLOCKER } from "./brief-drift";

const live = (id: string) => { const state = readAgentRun(id)?.status.state; return state && ["queued", "starting", "running", "needs-attention"].includes(state); };
const PUBLICATION_COMMIT_INSTRUCTION = 'Use a conventional commit first line, for example "fix: upgrade the dependency", with at most 240 characters. An optional commit body must follow a blank line; keep the complete commit message within 10000 characters.';
function memberFor(record: OrchestrationRecord) {
  const batch = readBatch(record.batchId!);
  const member = batch.members.find((item) => item.taskId === record.taskId);
  if (!member || batch.profile !== activeTaskProfile() || batchClaim(batch.profile, record.taskId) !== batch.id) throw new Error("This child is outside the active batch claim.");
  return { batch, member };
}
/** True once the batch has closed this member out and released its claim: nothing here may run for it again. */
export function batchClosedOutChild(record: OrchestrationRecord): boolean {
  const batch = readBatchLedger().batches.find((item) => item.id === record.batchId);
  const member = batch?.members.find((item) => item.taskId === record.taskId);
  return !!batch && !!member?.terminal && !!member.closeout?.completedAt && batchClaim(batch.profile, record.taskId) !== batch.id;
}
/**
 * A child reopened after closeout (a QA or review re-run) has no claim, so every tick threw and the task sat on
 * "On auto" for ever. Its published result still stands: put the record back to ready instead.
 */
async function restoreClosedOutChild(record: OrchestrationRecord): Promise<boolean> {
  if (!batchClosedOutChild(record)) return false;
  await mutateOrchestration(record.taskId, null, (current) => {
    if (!current?.auto || current.batchId !== record.batchId || current.auto.phase === "ready") return null;
    current.auto.phase = "ready"; delete current.auto.waiting; current.executionStep = stepForPhase("ready");
    current.status = "ready-for-review"; delete current.lastError;
    return current;
  });
  return true;
}
function noteText(record: OrchestrationRecord, deps: AutoDeps) {
  return deps.findTask(record.taskId, record.taskDate).then((task) => task ? deps.noteView(task, record.taskDate).markdown ?? "" : "");
}
function receiptPath(batchId: string, taskId: string, kind: string) { return `orchestration/${batchId}/${taskId}-${kind}`; }
async function acknowledgeOwnedPlanningChanges(record: OrchestrationRecord): Promise<void> {
  const { batch, member } = memberFor(record);
  if (!member.sourceRevision) return;
  const source = readSourceContext(member.taskId);
  if (source.snapshot?.revision !== member.sourceRevision || source.snapshot.source.truncated) throw new Error("The acknowledged Jira source changed or is incomplete. Refresh and acknowledge this member’s source.");
  if (source.briefRevision === member.briefRevision) return;
  const identity = taskBriefIdentity(member.taskId, [member.repo!.name, member.repo!.destination, member.repo!.cwd]);
  const planner = record.auto!.runs.filter((run) => run.phase === "plan" || record.launchOptions?.skipPlan && run.phase === "implement").at(-1);
  const plannerRun = planner && readAgentRun(planner.runId);
  if (batchBriefDrift(member, source, identity, plannerRun?.spec.batchId === batch.id && plannerRun.spec.activity?.taskId === member.taskId && plannerRun.status.state === "completed") !== "plan-owned") throw new Error(BRIEF_DRIFT_BLOCKER);
  await acknowledgeSourceContext(member.taskId, source.snapshot.revision, identity.revision);
  await mutateBatch(batch.id, (current) => {
    const saved = current.members.find((item) => item.taskId === member.taskId)!;
    const latest = readSourceContext(member.taskId);
    if (saved.sourceRevision !== member.sourceRevision || saved.briefRevision !== member.briefRevision || latest.snapshot?.revision !== source.snapshot!.revision || latest.briefRevision !== identity.revision) throw new Error("Source or plan changed during acknowledgement.");
    saved.briefRevision = identity.revision;
    current.grant!.digest = batchScopeDigest(current);
    current.events.push({ at: new Date().toISOString(), text: `Acknowledged the saved plan for ${member.title}; Jira and the rest of the brief are unchanged.` });
  });
}
async function acknowledgeOwnedReviewLink(record: OrchestrationRecord, notePath: string): Promise<void> {
  const { batch, member } = memberFor(record);
  if (!member.sourceRevision) return;
  const source = readSourceContext(member.taskId);
  if (source.snapshot?.revision !== member.sourceRevision || source.snapshot.source.truncated) throw new Error("Jira changed before recording the independent review.");
  if (source.briefRevision === member.briefRevision) return;
  const identity = taskBriefIdentity(member.taskId, [], { kind: "note", id: notePath, href: "/notes/" + notePath, label: "Independent review" });
  const reviewedPlan = record.planOnly && member.planInput?.sourceRevision === member.sourceRevision && [identity.outsidePlan, ...identity.outsidePlanBeforeOwnedOutputLink].includes(member.planInput.outsidePlan);
  if (!reviewedPlan && !identity.beforeOwnedOutputLink.includes(member.briefRevision ?? "")) throw new Error(BRIEF_DRIFT_BLOCKER);
  await acknowledgeSourceContext(member.taskId, member.sourceRevision, identity.revision);
  await mutateBatch(batch.id, (current) => {
    const saved = current.members.find((item) => item.taskId === member.taskId)!;
    const latest = readSourceContext(member.taskId);
    if (saved.sourceRevision !== member.sourceRevision || saved.briefRevision !== member.briefRevision || latest.snapshot?.revision !== member.sourceRevision || latest.briefRevision !== identity.revision) throw new Error("The source or brief changed while recording the independent review.");
    saved.briefRevision = identity.revision;
    current.grant!.digest = batchScopeDigest(current);
  });
}
async function runtimeReceipt(record: OrchestrationRecord, role: "orchestrator" | "implementer" | "reviewer", runId: string) {
  const { batch } = memberFor(record);
  const run = readAgentRun(runId);
  const actual = run?.status.actualRuntime;
  const expected = expectedRoleRuntime(batch.settings.roles[role], role, run?.spec.reasoningEffort);
  if (!run?.status.conversationId || !actual || actual.provider !== expected.provider || actual.model !== expected.model || actual.effort !== expected.effort) throw new Error(`${role}: actual runtime model/effort was not verified. This step cannot advance.`);
  const previous = batch.members.find((item) => item.taskId === record.taskId)!.actualRoles?.[role];
  if (previous?.runId === runId && previous.conversationId === run.status.conversationId && previous.model === actual.model && previous.effort === actual.effort && previous.provider === actual.provider) return;
  await mutateBatch(batch.id, (current) => { current.members.find((item) => item.taskId === record.taskId)!.actualRoles = { ...current.members.find((item) => item.taskId === record.taskId)!.actualRoles, [role]: { ...expected, runId, conversationId: run.status.conversationId!, at: actual.verifiedAt } }; });
}
async function ownedReviewReceipt(record: OrchestrationRecord, runId: string, fingerprint: string | undefined) {
  const { batch, member } = memberFor(record);
  await runtimeReceipt(record, "reviewer", runId);
  const step = record.auto!.runs.find((run) => run.phase === "verify" && run.runId === runId);
  if (!step) throw new Error("The independent review is outside this child's recorded review attempts.");
  const notePath = receiptPath(batch.id, member.taskId, `review-r${step.round}-a${step.attempt}`);
  const reviewer = readAgentRun(runId)!;
  if (reviewer.status.state !== "completed" || reviewer.spec.batchId !== batch.id || reviewer.spec.activity?.taskId !== member.taskId || reviewer.spec.activity.action !== "review" || reviewer.spec.activity.notePath !== notePath) throw new Error("Review output does not belong to this batch, task and review path.");
  requireHumanReview(notePath, reviewer.spec.createdAt);
  const receipt = reviewReceiptSchema.parse(savedReceipt(notePath + "-receipt", reviewer.spec.createdAt));
  if (receipt.batchId !== batch.id || receipt.taskId !== member.taskId || receipt.fingerprint !== fingerprint) throw new Error("Review receipt does not cover the current artifact.");
  if (record.auto!.runs.some((run) => run.phase !== "verify" && (run.runId === runId || readAgentRun(run.runId)?.status.conversationId === reviewer.status.conversationId))) throw new Error("The reviewer must be independent of the implementer.");
  return { notePath, receipt };
}
/** A saved "wait" for a pre-existing check is dropped so a new decision can proceed with a publication draft. */
async function releasePreexistingWait(member: BatchMember, batchId: string, key: string, reason: string | undefined): Promise<boolean> {
  if (!member.artifact || !reason) return false;
  const gap = await preexistingCheckGap(member.artifact.cwd, member.artifact.base, reason);
  // Released once per gap: a worker that still waits with the gap on record needs the owner, not another paid re-ask.
  if (!gap || member.gaps.includes(gap)) return false;
  await mutateBatch(batchId, (current) => {
    const item = current.members.find((entry) => entry.taskId === member.taskId)!;
    item.decisions = (item.decisions ?? []).filter((entry) => entry.key !== key);
    item.decisionAttempt = (item.decisionAttempt ?? 0) + 1;
    if (!item.gaps.includes(gap)) item.gaps.push(gap);
  });
  return true;
}

/** The note sections people and planners write, not the status DevHub rewrites on every step. */
function authoredNoteText(notePath: string): string {
  const note = getStorage().read(notePath);
  if (!note || !Array.isArray(note.content)) return "";
  const split = splitTaskNote(note.content);
  return blocksToText([...split.freeform, ...(split.sections.decisions ?? []), ...(split.sections.questions ?? []), ...(split.sections.userNotes ?? [])]);
}

/** Waits that can clear without any input changing, so they are always asked again. */
const TRANSIENT_WAIT = /rate.?limit|time[sd]? ?out|ECONN|ETIMEDOUT|network|temporar|unavailable|\b5\d\d\b/i;

async function boundedDecision(record: OrchestrationRecord, key: string, context: string): Promise<boolean> {
  const { batch, member } = memberFor(record);
  const saved = member.decisions?.find((item) => item.key === key);
  let releasedPreexisting = false;
  if (saved?.verdict === "proceed") return true;
  // Everything the decision worker reads. If none of it changed since a "wait", asking again returns the same answer.
  const judged = contentHash(JSON.stringify([key, context, batch.settings.context ?? "", member.gaps, authoredNoteText(member.notePath)]));
  const last = member.lastWait;
  if (!saved && last?.key === key && last.context === judged && !TRANSIENT_WAIT.test(last.reason)) {
    if (!await releasePreexistingWait(member, batch.id, key, last.reason)) throw new Error(`${last.reason} (Unchanged since the last decision: change the code, task note or batch context to check again.)`);
    releasedPreexisting = true;
  }
  if (saved?.verdict === "wait") {
    if (!await releasePreexistingWait(member, batch.id, key, saved.reason)) throw new Error(saved.reason ?? "The orchestrator needs a decision.");
    releasedPreexisting = true;
  }
  if (saved && !releasedPreexisting) {
    const run = readAgentRun(saved.runId);
    if (!run) throw new Error("The bounded decision worker is missing. Inspect its Activity before retrying.");
    if (live(saved.runId)) {
      if (Date.now() - run.spec.createdAt > 300_000) { await cancelManagedRun(run); throw new Error("The bounded decision exceeded five minutes and was stopped. Inspect its Activity, then retry this step."); }
      return false;
    }
    if (run.status.state !== "completed") throw new Error("The bounded orchestrator worker did not finish. Inspect its run before retrying.");
    await runtimeReceipt(record, "orchestrator", saved.runId);
    const receipt = decisionReceiptSchema.parse(savedReceipt(saved.notePath, run.spec.createdAt));
    if (receipt.batchId !== batch.id || receipt.taskId !== member.taskId || receipt.key !== key) throw new Error("Orchestrator receipt does not match this decision.");
    if (key.startsWith("publish:") && receipt.verdict === "proceed" && !receipt.publicationDraft) throw new Error("Publication needs reviewed title, body and commit text following the repository conventions.");
    await mutateBatch(batch.id, (current) => { Object.assign(current.members.find((item) => item.taskId === member.taskId)!.decisions!.find((item) => item.key === key)!, { verdict: receipt.verdict, reason: receipt.reason }); });
    if (receipt.publicationDraft) await mutateBatch(batch.id, (current) => { current.members.find((item) => item.taskId === member.taskId)!.publicationDraft = { ...receipt.publicationDraft!, fingerprint: member.artifact!.fingerprint }; });
    if (receipt.verdict === "wait") {
      if (!await releasePreexistingWait(member, batch.id, key, receipt.reason)) {
        await mutateBatch(batch.id, (current) => { current.members.find((item) => item.taskId === member.taskId)!.lastWait = { key, context: judged, reason: receipt.reason }; });
        throw new Error(receipt.reason);
      }
    } else {
      return true;
    }
  }
  if (batchWorkSlots(batch) >= batchConcurrency(batch) || activeHeavyJobCount() >= HEAVY_JOB_LIMIT) return false;
  const attempt = memberFor(record).member.decisionAttempt ?? 0;
  const notePath = receiptPath(batch.id, member.taskId, "decision-" + contentHash(key).slice(0, 12) + "-" + attempt);
  const extraContext = batch.settings.context?.trim() ? `\n\nAdditional batch context from user:\n${batch.settings.context.trim()}` : "";
  const ownedWorktree = record.auto?.work?.worktree;
  const checkoutContext = `Approved repository base: ${member.repo!.branch}@${member.repo!.sha}. ${ownedWorktree ? "Assess the current owned worktree against that base." : `Work happens in the shared checkout at ${member.repo!.cwd}, on the host-managed branch ${taskBranchName({ id: member.taskId, jiraKey: member.jira?.key })} created from that base. You are read-only: never switch branches, stash, reset or edit. If the checkout is not on this task's branch, read the base with \`git show ${member.repo!.sha}:<path>\`.`} Branch names are host-managed and need not match the integration branch. Other paths' edits, other branches and untracked files in the shared checkout are outside this batch's scope and must not block readiness. Still report real missing scope or unresolved dependencies.${batch.settings.agentJudgement ? " The owner granted this launch scope up front. Do not wait for the host to provide device targets, a native-checks.json file, a device lease or a test environment. A missing .devhub/native-checks.json is not a gap. Device verification belongs to QA. Record a gap only when a concrete required check fails. Wait only for missing access or information that blocks the work itself, a failed required check, an artifact/review mismatch, or an action outside the approved scope." : " Do not ask the host for device targets, a native-checks.json file or a device lease. A missing native-checks file is not a gap. Device verification belongs to QA. Report only a concrete required-check failure."}`;
  const run = await dispatchAgentRun({
    batchId: batch.id, requestId: `batch-${batch.id}-${member.taskId}-decision-${contentHash(key).slice(0, 16)}-${attempt}`,
    ...batch.settings.roles.orchestrator, cwd: ownedWorktree?.path ?? member.repo!.cwd,
    worktree: false, depth: 0,
    inherit: { ...(ownedWorktree ? { worktree: ownedWorktree } : {}), baseSha: member.repo!.sha },
    activity: { source: "interactive", action: "discuss", taskId: member.taskId, taskDate: member.date, label: "Batch decision" },
    prompt: `You are a bounded decision/cross-check worker for batch ${batch.id}. The host owns scheduling, grants and all external writes. Do not start other agents, edit code, run checks, commit, push, open Cursor, write Jira/GitHub, merge, deploy or mark a task done. Read the saved task note ${member.notePath} through DevHub and assess this concrete decision. A routine scoped choice may proceed; missing scope or unsafe external actions must wait. Return promptly; do not poll or sleep.\n\n${checkoutContext}\n\n${context}${extraContext}\n\nSave exactly one JSON receipt in DevHub note ${notePath}: {"kind":"batch-decision","batchId":"${batch.id}","taskId":"${member.taskId}","key":${JSON.stringify(key)},"verdict":"proceed" or "wait","reason":"specific reasoning and concerns"}. The receipt cannot broaden the user's launch scope.\nPolicy: ${JSON.stringify(batch.settings)}`,
  }, { defer: false });
  await mutateBatch(batch.id, (current) => { const item = current.members.find((item) => item.taskId === member.taskId)!; item.decisions ??= []; item.decisions.push({ key, runId: run.spec.id, notePath }); });
  return false;
}
async function snapshotArtifact(record: OrchestrationRecord, _deps: AutoDeps): Promise<NonNullable<BatchMember["artifact"]>> {
  const { member } = memberFor(record);
  const cwd = record.auto?.work?.worktree?.path ?? record.auto?.work?.cwd;
  if (!cwd || !member.repo) throw new Error("The owned artifact checkout is missing.");
  const head = await runGitRepoAsync(cwd, ["rev-parse", "HEAD"]);
  if (head.status !== 0) throw new Error("Cannot inspect the artifact head.");
  if (record.planOnly) {
    const note = getStorage().read(member.notePath);
    if (!note || !Array.isArray(note.content)) throw new Error("The saved plan is missing.");
    // Review/status updates in the normal task-note pathway must not invalidate an unchanged plan.
    const fingerprint = contentHash(authoredNoteText(member.notePath));
    return { cwd, base: member.repo.sha, head: head.stdout.trim(), fingerprint, content: fingerprint };
  }
  return { cwd, base: member.repo.sha, head: head.stdout.trim(), fingerprint: await worktreeFingerprint(cwd), content: await artifactContentFingerprint(cwd, member.repo.sha) };
}
/**
 * A review that fixed its findings vouches for the post-fix artifact, which has no checks yet. Run the required checks
 * on it under the reviewer's run, then record the review against those bytes. A failing check needs the user: the
 * stronger model already had its turn, so nothing is handed back to the implementer. False while checks run.
 */
async function checkReviewerFixes(record: OrchestrationRecord, finalArtifact: NonNullable<BatchMember["artifact"]>): Promise<boolean> {
  const { batch, member } = memberFor(record);
  const review = member.review;
  if (!review?.fixedFrom || review.fingerprint !== finalArtifact.fingerprint || evidenceReady(readWorkflow(member.taskId), finalArtifact.fingerprint)) return true;
  try {
    if (!await ensureBatchChecks(batch.id, member, finalArtifact.cwd, review.runId)) return false;
  } catch (error) {
    if (!(error instanceof BatchVerificationFailure)) throw error;
    const auto = record.auto!;
    await mutateOrchestration(record.taskId, null, (current) => {
      if (current?.batchId !== batch.id || current.auto?.phase !== "verify" || current.auto.round !== auto.round || current.auto.attempt !== auto.attempt) return null;
      current.status = "needs-you";
      current.lastError = ("Required checks fail after the reviewer's fixes. " + error.findings.join("\n")).slice(0, 1000);
      current.auto.findings = error.findings;
      current.auto.waiting = { kind: "failure", reason: current.lastError, at: new Date().toISOString() };
      return current;
    });
    return false;
  }
  await updateWorkflow(member.taskId, undefined, (state) => {
    invalidateEvidence(state, finalArtifact.fingerprint);
    const check = state.checks.at(-1);
    if (check?.outcome !== "passed" || check.stale || check.fingerprint !== finalArtifact.fingerprint) throw new Error("Verify the reviewer's fixes before recording its review.");
    state.reviews.push({ runId: review.runId, fingerprint: finalArtifact.fingerprint, verdict: review.verdict, findings: [review.fixed && `Fixed by the reviewer:\n${review.fixed}`, review.findings].filter(Boolean).join("\n") || "No unresolved findings.", recordedAt: new Date().toISOString() });
    state.stage = review.verdict === "pass" ? "approve" : "implement";
    state.status = review.verdict === "pass" ? "waiting-user" : "blocked";
    return review.verdict === "pass" ? "Review accepted after the reviewer's fixes" : "Review requires changes";
  });
  return true;
}
/**
 * Uncommitted work keeps the shared checkout on the task branch, and every later member then waits behind it.
 * Commit it there first. A commit that can't be made (a hook, a moved branch) is a recorded gap, not a failed task:
 * the work is still ready, the checkout just stays put as it did before.
 */
async function commitReadyWork(record: OrchestrationRecord): Promise<void> {
  const { batch, member } = memberFor(record);
  if (record.auto?.work?.worktree || !member.artifact) return;
  const branch = await runGitRepoAsync(member.artifact.cwd, ["branch", "--show-current"]);
  if (branch.stdout.trim() !== taskBranchName({ id: member.taskId, jiraKey: member.jira?.key })) return;
  try { await commitReadyBatchMember(batch.id, member); }
  catch (error) {
    const gap = `Left uncommitted on ${branch.stdout.trim()}: ${error instanceof Error ? error.message : String(error)}`.slice(0, 500);
    await mutateBatch(batch.id, (current) => { const saved = current.members.find((item) => item.taskId === member.taskId)!; if (!saved.gaps.includes(gap)) saved.gaps.push(gap); });
  }
}
async function repairFailedChecks(record: OrchestrationRecord, error: BatchVerificationFailure): Promise<false> {
  const { batch, member } = memberFor(record);
  if (!batch.settings.agentJudgement) throw error;
  assertBatchGrant(batch.id);
  const auto = record.auto!;
  const capped = auto.round >= auto.maxRounds;
  let changed = false;
  await mutateOrchestration(record.taskId, null, (current) => {
    if (current?.batchId !== batch.id || !current.auto || !["verify", "draft-pr"].includes(current.auto.phase) || current.auto.round !== auto.round || current.auto.attempt !== auto.attempt) return null;
    current.auto.findings = [...error.findings, "Inspect the failing jobs, fix problems within the approved scope, and keep the existing checks. The host will push the repair and verify its exact CI head and independent review."];
    if (capped) {
      current.status = "needs-you";
      current.lastError = ("Required checks still fail after the automatic fix limit. " + error.findings.join("\n")).slice(0, 1000);
      current.auto.waiting = { kind: "cap", reason: current.lastError, at: new Date().toISOString() };
    } else {
      current.auto.phase = "fix"; current.auto.round++; current.auto.attempt = 0;
      delete current.auto.tierAttempt; delete current.auto.verify; delete current.auto.waiting;
      current.executionStep = "implement"; current.status = "starting"; delete current.lastError;
    }
    changed = true;
    return current;
  });
  if (changed && !capped) await mutateBatch(batch.id, (current) => {
    const saved = current.members.find((item) => item.taskId === member.taskId)!;
    delete saved.artifact; delete saved.review;
    current.events.push({ at: new Date().toISOString(), text: `Repairing required checks for ${member.title} (round ${auto.round + 1}/${auto.maxRounds}).` });
  });
  return false;
}

async function resetStaleVerification(record: OrchestrationRecord, artifact: NonNullable<BatchMember["artifact"]>): Promise<void> {
  const { batch, member } = memberFor(record);
  if (!record.planOnly) await updateWorkflow(member.taskId, undefined, (state) => { invalidateEvidence(state, artifact.fingerprint); return "Final artifact changed or required evidence is no longer current"; });
  await mutateBatch(batch.id, (current) => { const saved = current.members.find((item) => item.taskId === member.taskId)!; delete saved.artifact; delete saved.review; });
  await mutateOrchestration(record.taskId, null, (current) => {
    if (!current?.auto || current.batchId !== batch.id) return null;
    current.auto.verify = {}; current.auto.attempt++; current.status = "starting"; return current;
  });
}
/** Recover checkout ownership without accepting an older worker's runtime or implementation evidence. */
async function restoreOwnedRunCheckout(record: OrchestrationRecord): Promise<boolean> {
  const { batch, member } = memberFor(record);
  const auto = record.auto!;
  const previous = [...auto.runs].reverse().filter((entry) => ["implement", "fix"].includes(entry.phase))
    .map((entry) => readAgentRun(entry.runId)).find((run) => run?.spec.worktree && run.spec.batchId === batch.id && run.spec.activity?.taskId === member.taskId && run.spec.activity.action === "implement");
  if (!previous) return false;
  if (previous.spec.baseSha !== member.repo!.sha || path.resolve(previous.spec.worktree!.repoRoot) !== path.resolve(member.repo!.cwd)) throw new Error("The recorded task worktree does not match the approved repository and base.");
  const work = await ensureRunWorktree(previous.spec);
  const ancestry = await runGitRepoAsync(work.cwd, ["merge-base", "--is-ancestor", member.repo!.sha, "HEAD"]);
  if (ancestry.status !== 0) throw new Error("The recorded task worktree no longer descends from its approved base.");
  let restored = false;
  await mutateOrchestration(record.taskId, null, (current) => {
    if (!current?.auto || current.batchId !== batch.id || current.auto.work || current.auto.phase !== auto.phase || current.auto.round !== auto.round || current.auto.attempt !== auto.attempt) return null;
    current.auto.work = { ...work, baseSha: member.repo!.sha };
    // A stopped retry in another checkout must not override this recovered checkout when resuming its conversation.
    delete current.auto.resumeRunId;
    restored = true;
    return current;
  });
  return restored;
}
export function batchChildDeps(initial: OrchestrationRecord, base: AutoDeps, _notesDir: string): AutoDeps {
  /** Published or settled: give the shared checkout back on main so the next member can start. Never forces. */
  const handBack = async (record: OrchestrationRecord) => {
    const { batch, member } = memberFor(record);
    if (record.auto?.work?.worktree || record.checkout?.mode === "worktree" || !base.leaveBranch || base.checkoutWriters?.(member.repo!.cwd, [])) return;
    const task = await base.findTask(member.taskId, member.date);
    const problem = task ? await base.leaveBranch(record, task) : null;
    if (problem) await mutateBatch(batch.id, (current) => { const saved = current.members.find((item) => item.taskId === member.taskId)!; if (!saved.gaps.includes(problem)) saved.gaps.push(problem); });
  };
  const wrapped: AutoDeps = {
    ...base,
    taskRuns: () => [],
    chooseCheckout: async () => ({ mode: "checkout", reason: "Batch member in the shared checkout on its own branch from the approved base; one member at a time.", decidedAt: new Date().toISOString() }),
    // Branch from the approved base, not newer main: the grant, artifact and checks are bound to that commit.
    ...(base.enterBranch ? { enterBranch: async (record: OrchestrationRecord, task: Task) => enterTaskBranch(memberFor(record).member.repo!.cwd, taskBranchName(task), memberFor(record).member.repo!.sha) } : {}),
    pickTier: async () => ({}),
    prepareTaskQa: async (input, notesDir) => {
      const batch = assertBatchGrant(initial.batchId!);
      if (batchWorkSlots(batch) >= batchConcurrency(batch) || activeHeavyJobCount() >= HEAVY_JOB_LIMIT) throw new Error("A batch worker is already active at the configured capacity or shared heavy-job limit. Wait for it to finish.");
      return base.prepareTaskQa(input, notesDir);
    },
    resolvePreview: async (input) => input.record.auto?.work?.worktree
      ? base.resolvePreview(input)
      : { url: null, state: "none", reason: "No owned isolated checkout is attached yet. The batch cannot start a preview in the shared repository." },
    cleanupWork: async () => {
      await mutateBatch(initial.batchId!, (batch) => { batch.members.find((item) => item.taskId === initial.taskId)!.cleanup = "Kept owned worktree and branch for review. No shared resources were removed."; });
    },
    beforeStep: async (record) => {
      if (await restoreClosedOutChild(record)) return false;
      const { batch, member } = memberFor(record);
      if (member.terminal) { await recoverBatchCloseout(batch.id, member.taskId); await handBack(record); return false; }
      if (batch.state !== "running" || member.blocker) return false;
      assertBatchGrant(batch.id);
      const auto = record.auto!;
      // A retry replaces that phase's older attempt; its unverified result must neither advance nor prevent a fresh worker.
      const completed = auto.runs.filter((entry) => !live(entry.runId) && readAgentRun(entry.runId)?.status.state === "completed" && !(entry.phase === auto.phase && entry.round === auto.round && entry.attempt < auto.attempt));
      const latestByRole = new Map(completed.filter((entry) => readAgentRun(entry.runId)?.spec.activity?.action !== "qa").map((entry) => [entry.phase === "verify" ? "reviewer" as const : "implementer" as const, entry.runId]));
      for (const [role, runId] of latestByRole) await runtimeReceipt(record, role, runId);
      if (record.launchOptions?.skipPlan && !auto.verify?.reviewRunId && completed.some((entry) => entry.phase === "implement")) await acknowledgeOwnedPlanningChanges(record);
      if (member.mode === "implement" && member.jira && auto.runs.some((entry) => ["implement", "fix"].includes(entry.phase) && ["running", "completed"].includes(readAgentRun(entry.runId)?.status.state ?? ""))) await transitionBatchJira(batch.id, member, "kickoff");
      if (auto.phase === "draft-pr") {
        if (member.pr?.pipelineFirst) {
          const workRun = auto.runs.filter((run) => run.phase !== "verify").at(-1);
          if (!workRun) throw new Error("Implementation run evidence is missing.");
          try { if (!await ensurePublishedChecks(batch.id, member, workRun.runId)) return false; }
          catch (error) { if (!(error instanceof BatchVerificationFailure)) throw error; return repairFailedChecks(record, error); }
        }
        await publishBatchMember(batch.id, member);
        await recoverBatchCloseout(batch.id, member.taskId);
        await handBack(record);
        return false;
      }
      const current = auto.runs.find((run) => run.phase === auto.phase && run.round === auto.round && run.attempt === auto.attempt);
      if (auto.phase === "implement" && !current) {
        if ((batch.settings.pauseAfterPlan || !batch.settings.agentJudgement) && (!member.planApproved || member.planApprovalRevision !== taskBriefIdentity(member.taskId).revision)) return false;
        if (member.jira) await resolveBatchJiraTransition(member, "kickoff");
        const task = await base.findTask(member.taskId, member.date);
        const prerequisites = collectOpenPrerequisiteBlockers(member.taskId, task?.links);
        const unresolved = prerequisites.filter((dependency) => !batch.members.some((candidate) => candidate.taskId === dependency.id && ["ready-for-pr", "published"].includes(candidate.terminal ?? "")));
        if (unresolved.some((dependency) => !batch.members.some((candidate) => candidate.taskId === dependency.id))) throw new Error(`Open prerequisites outside this batch need resolution: ${unresolved.map((item) => item.text).join("; ")}`);
        if (unresolved.length) return false;
        await acknowledgeOwnedPlanningChanges(record);
        if (!task) throw new Error("Canonical task is missing.");
        const readiness = await checkTaskImplementReady(task, member.date, { selectedRepoId: member.repo!.name, hubRepoId: member.repo!.name, hardBlock: true, requirePlanSection: !record.launchOptions?.skipPlan, resolvedPrerequisiteIds: batch.members.filter((candidate) => ["ready-for-pr", "published"].includes(candidate.terminal ?? "")).map((candidate) => candidate.taskId) });
        if (!readiness.ok) throw new Error(readiness.items.filter((item) => !item.ok).map((item) => `${item.label}: ${item.detail}`).join("; "));
        // Auto delegates implementation decisions to the worker that can act on them.
        // A read-only second approval gate cannot resolve the problems it discovers.
        if (!batch.settings.agentJudgement && !await boundedDecision(record, "implement:" + contentHash(await noteText(record, base)), `Check implementation readiness, dependencies and the approved scope. Repo ${JSON.stringify(member.repo)}. Jira context revision ${member.sourceRevision ?? "none"}. Dependencies ${JSON.stringify(member.dependencies)}.`)) return false;
      }
      const newDispatch = ["plan", "implement", "fix"].includes(auto.phase) && !current;
      // Reload before Auto borrows a shared branch; dispatch-time overrides are too late to protect it.
      if (newDispatch && !auto.work && ["implement", "fix"].includes(auto.phase) && await restoreOwnedRunCheckout(record)) return false;
      // A saved transient failure must be allowed to become queued even while capacity is full.
      if (newDispatch && record.status !== "needs-you" && batchWorkSlots(batch) >= batchConcurrency(batch)) return false;
      return true;
    },
    dispatch: async (input) => {
      const record = (await import("../storyboard/orchestration-store")).readOrchestration(initial.taskId)!;
      const { batch, member } = memberFor(record);
      assertBatchGrant(batch.id);
      const review = input.activity?.action === "review";
      const qa = input.activity?.action === "qa";
      if (batchWorkSlots(batch) >= batchConcurrency(batch)) throw new Error("Batch worker capacity is full. Waiting for the next slot.");
      const role = review || qa ? batch.settings.roles.reviewer : batch.settings.roles.implementer;
      const artifact = review ? member.artifact : undefined;
      // A small change, lockfiles excluded, gets one review at the lighter effort instead of the role's heaviest.
      const scope = artifact && !record.planOnly ? await readReviewScope(artifact.cwd, artifact.base) : null;
      const runRole = scope?.routine ? await lightReviewRole(role) ?? role : role;
      const routineNote = scope?.routine && scope.dependency ? routineDependencyReviewNote(scope) : "";
      const notePath = receiptPath(batch.id, member.taskId, `review-r${record.auto!.round}-a${record.auto!.attempt}`);
      const humanPrompt = buildImplementReviewPrompt({ origin: batch.origin, taskId: member.taskId, date: member.date, taskText: member.title, cwd: artifact?.cwd ?? member.repo!.cwd, notePath, repoName: member.repo!.name, jiraKey: member.jira?.key, base: member.repo!.branch, fix: "uncommitted" });
      const extraContext = batch.settings.context?.trim() ? `\n\nAdditional batch context from user:\n${batch.settings.context.trim()}` : "";
      const policy = `\n\nBatch execution scope: Cursor ${batch.settings.openCursor ? "allowed only for this task" : "OFF"}. Agent judgement ${batch.settings.agentJudgement ? "ON. Own implementation decisions within the approved scope. Investigate and resolve recoverable problems, choose a reasonable approach from the brief and repository evidence, record assumptions and continue. Do not defer technical choices or ask for permission already granted by this batch. Escalate only when essential information or access cannot be obtained, or an action would exceed the approved scope" : "OFF; ask for decisions"}. Do not start any other agent or reviewer. The host owns all scheduling, commit/push, PR/Jira writes, merge/deployment and task completion. Do not perform those writes. Keep the feature work in this checkout on the branch the host checked out for this task (base ${member.repo!.sha}). Never switch branches, stash, reset, rebase or clean; edits on paths outside this task are not yours. ${qa ? TASK_NATIVE_QA_INSTRUCTION : review ? TASK_REVIEW_TEST_INSTRUCTION : TASK_FOCUSED_CHECK_INSTRUCTION} Do not start other terminal proposals, shared preview servers or shared build jobs.${qa ? "" : " Do not boot simulators or emulators; device verification belongs to QA."} If .devhub/native-checks.json is already present, the host may also run those declared checks under its device/build lease; if it is missing, do not ask the host to create it and do not record that absence as a verification gap. Never claim an unrun check passed. Local builds ${batch.settings.localBuilds ? "allowed" : "disabled; record the gap"}. ${record.planOnly ? "PLAN ONLY: investigate and save a complete plan/acceptance in the canonical task note; never implement code or open a PR." : "Read the task brief, any saved plan, source context and repo instructions. Save findings and evidence in the canonical task note."}${extraContext}`;
      const reviewPrompt = artifact ? `Independently review ${record.planOnly ? "the saved implementation plan" : "the complete tracked and untracked artifact"} for task ${member.taskId}. Read canonical note ${member.notePath} and repo instructions. Cwd ${artifact.cwd}; base ${artifact.base}; head ${artifact.head}; exact fingerprint ${artifact.fingerprint}. Check completeness against acceptance, unsafe changes, data loss and errors. A verification gap is a finding only for a concrete defect, or a missing check for a risk the implementer did not cover; a missing device run or a missing .devhub/native-checks.json on its own is never a finding. Record unrun device checks under Manual checks in the review note for the PR body. Fix what you find yourself in this checkout${record.planOnly ? " (the saved plan in the canonical note)" : ""} and leave the fixes uncommitted; nothing goes back to the implementer. Do not start agents, commit or publish. The host reruns the required checks on your fixed artifact. Save a separate JSON receipt in DevHub note ${notePath}-receipt (keep the human-readable review in ${notePath}): {"kind":"batch-review","batchId":"${batch.id}","taskId":"${member.taskId}","fingerprint":"${artifact.fingerprint}","verdict":"pass" or "changes-requested","findings":["findings you could not fix: they need the user or fall outside the approved scope"],"fixed":["each fix you made, with file:line"]}. Keep the fingerprint you were given. Pass requires no unresolved findings; list every change in fixed, or the host rejects the changed artifact. This review must cover this exact artifact; do not substitute another run.\n` : input.prompt;
      const planningHandoff = record.auto?.phase === "plan" ? "\n\nAfter saving Plan, Acceptance and Verification, finish this planning worker. The host checks Jira and the rest of the brief, then acknowledges owned plan changes before implementation. A stale source/brief receipt caused only by those saved sections is a handoff to the host: do not wait for acknowledgement, ask the user about it, or record it as a blocker. Do not acknowledge the source yourself." : "";
      const reviewLinkHandoff = review ? "\n\nBatch review output: save the review and receipt at the exact paths above. The host already links this review in batch evidence and owns all task links; do not call tasks_context_sync or add review/PR/repo links to the task metadata. This overrides the review skill's task-sync step. If saving the review makes source context stale, finish the receipt: the host validates its owned output before acknowledging it. Do not acknowledge source context yourself." : "";
      const deliveryHandoff = review && member.pr?.pipelineFirst ? `\n\nThe implementation PR is already up at ${member.pr.url}; its existing pipeline runs while you review. Focus on breaking dependency/API changes, compatibility at actual call sites, and meaningful uncovered regressions. Do not wait for CI or duplicate the full pipeline locally. Fix in-scope findings in this checkout; CI failures and your fixes remain owned by the host's bounded repair flow. Add new tests only for changed behaviour or a concrete uncovered risk; a version-only assertion is not useful. Read my-voice/full-voice, create-pr, the repository PR template and scoped instructions. In your existing review receipt, also include publicationDraft: {title, body, commitMessage} for the final PR. ${PUBLICATION_COMMIT_INSTRUCTION} Describe actual checks accurately, leave running CI pending, and include material compatibility findings and fixes. This replaces a separate publication-preparation worker.` : "";
      const priorWork = record.auto?.work;
      if (!review && (record.auto?.phase === "plan" || record.launchOptions?.skipPlan && record.auto?.phase === "implement" && !member.planInput) && member.sourceRevision) {
        const identity = taskBriefIdentity(member.taskId);
        if (identity.revision !== member.briefRevision) throw new Error("The approved brief changed before planning. Refresh and acknowledge it first.");
        await mutateBatch(batch.id, (current) => { current.members.find((item) => item.taskId === member.taskId)!.planInput = { sourceRevision: member.sourceRevision!, briefRevision: identity.revision, outsidePlan: identity.outsidePlan }; });
      }
      const run = await base.dispatch({
        ...input, ...runRole, depth: review ? 1 : 0, reviewRun: review, tier: undefined, tierReason: undefined, batchId: batch.id, baseRef: member.repo!.sha,
        ...(priorWork && !review ? { cwd: priorWork.worktree?.path ?? priorWork.cwd, worktree: false, inherit: { ...(priorWork.worktree ? { worktree: priorWork.worktree } : {}), baseSha: member.repo!.sha } } : {}),
        activity: { ...input.activity!, ...(review ? { notePath } : {}) },
        prompt: (review ? humanPrompt + "\n\n" : "") + reviewPrompt + routineNote + policy + planningHandoff + reviewLinkHandoff + deliveryHandoff + (record.auto?.findings?.length ? "\nResolve these findings: " + JSON.stringify(record.auto.findings) : "") + (!review && !qa && batch.settings.outputFormat === "webpage" ? "\n\n" + taskWebpageOutputInstruction({ origin: record.auto!.origin, taskId: member.taskId, date: record.taskDate, profile: batch.profile }) : ""),
      }, { defer: false });
      if (!review && !qa && batch.settings.openCursor && run.spec.worktree) {
        try {
          await batchOperation(batch.id, member.taskId, "open-cursor:" + run.spec.cwd, async () => null, async () => {
            assertBatchGrant(batch.id);
            const error = await openPathInCursor(run.spec.cwd);
            if (error) throw new Error(error);
            return run.spec.cwd;
          });
        } catch (error) {
          const gap = `Cursor open could not be confirmed: ${error instanceof Error ? error.message : String(error)}. Open the owned checkout manually if needed.`;
          await mutateBatch(batch.id, (current) => { const saved = current.members.find((item) => item.taskId === member.taskId)!; if (!saved.gaps.includes(gap)) saved.gaps.push(gap); });
        }
      }
      return run;
    },
    beforeReview: async (record) => {
      if (record.planOnly) await acknowledgeOwnedPlanningChanges(record);
      const { batch, member } = memberFor(record);
      const artifact = await snapshotArtifact(record, base);
      const workRun = record.auto!.runs.filter((run) => run.phase !== "verify").at(-1);
      if (!workRun) throw new Error("Implementation/plan run evidence is missing.");
      if (!record.planOnly && pipelineFirstAllowed(batch, member)) {
        await mutateBatch(batch.id, (current) => { current.members.find((item) => item.taskId === member.taskId)!.artifact = artifact; });
        await publishBatchDraft(batch.id, readBatch(batch.id).members.find((item) => item.taskId === member.taskId)!);
        return batchWorkSlots(readBatch(batch.id)) < batchConcurrency(batch);
      }
      try {
        if (!record.planOnly && !await ensureBatchChecks(batch.id, member, artifact.cwd, workRun.runId)) return false;
        // Same bytes and a passing review on record: reuse it rather than dispatching another reviewer.
        const prior = member.review;
        if (!record.planOnly && prior?.verdict === "pass" && prior.fingerprint === artifact.fingerprint && member.artifact?.fingerprint === artifact.fingerprint && evidenceReady(readWorkflow(member.taskId), artifact.fingerprint)) {
          await mutateOrchestration(record.taskId, null, (current) => {
            if (current?.batchId !== batch.id || current.auto?.phase !== "verify" || current.auto.verify?.reviewRunId) return null;
            current.auto.verify = { ...current.auto.verify, reviewRunId: prior.runId, reviewDone: true };
            return current;
          });
          return false;
        }
      } catch (error) {
        if (!(error instanceof BatchVerificationFailure)) throw error;
        return repairFailedChecks(record, error);
      }
      await mutateBatch(batch.id, (current) => { current.members.find((item) => item.taskId === member.taskId)!.artifact = artifact; });
      return true;
    },
    reviewResult: async (record, runId) => {
      const { batch, member } = memberFor(record);
      const artifact = await snapshotArtifact(record, base);
      const { notePath, receipt } = await ownedReviewReceipt(record, runId, member.artifact?.fingerprint);
      // The reviewer fixes in place: a changed artifact is accepted only with its fixes listed, and the review then vouches for the post-fix bytes.
      const fixedByReviewer = artifact.fingerprint !== member.artifact?.fingerprint;
      if (fixedByReviewer && !receipt.fixed.length) throw new Error("Review receipt does not cover the current artifact.");
      await mutateBatch(batch.id, (current) => {
        const saved = current.members.find((item) => item.taskId === member.taskId)!;
        saved.review = { runId, fingerprint: artifact.fingerprint, verdict: receipt.verdict, findings: receipt.findings.join("\n"), notePath, ...(receipt.fixed.length ? { fixed: receipt.fixed.join("\n") } : {}), ...(fixedByReviewer ? { fixedFrom: receipt.fingerprint } : {}) };
        if (receipt.publicationDraft) saved.publicationDraft = { ...receipt.publicationDraft, fingerprint: artifact.fingerprint };
        if (fixedByReviewer) { saved.artifact = artifact; current.events.push({ at: new Date().toISOString(), text: `Reviewer fixed ${receipt.fixed.length} finding${receipt.fixed.length === 1 ? "" : "s"} for ${member.title}; rerunning checks on the fixed artifact.` }); }
      });
      await acknowledgeOwnedReviewLink(record, notePath);
      // Checks for the fixed bytes don't exist yet; finishVerification runs them and records this review against them.
      if (!record.planOnly && !fixedByReviewer && !member.pr?.pipelineFirst) await actOnWorkflow({ taskId: member.taskId, revision: readWorkflow(member.taskId).revision, action: "review", runId, verdict: receipt.verdict, findings: receipt.findings.join("\n") || "No unresolved findings." });
      return receipt.findings.length ? receipt.findings : receipt.verdict === "changes-requested" ? ["Reviewer requested changes without an actionable finding. Resolve the receipt."] : [];
    },
    finishVerification: async (record) => {
      let finalArtifact = await snapshotArtifact(record, base);
      const recovery = memberFor(record);
      let initialMember = recovery.member;
      // A resumed child can already have its review, so it never passes through the new beforeReview hook.
      if (!record.planOnly && !initialMember.pr?.pipelineFirst && pipelineFirstAllowed(recovery.batch, initialMember)) {
        if (initialMember.artifact?.fingerprint !== finalArtifact.fingerprint || initialMember.review?.verdict !== "pass" || initialMember.review.fingerprint !== finalArtifact.fingerprint) {
          await resetStaleVerification(record, finalArtifact);
          return "wait";
        }
        const { notePath, receipt } = await ownedReviewReceipt(record, initialMember.review.runId, initialMember.review.fixedFrom ?? initialMember.review.fingerprint);
        if (receipt.verdict !== "pass" || initialMember.review.notePath !== notePath) throw new Error("The saved independent review no longer covers this artifact.");
        await acknowledgeOwnedReviewLink(record, notePath);
        initialMember = memberFor(record).member;
        await publishBatchDraft(recovery.batch.id, initialMember);
        finalArtifact = await snapshotArtifact(record, base);
        initialMember = memberFor(record).member;
      }
      if (initialMember.pr?.pipelineFirst) {
        if (initialMember.artifact?.fingerprint !== finalArtifact.fingerprint) {
          await resetStaleVerification(record, finalArtifact);
          return "wait";
        }
        const dirty = await runGitRepoAsync(finalArtifact.cwd, ["status", "--porcelain", "--untracked-files=all"]);
        if (dirty.status !== 0) throw new Error("Cannot inspect the reviewed artifact.");
        if (dirty.stdout.trim() || initialMember.pr.head !== finalArtifact.head) {
          await publishBatchDraft(record.batchId!, initialMember);
          finalArtifact = await snapshotArtifact(record, base);
        }
        const { batch, member } = memberFor(record);
        const workRun = record.auto!.runs.filter((run) => run.phase !== "verify").at(-1);
        if (!workRun) throw new Error("Implementation run evidence is missing.");
        try { if (!await ensurePublishedChecks(batch.id, member, workRun.runId)) return "wait"; }
        catch (error) { if (!(error instanceof BatchVerificationFailure)) throw error; await repairFailedChecks(record, error); return "wait"; }
        await updateWorkflow(member.taskId, undefined, (workflow) => {
          invalidateEvidence(workflow, finalArtifact.fingerprint);
          const check = workflow.checks.at(-1);
          if (!member.review || member.review.fingerprint !== finalArtifact.fingerprint || check?.outcome !== "passed" || check.stale || check.fingerprint !== finalArtifact.fingerprint) throw new Error("Current-head CI and independent review must both finish before readiness.");
          if (!workflow.reviews.some((review) => review.runId === member.review!.runId && review.fingerprint === finalArtifact.fingerprint && !review.stale)) workflow.reviews.push({ runId: member.review.runId, fingerprint: finalArtifact.fingerprint, verdict: member.review.verdict, findings: [member.review.fixed, member.review.findings].filter(Boolean).join("\n") || "No unresolved findings.", recordedAt: new Date().toISOString() });
          workflow.stage = "approve"; workflow.status = "active";
          return "The PR pipeline and independent review cover the same artifact";
        });
      } else if (!record.planOnly && !await checkReviewerFixes(record, finalArtifact)) return "wait";
      const { batch, member } = memberFor(record);
      const workflow = readWorkflow(member.taskId);
      const checks = workflow.checks.filter((check) => member.verification?.checkIds.includes(check.id));
      if (member.artifact?.fingerprint !== finalArtifact.fingerprint || member.review?.fingerprint !== finalArtifact.fingerprint || member.review.verdict !== "pass" || !record.planOnly && (!evidenceReady(workflow, finalArtifact.fingerprint) || !checks.length || checks.length !== member.verification?.checkIds.length || checks.some((check) => check.fingerprint !== finalArtifact.fingerprint || check.stale || check.outcome !== "passed"))) {
        await resetStaleVerification(record, finalArtifact);
        return "wait";
      }
      const gaps = [record.auto?.verify?.qaSkipped, record.auto?.baselineIssue].filter((value): value is string => !!value);
      if (gaps.some((gap) => !member.gaps.includes(gap))) await mutateBatch(batch.id, (current) => { const item = current.members.find((item) => item.taskId === member.taskId)!; item.gaps = [...new Set([...item.gaps, ...gaps])]; });
      if (record.planOnly) {
        await requestBatchTerminal(batch.id, member.taskId, "plan-ready");
        return "ready";
      }
      if (batch.settings.endpoint === "ready-for-pr") {
        await commitReadyWork(record);
        await requestBatchTerminal(batch.id, member.taskId, "ready-for-pr");
        return "ready";
      }
      if ((batch.settings.pauseBeforePublication || !batch.settings.agentJudgement) && member.publicationApproved !== member.artifact?.content) return "wait";
      if (member.pr?.pipelineFirst) {
        await mutateBatch(batch.id, (current) => {
          const saved = current.members.find((item) => item.taskId === member.taskId)!;
          const pending = "CI and the independent compatibility review are pending. DevHub will check this exact PR head before marking the work ready.";
          const evidence = `Verification: ${saved.pr!.checks === "passing" ? "existing PR pipeline passed" : "existing repository checks passed; no PR pipeline was reported"} for ${saved.pr!.head}. Independent compatibility review passed with no unresolved findings.`;
          saved.publicationDraft!.body = saved.publicationDraft!.body.includes(pending) ? saved.publicationDraft!.body.replace(pending, evidence) : saved.publicationDraft!.body + "\n\n" + evidence;
        });
        return "publication";
      }
      if (!await boundedDecision(record, "publish:" + member.artifact!.fingerprint, `Cross-check publication readiness. Artifact ${JSON.stringify(member.artifact)}. Independent review ${JSON.stringify(member.review)}. Endpoint ready PR in ${member.repo!.destination}, base ${member.repo!.branch}. No merge, deployment or Done transition. Gaps: ${JSON.stringify(member.gaps)}.${batch.settings.agentJudgement ? " The launch already authorises a ready PR. Do not list a missing .devhub/native-checks.json, device lease or host-prepared target as a verification gap. Record only a concrete test failure the worker could not fix, then proceed. If a required check fails only on files unchanged from the approved base (same diagnostic at that base), record it as a verification gap and proceed with publicationDraft; do not wait for the host or a waiver." : ""} Read my-voice/full-voice, create-pr, repo AGENTS/scoped instructions, the PR template and review/testing conventions. ${PUBLICATION_COMMIT_INSTRUCTION} Prepare the exact conventional commit message, PR title and complete body (what changed, actual check evidence, Jira ${member.jira?.key ?? "none"}, independent review, real verification gaps, and a Manual checks list for device checks remaining after QA). Add publicationDraft: {title,body,commitMessage} to the JSON receipt. Do not publish or run another review. The host binds this draft to the current artifact and performs the authorised writes.`)) return "wait";
      return "publication";
    },
  };
  return wrapped;
}
