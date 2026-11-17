import { randomUUID } from "node:crypto";
import type { BatchMember } from "../../../../../packages/shared/ui-lib/storyboard/batches";
import { readCommitChecks } from "../github/commit-ci";
import { artifactContentFingerprint, worktreeFingerprint } from "../workflows/fingerprint";
import { invalidateEvidence, readWorkflow, updateWorkflow } from "../workflows/store";
import { runGitRepoAsync } from "../git/repo-local";
import { BatchVerificationFailure, ensureBatchChecks } from "./evidence";
import { activateBatchPrPipeline, readBatchPr } from "./publication";
import { mutateBatch } from "./store";
import { isTransientGithubError } from "./github-wait";

async function waitForUnavailableChecks(batchId: string, member: BatchMember): Promise<false> {
  const pr = member.pr!, since = pr.ciUnreportedSince ?? new Date().toISOString();
  await mutateBatch(batchId, (batch) => {
    const saved = batch.members.find((item) => item.taskId === member.taskId)!;
    if (saved.pr?.head !== pr.head) throw new Error("The owned PR head changed while reading GitHub checks.");
    saved.pr.checks = "unavailable"; saved.pr.checkedAt = new Date().toISOString(); saved.pr.ciUnreportedSince = since;
  });
  if (Date.now() - Date.parse(since) >= 300_000) throw new BatchVerificationFailure(["GitHub CI verification has been unavailable for this exact head for five minutes: " + pr.url + "/checks. Inspect GitHub authentication, check-run/status read permissions, rate limits and malformed API responses. Restore access or report the concrete missing permission; unavailable checks are not passing evidence."]);
  return false;
}

/** Remote pipelines wait without consuming a local worker or heavy-job slot. */
export async function ensurePublishedChecks(batchId: string, member: BatchMember, runId: string): Promise<boolean> {
  const { artifact, pr } = member;
  if (!artifact || !pr?.pipelineFirst) throw new Error("Pipeline verification requires the owned PR artifact.");
  if (await worktreeFingerprint(artifact.cwd) !== artifact.fingerprint || await artifactContentFingerprint(artifact.cwd, artifact.base) !== artifact.content) throw new Error("The PR artifact changed before CI verification.");
  if (["pending", "unavailable", "none"].includes(pr.checks) && Date.parse(pr.checkedAt ?? "") > Date.now() - 20_000) return false;
  let current: Awaited<ReturnType<typeof readBatchPr>>;
  try { current = await readBatchPr(member); }
  catch (error) {
    if (!isTransientGithubError(error)) throw error;
    return waitForUnavailableChecks(batchId, member);
  }
  const branch = await runGitRepoAsync(artifact.cwd, ["branch", "--show-current"]);
  if (branch.status !== 0 || current.state !== "OPEN" || current.headRefOid !== artifact.head || current.headRefOid !== pr.head || current.baseRefName !== member.repo!.branch || current.headRefName !== branch.stdout.trim()) throw new Error("The PR head, base or owned branch changed during verification.");
  const result = await readCommitChecks(artifact.cwd, pr.head, undefined, { requireSuccessfulCheck: true });
  if (!result.available) return waitForUnavailableChecks(batchId, member);
  const state = result.state;
  const notRun = state === "none" || state === "pending" && result.counts.pending === 0;
  const unreportedSince = notRun ? pr.ciUnreportedSince ?? new Date().toISOString() : undefined;
  await mutateBatch(batchId, (batch) => {
    const saved = batch.members.find((item) => item.taskId === member.taskId)!;
    if (saved.pr?.head !== pr.head) throw new Error("The owned PR head changed during CI verification.");
    saved.pr.checks = state; saved.pr.state = current.state; saved.pr.isDraft = current.isDraft;
    saved.pr.checkedAt = new Date().toISOString();
    if (unreportedSince) saved.pr.ciUnreportedSince = unreportedSince;
    else delete saved.pr.ciUnreportedSince;
  });
  if (state === "none") {
    const workflows = await runGitRepoAsync(artifact.cwd, ["ls-tree", "-r", "--name-only", "HEAD", "--", ".github/workflows"]);
    if (workflows.status !== 0) throw new Error("Cannot inspect the repository CI configuration.");
    // Repositories without a pipeline keep their existing verification policy.
    if (!workflows.stdout.trim()) return ensureBatchChecks(batchId, member, artifact.cwd, runId);
  }
  if (notRun) {
    if (current.isDraft) {
      await activateBatchPrPipeline(batchId, member);
      return false;
    }
    if (Date.now() - Date.parse(unreportedSince!) >= 300_000) throw new BatchVerificationFailure(["No PR check has executed for this exact head after five minutes: " + pr.url + "/checks. Inspect workflow triggers, draft/ready conditions, paths and required-check permissions; repair in-scope configuration or report the concrete missing access. Skipped checks are not passing verification."]);
    return false;
  }
  if (state !== "passing" && state !== "failing") return false;
  if (await worktreeFingerprint(artifact.cwd) !== artifact.fingerprint) return false;
  const command = "GitHub CI " + pr.head;
  const existing = readWorkflow(member.taskId).checks.findLast((check) => check.batchId === batchId && check.fingerprint === artifact.fingerprint && check.command === command && check.outcome === (state === "passing" ? "passed" : "failed") && !check.stale);
  const id = existing?.id ?? randomUUID();
  if (!existing) await updateWorkflow(member.taskId, undefined, (workflow) => {
    invalidateEvidence(workflow, artifact.fingerprint);
    const now = new Date().toISOString();
    workflow.checks.push({ id, runId, batchId, cwd: artifact.cwd, fingerprint: artifact.fingerprint, contentFingerprint: artifact.content, base: artifact.base, runtime: "GitHub", command, startedAt: now, finishedAt: now, exitCode: state === "passing" ? 0 : 1, outcome: state === "passing" ? "passed" : "failed", detail: pr.url + "/checks" });
    workflow.stage = "verify"; workflow.status = state === "passing" ? "active" : "blocked";
    return command + ": " + state;
  });
  await mutateBatch(batchId, (batch) => { batch.members.find((item) => item.taskId === member.taskId)!.verification = { fingerprint: artifact.fingerprint, checkIds: [id] }; });
  if (state === "failing") throw new BatchVerificationFailure(["The existing PR pipeline failed for the exact head " + pr.head + ". Inspect and fix its failing jobs within the approved scope: " + pr.url + "/checks"]);
  return true;
}
