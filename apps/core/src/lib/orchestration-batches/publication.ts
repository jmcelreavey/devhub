import { z } from "zod";
import { batchJiraTransitionAllowed, type BatchMember } from "../../../../../packages/shared/ui-lib/storyboard/batches";
import { execExternal } from "../exec-external";
import { execGh } from "../gh-exec";
import { runGitRepoAsync, readOriginRemoteUrl } from "../git/repo-local";
import { worktreeFingerprint, artifactContentFingerprint } from "../workflows/fingerprint";
import { actOnWorkflow } from "../workflows/service";
import { readWorkflow, updateWorkflow, evidenceReady, contentHash } from "../workflows/store";
import { getTicket, applyTransition } from "../jira/client";
import { jiraStatusIsAdvanced, jiraStatusMatchesStage, resolveJiraStageTransition } from "../jira/stage-transition";
import { batchClaim, batchOperation, mutateBatch, readBatch } from "./store";
import { isTransientGithubError } from "./github-wait";
import { activeTaskProfile } from "../../domains/tasks/profile-request";
import { batchScopeDigest } from "./service";
import { requestBatchTerminal } from "./closeout";
import { readSourceContext } from "../../domains/tasks/source-context";

export { batchJiraTransitionAllowed };
export function assertBatchGrant(batchId: string) {
  const batch = readBatch(batchId);
  if (activeTaskProfile() !== batch.profile || batch.state !== "running" || !batch.grant || Date.parse(batch.grant.expiresAt) <= Date.now() || batch.grant.digest !== batchScopeDigest(batch)) throw new Error("The batch grant is paused, expired or changed. Review the launch scope before continuing.");
  return batch;
}
export async function resolveBatchJiraTransition(member: BatchMember, stage: "kickoff" | "publication") {
  const mapped = member.jira![stage];
  if (stage === "kickoff") {
    const current = await getTicket(member.jira!.key);
    if (!current) throw new Error("Jira status is unavailable.");
    const already = jiraStatusMatchesStage(current.status.name, stage, mapped?.to) || jiraStatusIsAdvanced(current.status);
    if (!already && current.status.name !== member.jira!.status) throw new Error("Jira status changed since preparation. Refresh Jira choices and approve its mapping before implementation.");
  }
  return resolveJiraStageTransition(member.jira!.key, stage, mapped);
}
export async function transitionBatchJira(batchId: string, member: BatchMember, stage: "kickoff" | "publication") {
  if (!member.jira || member.mode === "plan-only") return;
  assertBatchGrant(batchId);
  const mapped = member.jira[stage];
  const reconcile = async () => {
    const ticket = await getTicket(member.jira!.key);
    if (!ticket) throw new Error("Jira status is unavailable.");
    return jiraStatusMatchesStage(ticket.status.name, stage, mapped?.to) || stage === "kickoff" && jiraStatusIsAdvanced(ticket.status) ? ticket.status.name : null;
  };
  const status = await batchOperation(batchId, member.taskId, "jira:" + stage, reconcile, async () => {
    assertBatchGrant(batchId);
    // Re-read under the operation claim: a concurrent caller or user may have advanced it.
    const { status, transition } = await resolveBatchJiraTransition(member, stage);
    if (!transition) return status;
    await applyTransition(member.jira!.key, transition.id);
    const verified = await reconcile();
    if (!verified) throw new Error("Jira did not confirm the requested status.");
    return verified;
  }, undefined, true);
  if (readBatch(batchId).members.find((item) => item.taskId === member.taskId)!.jira!.status !== status) await mutateBatch(batchId, (batch) => { batch.members.find((item) => item.taskId === member.taskId)!.jira!.status = status; });
}
const publishedPrSchema = z.object({
  url: z.string().url(), headRefName: z.string(), headRefOid: z.string(), baseRefName: z.string(),
  isDraft: z.boolean(), state: z.string(),
});
// gh has no baseRepository JSON field; the base repo is the owner/name in the PR URL.
const prInRepo = (url: string, destination: string) => url.toLowerCase().startsWith(`https://github.com/${destination.toLowerCase()}/pull/`);
const restPublishedPrSchema = z.object({
  html_url: z.string().url(),
  draft: z.boolean(),
  state: z.string(),
  head: z.object({ ref: z.string(), sha: z.string() }),
  base: z.object({ ref: z.string() }),
});
class PrIdentityMismatch extends Error {}
function pickPublishedPr(rows: Array<z.infer<typeof publishedPrSchema>>, member: BatchMember, branch: string, head: string) {
  const matches = rows.filter((item) => item.headRefName === branch && item.baseRefName === member.repo!.branch && prInRepo(item.url, member.repo!.destination));
  if (matches.length > 1) throw new PrIdentityMismatch("Multiple matching PRs need manual reconciliation.");
  const found = matches[0];
  if (!found) return null;
  if (found.state !== "OPEN" || found.headRefOid !== head) throw new PrIdentityMismatch("The matching PR is closed or has a different head. Inspect it before retrying.");
  return found;
}
async function findPublishedPrViaRest(cwd: string, member: BatchMember, branch: string, head: string) {
  const destination = member.repo!.destination;
  const owner = destination.split("/")[0];
  const { stdout } = await execGh(["api", `repos/${destination}/pulls?head=${encodeURIComponent(`${owner}:${branch}`)}&state=all&per_page=100`], { cwd });
  const rows = z.array(restPublishedPrSchema).parse(JSON.parse(stdout)).map((item) => ({
    url: item.html_url,
    headRefName: item.head.ref,
    headRefOid: item.head.sha,
    baseRefName: item.base.ref,
    isDraft: item.draft,
    state: item.state.toUpperCase(),
  }));
  return pickPublishedPr(z.array(publishedPrSchema).parse(rows), member, branch, head);
}
async function findPublishedPrViaGraphql(cwd: string, member: BatchMember, branch: string, head: string) {
  const { stdout } = await execGh(["pr", "list", "--repo", member.repo!.destination, "--head", branch, "--state", "all", "--limit", "100", "--json", "url,headRefName,headRefOid,baseRefName,isDraft,state"], { cwd });
  return pickPublishedPr(z.array(publishedPrSchema).parse(JSON.parse(stdout)), member, branch, head);
}
export async function findPublishedPr(cwd: string, member: BatchMember, branch: string, head: string) {
  try {
    return await findPublishedPrViaRest(cwd, member, branch, head);
  } catch (restError) {
    // A transient REST failure should wait and retry REST; GraphQL is usually already exhausted in the rate-limit case.
    if (restError instanceof PrIdentityMismatch || isTransientGithubError(restError)) throw restError;
    return await findPublishedPrViaGraphql(cwd, member, branch, head);
  }
}
export async function readBatchPr(member: BatchMember) {
  const { stdout } = await execGh(["pr", "view", member.pr!.url, "--repo", member.repo!.destination, "--json", "url,headRefName,headRefOid,baseRefName,isDraft,state"], { cwd: member.artifact!.cwd });
  const pr = publishedPrSchema.parse(JSON.parse(stdout));
  if (pr.url !== member.pr!.url || !prInRepo(pr.url, member.repo!.destination)) throw new Error("The PR destination changed.");
  return pr;
}
async function proposalAction(taskId: string, kind: "commit-push" | "draft-pr", destination: string, content: string, execute: () => Promise<string>, reconcile: () => Promise<string | null>, batchId: string) {
  const operation = kind + ":" + destination;
  const result = await batchOperation(batchId, taskId, operation, reconcile, async () => {
    assertBatchGrant(batchId);
    let workflow = (await actOnWorkflow({ taskId, revision: readWorkflow(taskId).revision, action: "propose", kind, destination, content })).workflow;
    const proposalId = workflow.proposals.at(-1)!.id;
    workflow = (await actOnWorkflow({ taskId, action: "decide", proposalId, approve: true, revision: workflow.revision })).workflow;
    await actOnWorkflow({ taskId, action: "begin", proposalId, revision: workflow.revision });
    const result = await execute();
    await actOnWorkflow({ taskId, revision: readWorkflow(taskId).revision, action: "receipt", proposalId, succeeded: true, detail: result });
    return result;
  }, undefined, true);
  await updateWorkflow(taskId, undefined, (workflow) => {
    const prior = workflow.proposals.findLast((proposal) => proposal.kind === kind && proposal.destination === destination && proposal.content === content && proposal.state === "outcome-unknown");
    if (!prior) return;
    prior.state = "succeeded";
    return "Reconciled " + kind + ": " + result;
  });
  return result;
}
/** The launch already authorises publication; review and CI still gate readiness. */
export function pipelineFirstAllowed(batch: ReturnType<typeof readBatch>, member: BatchMember): boolean {
  return batch.settings.endpoint === "ready-pr" && batch.settings.agentJudgement && !batch.settings.pauseBeforePublication && member.mode === "implement";
}
function assertPublicationSource(batchId: string, member: BatchMember) {
  const batch = assertBatchGrant(batchId);
  if (batchClaim(batch.profile, member.taskId) !== batchId) throw new Error("Publication no longer owns this task.");
  if (!member.sourceRevision) return;
  const source = readSourceContext(member.taskId);
  if (source.snapshot?.revision !== member.sourceRevision || source.snapshot.source.truncated || source.briefRevision !== member.briefRevision || source.stale) throw new Error("Publication requires the exact acknowledged Jira source and task brief.");
}
export function initialPublicationDraft(member: BatchMember): NonNullable<BatchMember["publicationDraft"]> {
  const title = `${member.jira?.key && !member.title.includes(member.jira.key) ? member.jira.key + " " : ""}${member.title}`.replace(/\s+/g, " ").slice(0, 240);
  return {
    title, commitMessage: `chore: ${title}`.slice(0, 100),
    body: `${member.title}\n\n${member.jira ? `Jira: ${member.jira.key}\n\n` : ""}CI and the independent compatibility review are pending. DevHub will check this exact PR head before marking the work ready.`,
    fingerprint: member.artifact!.fingerprint,
  };
}
/**
 * Start the real pipeline before independent review. This creates no passing evidence and never completes a task.
 * Recovery reconciles the owned commit, remote head and PR after a lost response.
 */
export async function publishBatchDraft(batchId: string, member: BatchMember): Promise<void> {
  const batch = assertBatchGrant(batchId);
  if (!pipelineFirstAllowed(batch, member)) throw new Error("Early draft publication is outside this launch scope.");
  assertPublicationSource(batchId, member);
  const artifact = member.artifact;
  if (!artifact || !member.repo) throw new Error("Draft publication requires the owned implementation artifact.");
  const { cwd } = artifact;
  if (readOriginRemoteUrl(cwd) !== member.repo.remote) throw new Error("Publication remote changed.");
  if (await artifactContentFingerprint(cwd, artifact.base) !== artifact.content) throw new Error("Artifact changed before draft publication.");
  const branchResult = await runGitRepoAsync(cwd, ["branch", "--show-current"]);
  const branch = branchResult.stdout.trim();
  if (branchResult.status !== 0 || !branch || branch === member.repo.branch) throw new Error("Publication requires the owned feature branch.");
  if ((await runGitRepoAsync(cwd, ["merge-base", "--is-ancestor", artifact.base, "HEAD"])).status !== 0) throw new Error("The integration base changed.");
  const commitKey = "pipeline-commit:" + artifact.content;
  const committed = async () => {
    const [head, status] = await Promise.all([runGitRepoAsync(cwd, ["rev-parse", "HEAD"]), runGitRepoAsync(cwd, ["status", "--porcelain", "--untracked-files=all"])]);
    if (head.status !== 0 || status.status !== 0 || status.stdout.trim() || await artifactContentFingerprint(cwd, artifact.base) !== artifact.content) return null;
    return head.stdout.trim();
  };
  const fingerprint = await worktreeFingerprint(cwd);
  if (fingerprint !== artifact.fingerprint && !member.operations.some((operation) => operation.key === commitKey)) throw new Error("The owned artifact changed before its commit.");
  const draft = member.publicationDraft?.fingerprint === artifact.fingerprint ? member.publicationDraft : initialPublicationDraft(member);
  const head = await batchOperation(batchId, member.taskId, commitKey, committed, async () => {
    assertPublicationSource(batchId, member);
    if (await worktreeFingerprint(cwd) !== artifact.fingerprint) throw new Error("Artifact changed while waiting to commit.");
    await execExternal("git", ["add", "--all"], { cwd, label: "batch:stage-draft" });
    const diff = await runGitRepoAsync(cwd, ["diff", "--cached", "--quiet"]);
    if (diff.status === null || diff.status > 1) throw new Error("Cannot inspect the staged artifact.");
    if (diff.status === 1) await execExternal("git", ["commit", "-m", draft.commitMessage], { cwd, timeoutMs: 900_000, label: "batch:commit-draft" });
    const result = await committed();
    if (!result) throw new Error("Commit hooks changed the artifact; inspect and verify the changed content.");
    return result;
  }, undefined, true);
  const committedFingerprint = await worktreeFingerprint(cwd);
  if (!await committed() || await gitHead(cwd) !== head) throw new Error("Draft publication lost its committed artifact.");
  await mutateBatch(batchId, (current) => {
    const saved = current.members.find((item) => item.taskId === member.taskId)!;
    saved.artifact = { ...artifact, head, fingerprint: committedFingerprint };
    saved.publicationDraft = { ...draft, fingerprint: committedFingerprint };
    if (saved.review?.fingerprint === artifact.fingerprint) saved.review.fingerprint = committedFingerprint;
  });
  const remoteHead = async () => {
    const result = await runGitRepoAsync(cwd, ["ls-remote", "--heads", "origin", "refs/heads/" + branch]);
    if (result.status !== 0) throw new Error("Remote head is unavailable.");
    const value = result.stdout.trim().split(/\s+/)[0];
    // Recovery may commit review fixes before adopting a PR; its previous HEAD is still bound by the reviewed artifact.
    if (value && value !== head && value !== artifact.head && value !== member.pr?.head) throw new Error("Remote branch differs from the owned PR head.");
    return value === head ? head : null;
  };
  await batchOperation(batchId, member.taskId, "pipeline-push:" + head, remoteHead, async () => {
    assertPublicationSource(batchId, member);
    if (!await committed() || await gitHead(cwd) !== head) throw new Error("Artifact changed before pushing.");
    if (await remoteHead()) return head;
    await execExternal("git", ["push", "--set-upstream", "origin", "HEAD:refs/heads/" + branch], { cwd, timeoutMs: 900_000, label: "batch:push-draft" });
    if (!await remoteHead()) throw new Error("Push outcome is unknown.");
    return head;
  }, undefined, true);
  const readPr = () => findPublishedPr(cwd, member, branch, head);
  const url = await batchOperation(batchId, member.taskId, "pipeline-pr:" + branch + ":" + head, async () => (await readPr())?.url ?? null, async () => {
    assertPublicationSource(batchId, member);
    const existing = await readPr();
    if (existing) return existing.url;
    await execGh(["pr", "create", "--draft", "--repo", member.repo!.destination, "--head", branch, "--base", member.repo!.branch, "--title", draft.title, "--body-file", "-"], { cwd, input: draft.body, timeoutMs: 120_000 });
    const pr = await readPr();
    if (!pr) throw new Error("Draft PR publication is unverified.");
    return pr.url;
  }, undefined, true);
  const pr = await readPr();
  if (!pr || pr.url !== url) throw new Error("Published draft no longer matches the owned PR.");
  await mutateBatch(batchId, (current) => {
    const saved = current.members.find((item) => item.taskId === member.taskId)!;
    const sameHead = saved.pr?.head === head;
    saved.pr = { url, head, base: member.repo!.branch, state: pr.state, isDraft: pr.isDraft, pipelineFirst: true, checks: sameHead ? saved.pr!.checks : "pending", ...(sameHead && saved.pr?.checkedAt ? { checkedAt: saved.pr.checkedAt } : {}), ...(sameHead && saved.pr?.ciUnreportedSince ? { ciUnreportedSince: saved.pr.ciUnreportedSince } : {}) };
  });
}

/** Some repositories start PR checks only after review or ready_for_review, so drafts cannot wait on those checks. */
export async function activateBatchPrPipeline(batchId: string, member: BatchMember): Promise<void> {
  const batch = assertBatchGrant(batchId), { artifact, pr, review } = member;
  if (!pipelineFirstAllowed(batch, member) || !artifact || !pr?.pipelineFirst || review?.verdict !== "pass" || review.fingerprint !== artifact.fingerprint) throw new Error("Starting the PR pipeline needs the exact independently reviewed artifact and publication grant.");
  assertPublicationSource(batchId, member);
  const currentPr = async () => {
    if (await worktreeFingerprint(artifact.cwd) !== artifact.fingerprint || await artifactContentFingerprint(artifact.cwd, artifact.base) !== artifact.content) throw new Error("The reviewed artifact changed before starting the PR pipeline.");
    const branch = await runGitRepoAsync(artifact.cwd, ["branch", "--show-current"]);
    const current = await readBatchPr(member);
    if (branch.status !== 0 || current.state !== "OPEN" || current.headRefOid !== pr.head || current.headRefOid !== artifact.head || current.baseRefName !== member.repo!.branch || current.headRefName !== branch.stdout.trim()) throw new Error("The PR identity changed before starting its pipeline.");
    return current;
  };
  await batchOperation(batchId, member.taskId, "pipeline-ready:" + pr.head, async () => !(await currentPr()).isDraft ? pr.url : null, async () => {
    assertPublicationSource(batchId, member);
    if ((await currentPr()).isDraft) await execGh(["pr", "ready", pr.url, "--repo", member.repo!.destination], { cwd: artifact.cwd, timeoutMs: 120_000 });
    if ((await currentPr()).isDraft) throw new Error("The PR pipeline could not be started.");
    return pr.url;
  }, undefined, true);
  await mutateBatch(batchId, (current) => {
    const saved = current.members.find((item) => item.taskId === member.taskId)!;
    if (saved.pr?.head !== pr.head) throw new Error("The PR head changed while starting its pipeline.");
    saved.pr.isDraft = false; saved.pr.ciUnreportedSince = new Date().toISOString(); delete saved.pr.checkedAt;
    current.events.push({ at: new Date().toISOString(), text: "Started the reviewed PR pipeline for " + member.title + "; exact-head CI must still pass before task readiness." });
  });
}
async function gitHead(cwd: string) {
  const result = await runGitRepoAsync(cwd, ["rev-parse", "HEAD"]);
  if (result.status !== 0) throw new Error("Commit head is unavailable.");
  return result.stdout.trim();
}
export async function publishBatchMember(batchId: string, member: BatchMember): Promise<void> {
  return commitAndPublish(batchId, member);
}
/**
 * Ready for PR in the shared checkout: commit the reviewed artifact to the task's own branch so the checkout can go
 * back to main for the next member. Local only; nothing is pushed and no PR is opened.
 */
export async function commitReadyBatchMember(batchId: string, member: BatchMember): Promise<void> {
  const subject = `chore: ${member.jira?.key && !member.title.includes(member.jira.key) ? `${member.jira.key} ` : ""}${member.title}`.replace(/\s+/g, " ").slice(0, 100);
  return commitAndPublish(batchId, member, { message: `${subject}\n\nCommitted by DevHub so the shared checkout could return to ${member.repo?.branch ?? "main"}. Reviewed and checked, not pushed: amend this message before opening the PR.` });
}
async function commitAndPublish(batchId: string, member: BatchMember, localOnly?: { message: string }): Promise<void> {
  const batch = assertBatchGrant(batchId);
  if (batch.settings.endpoint !== (localOnly ? "ready-for-pr" : "ready-pr") || member.mode === "plan-only") throw new Error("Publication is outside this run's endpoint.");
  if (!localOnly && (batch.settings.pauseBeforePublication || !batch.settings.agentJudgement) && member.publicationApproved !== member.artifact?.content) throw new Error("Publication is waiting for an explicit decision covering this artifact.");
  const artifact = member.artifact;
  if (!artifact || !member.repo || !member.review || member.review.verdict !== "pass") throw new Error("Publication requires the reviewed artifact.");
  if (member.pr?.pipelineFirst) assertPublicationSource(batchId, member);
  const { cwd } = artifact;
  if (readOriginRemoteUrl(cwd) !== member.repo.remote) throw new Error("Publication remote changed.");
  if (await artifactContentFingerprint(cwd, artifact.base) !== artifact.content) throw new Error("Artifact changed after review.");
  const branchResult = await runGitRepoAsync(cwd, ["branch", "--show-current"]);
  const branch = branchResult.stdout.trim();
  if (!branch || branch === member.repo.branch) throw new Error("Publication requires the owned feature branch.");
  const ancestry = await runGitRepoAsync(cwd, ["merge-base", "--is-ancestor", artifact.base, "HEAD"]);
  if (ancestry.status !== 0) throw new Error("The integration base changed.");
  const originalFingerprint = await worktreeFingerprint(cwd);
  const commitIntent = member.operations.some((operation) => operation.key === "local-commit:" + artifact.content);
  // A normal workflow read may stale HEAD-based identities in the commit/receipt crash window.
  // Prove identical content and the durable intent before reviving only this artifact's evidence.
  if (commitIntent && originalFingerprint !== artifact.fingerprint) await bridgeCommittedEvidence(member, originalFingerprint);
  const workflow = readWorkflow(member.taskId);
  if ((originalFingerprint !== artifact.fingerprint && !commitIntent) || !(evidenceReady(workflow, artifact.fingerprint) || commitIntent && evidenceReady(workflow, originalFingerprint))) throw new Error("Exact artifact evidence is no longer valid.");
  const draft = member.publicationDraft;
  if (!localOnly && (!draft || draft.fingerprint !== artifact.fingerprint && !member.operations.some((operation) => operation.key === "local-commit:" + artifact.content))) throw new Error("The publication draft does not cover this reviewed artifact.");
  const message = localOnly?.message ?? draft!.commitMessage;
  const head = await batchOperation(batchId, member.taskId, "local-commit:" + artifact.content, async () => {
    const current = await runGitRepoAsync(cwd, ["rev-parse", "HEAD"]);
    if (current.status !== 0 || current.stdout.trim() === artifact.head) return null;
    return await artifactContentFingerprint(cwd, artifact.base) === artifact.content ? current.stdout.trim() : null;
  }, async () => {
    assertBatchGrant(batchId);
    await execExternal("git", ["add", "--all"], { cwd, label: "batch:stage" });
    const diff = await runGitRepoAsync(cwd, ["diff", "--cached", "--quiet"]);
    if (diff.status === null || diff.status > 1) throw new Error("Cannot inspect the staged artifact.");
    if (diff.status === 1) await execExternal("git", ["commit", "-m", message], { cwd, timeoutMs: 900_000, label: "batch:commit" });
    const result = await runGitRepoAsync(cwd, ["rev-parse", "HEAD"]);
    if (result.status !== 0) throw new Error("Commit head is unavailable.");
    return result.stdout.trim();
  }, undefined, true);
  if (await artifactContentFingerprint(cwd, artifact.base) !== artifact.content) throw new Error("Commit hooks changed the artifact. Checks and independent review must run again.");
  const committedFingerprint = await worktreeFingerprint(cwd);
  // A local commit can only carry forward evidence for byte-identical reviewed content.
  await bridgeCommittedEvidence(member, committedFingerprint);
  await mutateBatch(batchId, (current) => {
    const saved = current.members.find((item) => item.taskId === member.taskId)!;
    saved.artifact = { ...artifact, head, fingerprint: committedFingerprint };
    if (saved.review) saved.review.fingerprint = committedFingerprint;
    if (saved.verification) saved.verification.fingerprint = committedFingerprint;
    if (saved.publicationDraft) saved.publicationDraft.fingerprint = committedFingerprint;
  });
  if (localOnly || !draft) return;
  const remoteHead = async () => {
    const result = await runGitRepoAsync(cwd, ["ls-remote", "--heads", "origin", "refs/heads/" + branch]);
    if (result.status !== 0) throw new Error("Remote head is unavailable.");
    const value = result.stdout.trim().split(/\s+/)[0];
    if (value && value !== head) throw new Error("Remote branch differs. Reconcile it before pushing.");
    return value === head ? head : null;
  };
  await proposalAction(member.taskId, "commit-push", member.repo.destination + ":" + branch, head, async () => {
    assertBatchGrant(batchId);
    await execExternal("git", ["push", "--set-upstream", "origin", "HEAD:refs/heads/" + branch], { cwd, timeoutMs: 900_000, label: "batch:push" });
    if (!await remoteHead()) throw new Error("Push outcome is unknown.");
    return head;
  }, remoteHead, batchId);
  const readPr = () => findPublishedPr(cwd, member, branch, head);
  const body = draft.body;
  if (member.pr?.pipelineFirst) {
    await batchOperation(batchId, member.taskId, "pipeline-description:" + contentHash(draft.title + "\n" + body), async () => {
      const pr = await readPr();
      if (!pr || pr.url !== member.pr!.url) throw new Error("The owned PR changed before updating its description.");
      const { stdout } = await execGh(["pr", "view", pr.url, "--repo", member.repo!.destination, "--json", "title,body"], { cwd });
      const saved = z.object({ title: z.string(), body: z.string() }).parse(JSON.parse(stdout));
      return saved.title === draft.title && saved.body === body ? pr.url : null;
    }, async () => {
      assertPublicationSource(batchId, member);
      await execGh(["pr", "edit", member.pr!.url, "--repo", member.repo!.destination, "--title", draft.title, "--body-file", "-"], { cwd, input: body });
      return member.pr!.url;
    }, undefined, true);
  }
  const url = await proposalAction(member.taskId, "draft-pr", member.repo.destination + ":" + branch, body, async () => {
    assertBatchGrant(batchId);
    const existing = await readPr();
    if (existing?.isDraft) await execGh(["pr", "ready", existing.url], { cwd });
    else if (!existing) await execGh(["pr", "create", "--repo", member.repo!.destination, "--head", branch, "--base", member.repo!.branch, "--title", draft.title, "--body-file", "-"], { cwd, input: body, timeoutMs: 120_000 });
    const verified = await readPr();
    if (!verified || verified.isDraft) throw new Error("Ready PR publication is unverified.");
    return verified.url;
  }, async () => { const pr = await readPr(); return pr && !pr.isDraft ? pr.url : null; }, batchId);
  await mutateBatch(batchId, (current) => {
    const saved = current.members.find((item) => item.taskId === member.taskId)!;
    saved.pr = { url, head, base: member.repo!.branch, state: "OPEN", isDraft: false, ...(saved.pr?.pipelineFirst ? { pipelineFirst: true } : {}), checks: saved.pr?.head === head ? saved.pr.checks : "pending" };
    saved.artifact = { ...artifact, head, fingerprint: committedFingerprint };
    if (saved.review) saved.review.fingerprint = committedFingerprint;
  });
  await transitionBatchJira(batchId, member, "publication");
  await requestBatchTerminal(batchId, member.taskId, "published");
}

async function bridgeCommittedEvidence(member: BatchMember, fingerprint: string) {
  const artifact = member.artifact!;
  const [head, dirty] = await Promise.all([runGitRepoAsync(artifact.cwd, ["rev-parse", "HEAD"]), runGitRepoAsync(artifact.cwd, ["status", "--porcelain", "--untracked-files=all"])]);
  if (head.status !== 0 || dirty.status !== 0 || dirty.stdout.trim() || head.stdout.trim() === artifact.head && fingerprint !== artifact.fingerprint) throw new Error("Commit recovery requires a clean, durable identical-content commit.");
  if (await artifactContentFingerprint(artifact.cwd, artifact.base) !== artifact.content) throw new Error("Committed content differs from the reviewed artifact.");
  await updateWorkflow(member.taskId, undefined, (workflow) => {
    const ids = member.verification?.checkIds ?? [];
    const checks = workflow.checks.filter((check) => ids.includes(check.id));
    const review = workflow.reviews.at(-1);
    if (!ids.length || checks.length !== ids.length || !ids.includes(workflow.checks.at(-1)?.id ?? "") || checks.some((check) => check.outcome !== "passed" || check.exitCode !== 0 || check.contentFingerprint !== artifact.content || ![artifact.fingerprint, fingerprint].includes(check.fingerprint)) || !review || review.runId !== member.review?.runId || review.verdict !== "pass" || ![artifact.fingerprint, fingerprint].includes(review.fingerprint)) throw new Error("The durable commit cannot prove identical checks and independent review.");
    for (const check of checks) { check.fingerprint = fingerprint; delete check.stale; }
    review.fingerprint = fingerprint; delete review.stale;
    workflow.stage = "approve"; workflow.status = "waiting-user";
    return "Reviewed content preserved by byte-identical local commit";
  });
}
