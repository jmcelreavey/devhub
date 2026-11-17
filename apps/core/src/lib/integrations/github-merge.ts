import { z } from "zod";
import { isApprovedMetaNode } from "../github/prs";
import { githubRequest } from "./github-transport";
import { previewGithubMerge } from "./github-review-threads";
import { IntegrationError, type IntegrationContext, type PreparedWrite, type WriteContext, type WriteInput, type WriteReceipt } from "./types";

type MergeInput = Extract<WriteInput, { action: "pr.merge" }>;
const MergePr = z.object({
  id: z.string(), number: z.number(), title: z.string(), url: z.string(), state: z.string(), isDraft: z.boolean(),
  headRefOid: z.string(), headRefName: z.string(), baseRefName: z.string(), mergeable: z.string(), mergeStateStatus: z.string(),
  reviewDecision: z.string().nullable(), latestOpinionatedReviews: z.object({ nodes: z.array(z.object({ state: z.string() }).nullable()) }),
  isMergeQueueEnabled: z.boolean(), isInMergeQueue: z.boolean(), autoMergeRequest: z.object({ enabledAt: z.string() }).nullable(),
  repository: z.object({ squashMergeAllowed: z.boolean(), mergeCommitAllowed: z.boolean(), rebaseMergeAllowed: z.boolean(), autoMergeAllowed: z.boolean() }),
});

export async function prepareGithubMerge(input: MergeInput, nodeId: string, actor: string, context: IntegrationContext): Promise<PreparedWrite> {
  const raw = await githubRequest(input.account, "graphql", context, "POST", {
    query: `query($id:ID!){node(id:$id){...on PullRequest{
      id number title url state isDraft headRefOid headRefName baseRefName mergeable mergeStateStatus reviewDecision
      latestOpinionatedReviews(first:100,writersOnly:true){nodes{state}}
      isMergeQueueEnabled isInMergeQueue autoMergeRequest{enabledAt}
      repository{squashMergeAllowed mergeCommitAllowed rebaseMergeAllowed autoMergeAllowed}
    }}}`, variables: { id: nodeId },
  });
  const result = z.object({ data: z.object({ node: MergePr.nullable() }).nullable().optional(), errors: z.array(z.unknown()).optional() }).parse(raw);
  if (result.errors?.length || !result.data?.node) throw new IntegrationError("unavailable", "Couldn't check the PR's merge requirements. Open it on GitHub before trying again.");
  const pr = result.data.node;
  if (pr.state !== "OPEN" || pr.isDraft) throw new IntegrationError("conflict", "Only open, published pull requests can be merged.");
  if (input.expectedHeadSha && input.expectedHeadSha !== pr.headRefOid) throw new IntegrationError("conflict", "The PR changed. Refresh and review its latest commit before merging.");
  if ((pr.reviewDecision !== null && pr.reviewDecision !== "APPROVED") || !isApprovedMetaNode(pr)) throw new IntegrationError("conflict", "The PR is no longer approved. Refresh its reviews before merging.");
  if (pr.isInMergeQueue || pr.autoMergeRequest) throw new IntegrationError("conflict", "This PR is already queued or has auto-merge enabled. Check it on GitHub.");
  if (pr.mergeable === "CONFLICTING" || pr.mergeStateStatus === "DIRTY") throw new IntegrationError("conflict", "Resolve the PR's merge conflicts before merging.", undefined, "merge-conflicts");
  if (pr.mergeable === "UNKNOWN" || pr.mergeStateStatus === "UNKNOWN") throw new IntegrationError("conflict", "GitHub is still checking mergeability. Refresh before trying again.");
  const [owner, repo, number] = input.ref.id.split("/");
  const preview = await previewGithubMerge(input.account, `${owner}/${repo}`, Number(number), context);
  if (preview.headSha !== pr.headRefOid) throw new IntegrationError("conflict", "The PR changed. Refresh before merging.");
  const consent = new Map(input.resolveThreads?.map((thread) => [thread.id, thread.revision]));
  for (const thread of preview.threads) {
    if (!thread.viewerCanResolve) throw new IntegrationError("conflict", "You don't have permission to resolve every review thread. Open the PR on GitHub to continue.");
    if (consent.get(thread.id) !== thread.revision) throw new IntegrationError("conflict", "The PR has unresolved or changed review threads. Refresh the merge confirmation before continuing.");
  }
  const ready = ["CLEAN", "HAS_HOOKS", "UNSTABLE"].includes(pr.mergeStateStatus);
  const operation = ready ? (pr.isMergeQueueEnabled ? "enqueuePullRequest" : "mergePullRequest") : "enablePullRequestAutoMerge";
  if (!ready && !pr.repository.autoMergeAllowed && !preview.threads.length) throw new IntegrationError("conflict", "The PR is waiting on branch requirements and auto-merge is disabled. Open it on GitHub to continue.");
  // Squash keeps one commit per PR; fall back only to methods the repository allows.
  const mergeMethod = pr.repository.squashMergeAllowed ? "SQUASH" : pr.repository.mergeCommitAllowed ? "MERGE" : pr.repository.rebaseMergeAllowed ? "REBASE" : undefined;
  if (!mergeMethod && !pr.isMergeQueueEnabled) throw new IntegrationError("conflict", "This repository has no allowed merge method.");
  return {
    destination: pr.url, actor, summary: "Merge PR #" + pr.number,
    details: { title: pr.title, head: pr.headRefName, base: pr.baseRefName, headSha: pr.headRefOid, operation, mergeMethod },
    native: { operation, resolveThreadIds: preview.threads.map((thread) => thread.id), payload: { pullRequestId: pr.id, expectedHeadOid: pr.headRefOid, ...(operation === "enqueuePullRequest" || pr.isMergeQueueEnabled ? {} : { mergeMethod }) } },
  };
}

export async function executeGithubMerge(input: MergeInput, prepared: PreparedWrite, context: WriteContext): Promise<WriteReceipt> {
  const threadIds = z.array(z.string()).parse(prepared.native.resolveThreadIds);
  for (const id of threadIds) {
    const raw = await githubRequest(input.account, "graphql", context, "POST", {
      query: "mutation($input:ResolveReviewThreadInput!){result:resolveReviewThread(input:$input){thread{id isResolved}}}", variables: { input: { threadId: id } },
    });
    const result = z.object({ errors: z.array(z.unknown()).optional(), data: z.object({ result: z.object({ thread: z.object({ id: z.string(), isResolved: z.boolean() }).nullable() }).nullable() }).nullable().optional() }).parse(raw);
    if (result.errors?.length || result.data?.result?.thread?.id !== id || !result.data.result.thread.isResolved) throw new IntegrationError("unavailable", "GitHub did not confirm thread resolution. Check the PR before trying again.");
  }
  if (threadIds.length) {
    try {
      // Resolution changes branch requirements; recheck approval, HEAD and threads before requesting a merge.
      const nodeId = z.object({ pullRequestId: z.string() }).parse(prepared.native.payload).pullRequestId;
      prepared = await prepareGithubMerge(input, nodeId, prepared.actor, context);
      if (z.array(z.string()).parse(prepared.native.resolveThreadIds).length) throw new IntegrationError("conflict", "Review threads reopened. Refresh the merge confirmation before continuing.");
    } catch (error) {
      if (error instanceof IntegrationError) throw new IntegrationError(error.kind, "Review threads were resolved. Merge was not requested: " + error.message, error.retryAfter, error.code);
      throw error;
    }
  }
  const operation = z.enum(["mergePullRequest", "enqueuePullRequest", "enablePullRequestAutoMerge"]).parse(prepared.native.operation);
  const inputType = { mergePullRequest: "MergePullRequestInput", enqueuePullRequest: "EnqueuePullRequestInput", enablePullRequestAutoMerge: "EnablePullRequestAutoMergeInput" }[operation];
  const fields = operation === "enqueuePullRequest" ? "mergeQueueEntry{id}" : "pullRequest{url state autoMergeRequest{enabledAt}}";
  const raw = await githubRequest(input.account, "graphql", context, "POST", {
    query: `mutation($input:${inputType}!){result:${operation}(input:$input){${fields}}}`,
    variables: { input: prepared.native.payload },
  });
  const result = z.object({ errors: z.array(z.unknown()).optional(), data: z.object({ result: z.object({
    mergeQueueEntry: z.object({ id: z.string() }).nullable().optional(),
    pullRequest: z.object({ url: z.string(), state: z.string(), autoMergeRequest: z.object({ enabledAt: z.string() }).nullable() }).nullable().optional(),
  }).nullable() }).nullable().optional() }).parse(raw);
  const receipt = result.data?.result;
  if (result.errors?.length || !receipt || !(receipt.mergeQueueEntry || receipt.pullRequest?.state === "MERGED" || receipt.pullRequest?.autoMergeRequest)) {
    throw new IntegrationError("unavailable", "GitHub did not confirm the merge request. Check the PR before trying again.");
  }
  const detail = receipt.pullRequest?.state === "MERGED" ? "Merged PR" : receipt.mergeQueueEntry ? "Added PR to the merge queue" : "Auto-merge enabled; waiting for GitHub's branch requirements";
  return { detail: threadIds.length ? `Resolved ${threadIds.length} review thread${threadIds.length === 1 ? "" : "s"}. ${detail}` : detail, item: { ref: input.ref, title: String(prepared.details.title), url: prepared.destination } };
}
