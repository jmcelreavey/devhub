---
name: devhub-resolve-pr-feedback
description: Use when a linked pull request has changes requested and the user asks an agent to resolve the review feedback.
metadata:
  short-description: Resolve requested PR changes
---

# Resolve PR Feedback

## Outcome

Address warranted review feedback on the existing PR branch, or explain clearly why a request should not be applied. The Resolve action authorises commits and pushes to that branch. It does not authorise a new PR, a merge, a Jira transition, task completion, or a reply to another person.

## Workflow

1. Read the linked task and handoff, then fetch the current PR state, head branch, review summaries, inline review comments, and conversation comments. `gh pr view --comments` alone misses inline threads; use `gh api repos/{owner}/{repo}/pulls/{number}/comments --paginate` and the PR reviews and issue comments endpoints as needed. Check that the PR is still open and the requested changes are current. Stop with an explanation if the review state changed.
2. Match each request to the current code and tests. Decide whether it is correct, already addressed, obsolete, or unsafe. Explain a disagreement with evidence; do not change code solely to silence a review. Check that the local checkout and branch are the PR's head before editing. Preserve unrelated changes and stop if the checkout cannot be made safe.
3. For warranted requests, make the smallest fix, run focused checks, inspect the diff, then commit and push to the same PR branch. Recheck the PR head and checks after pushing. Record what changed and any remaining risk in the DevHub task note.
4. If a request cannot safely be fixed, leave the branch unchanged and explain the blocker and the next decision in the task note and agent response. Give the user a draft reply when one would help.

## Communication boundary

Ask the user for approval before posting **any** reply, review comment, issue comment, Jira comment, Slack message, or chat message to another person on their behalf. Include the exact draft and destination in the request. A push is allowed by the Resolve action; a reply is a separate decision. Do not mark a review thread resolved on behalf of the user without asking.

## Verification

Report the PR URL, requests examined, fixes made or reasons for declining them, focused checks, pushed commit (if any), and any reply awaiting approval. Confirm that no message was posted without approval.
