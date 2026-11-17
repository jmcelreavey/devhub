export function buildPrMergeConflictPrompt(prUrl: string): string {
  return [
    `Resolve the merge conflicts on ${prUrl}, then merge this existing PR.`,
    "The user authorised conflict-resolution commits, pushes to this PR's existing branch, and merging this PR. No further merge confirmation is needed.",
    "Read the repo instructions and inspect the PR's current head, base, approval and checks before editing. Use the PR's existing checkout or an isolated worktree. Preserve unrelated and uncommitted work; never discard it or create another PR.",
    "Fetch the actual target branch, bring the PR branch up to date following the repo's merge/rebase policy, and resolve each conflict while preserving the intended behaviour of both changes. Run the relevant checks and required hooks, then push the verified resolution to the same PR branch.",
    "Recheck the latest PR head, approvals, review threads and checks before merging. Respect GitHub's branch rules and merge queue; enable auto-merge if required checks are still running. Never bypass protections or use --admin. If new approval or human input is required, report the blocker in this chat.",
    "Confirm whether GitHub merged the PR, queued it, or enabled auto-merge, and report that outcome. Ask before posting any reply, review comment, issue comment, Jira comment, Slack message, or chat message to another person on the user's behalf. Do not transition Jira or complete the task.",
  ].join("\n\n");
}
