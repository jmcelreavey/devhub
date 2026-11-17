---
title: Pipeline investigation
description: Read CI status on PR rows and start an agent to investigate failed checks.
order: 7
icon: GitPullRequest
tags: [workflow, github, agents, ci]
related:
  - integrations/github
  - guides/auto-pr-review
  - guides/skills
---

# Investigate a failing pipeline

PR rows show passing, failing or pending CI status. Open the row's context menu and choose **Investigate pipeline** to start a Paseo agent with the `devhub-fix-pipeline` skill.

The agent reads the PR and failed-check logs, distinguishes flaky infrastructure from a code failure, reproduces locally when practical, and saves findings under `pr-reviews/`. The workflow asks before pushing fixes or rerunning failed Actions. It does not automatically post a GitHub review.

## API and MCP

| Action | Entry point |
| --- | --- |
| Preview | MCP `prs_pipeline_investigate` |
| Start | The same tool with `confirm: true`, or `POST /api/github/prs/pipeline-investigate` with `{ "repo": "owner/repo", "number": 123, "confirm": true }` |
| Rerun failed checks | Optional `rerunFailed` on the confirmed request |
| Inspect status | MCP `prs_list` or `GET /api/github/pr-state` |
| Wait for checks | MCP `events_wait` with `kind: "pr"` and `until: "checks_done"` |

See [Agents (Paseo)](paseo-agents.md) if the job cannot start.
