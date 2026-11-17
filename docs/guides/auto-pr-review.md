---
title: Auto agent-review
description: Review the requested PR queue with a Paseo agent and save findings to notes.
order: 6
icon: GitPullRequest
tags: [workflow, github, agents]
related:
  - integrations/github
  - guides/scheduled-jobs
  - guides/pipeline-investigate
  - guides/paseo-agents
---

# Auto agent-review

Auto-review starts the same agent job as **Review with agent** for PRs requesting your review. Findings go to `pr-reviews/` in the notes vault. The job does not post a GitHub review.

## Start or schedule a review

On **PRs → Review requested**, choose **Review next PR** to preview and start one job. The **Auto-review** bar offers **Off**, **Work hours** and **Always**. Use the owned-repo filter when the queue should cover only repos you own.

Jobs use the provider and model selected under **Agents → Connection**. DevHub refreshes the repo's [conventions](repo-conventions.md) before starting, and the review skill reads them alongside the PR context.

## What gets skipped

- Drafts and repos excluded by the configured filters.
- PRs already auto-reviewed, including after later pushes or comments.
- PRs whose existing review note covers the latest update.
- Rows beyond the concurrency limit for the current pass.

A run needs a saved review with its attempt receipt to count as complete. Failed, cancelled or completed runs without that artefact can retry automatically, up to three attempts. An explicit retry can start another attempt after that limit.

Preferences live in `notes/.config/auto-pr-review.json`. Per-machine attempt state lives in `~/.local/state/devhub/auto-pr-reviews.json`.

## API and MCP

| Action | Entry point |
| --- | --- |
| List assigned PRs across all repos | MCP `prs_list` includes `assigned` rows for assignees and review requests |
| Preview candidates | MCP `prs_auto_review`, or `POST /api/github/prs/auto-review` with `{ "dryRun": true }` |
| Start a review | MCP `prs_auto_review` with `confirm: true`, or the same route with `{ "dryRun": false, "limit": 1 }` |
| Review a specific PR | MCP `prs_auto_review` with its GitHub PR `url` and `confirm: true` |
| Check review progress | MCP `prs_review_status` reports queued, running, failed and ready reviews with run IDs and note paths |
| Read or save scheduling | `prs_auto_review_settings_get` / `prs_auto_review_settings_set`, or `GET` / `PUT /api/github/prs/auto-review/settings` |

An explicit URL bypasses the owned-repo and allowlist filters without changing the poller settings. It starts one review immediately; it is not a waiting queue. Drafts and previously reviewed PRs are still skipped. Omit `confirm` to preview first.

In **Work → PR reviews**, expand **Assigned to you** to see PRs across all repositories, including ones you do not own. **Queue review** starts a background review; once its note is saved, the PR appears in **Ready for you**. Failed reviews can be retried. MCP reports the same saved-note readiness through `prs_review_status`.

The scheduler defaults to weekdays, 09:00–18:00 Europe/London, with a 15-minute interval. Saved preferences override the enable/always environment defaults. Repo allowlists, hours and concurrency settings are listed in [Environment variables](../reference/environment-variables.md#auto-pr-review).
