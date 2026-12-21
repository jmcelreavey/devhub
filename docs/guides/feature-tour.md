---
title: Feature tour
description: Find the DevHub workflow you need and the guide that explains it.
order: 0
icon: LayoutDashboard
tags: [overview]
related:
  - guides/plan-loop
  - guides/library
  - guides/paseo-agents
  - architecture/overview
---

# Feature tour

DevHub brings your work queue, local repos, notes and coding agents together. Start with the workflow you need; each guide has the setup and detail.

## Work and agents

| You want to… | Start here |
| --- | --- |
| Turn an idea or ticket into a plan and follow it to a PR | [Plan loop](plan-loop.md) |
| Implement a task or resume an earlier run | [Task agent handoff](task-agent-handoff.md) |
| Keep checks, independent reviews and publication decisions tied to the code | [Task checks and reviews](task-checks-and-reviews.md) |
| Run several prepared tasks in isolated checkouts | [Batch orchestration](batch-orchestration.md) |
| Set up coding chats and Paseo's phone relay | [Agents (Paseo)](paseo-agents.md) |
| Check plan allowances and API credits | [Agents (Paseo) — AI usage](paseo-agents.md#ai-usage) |
| Open the dashboard on a phone (home Wi-Fi or Tailscale) | [Setup — Local access](../getting-started/setup.md#local-access) |
| Review incoming PRs automatically | [Auto agent-review](auto-pr-review.md) |
| Merge an approved PR from Work or Storyboard | [GitHub — Merge](../integrations/github.md#merge) |
| Review skill edits a run proposed | [Skills — Skill proposals](skills.md#skill-proposals) |
| Investigate failing CI | [Pipeline investigate](pipeline-investigate.md) |
| Generate a standup | [Standup](standup.md) |
| Run work on a schedule | [Scheduled jobs](scheduled-jobs.md) |

Agents need an available assistant and its credentials. Review the selected checkout and requested action before starting a run. Task workflows retain evidence and publication decisions; the [workflow guide](task-checks-and-reviews.md) explains what becomes stale when code changes.

## Library and repos

| You want to… | Start here |
| --- | --- |
| Find, edit or create notes, docs and diagrams | [Library](library.md) |
| Search pasted screenshots by visible text | [Library — Screenshots](library.md#screenshots) |
| Share a page or patch | [Sharing](sharing.md) |
| Understand note storage, links and checklists | [Notes and vaults](../architecture/notes-system.md) |
| Search earlier work and decisions | [Recall](../architecture/recall.md) |
| Get oriented in a repo or run a DX audit | [Repo learning](repo-learning.md) |
| Track repos you're responsible for | [Repo ownership](repo-ownership.md) |
| Learn conventions from review feedback | [Repo conventions](repo-conventions.md) |
| Inspect every clone in the Git hub, stage changes or manage history, branches and worktrees | [Git hub](../architecture/dashboard.md#git-hub-git) and [GitHub and the git client](../integrations/github.md) |
| Discuss a code selection with an assistant | [Editor and selection chat](editor.md) |
| Query PostgreSQL, MongoDB or SQLite | [Database client](../architecture/database-client.md) |

The command palette (**⌘P**, or **Ctrl+P** on Windows and Linux) finds destinations and common actions. See [Command palette](command-palette.md).

## Make it yours

Shared [skills](skills.md), [agent definitions](agents.md) and [persona](../architecture/persona-system.md) sync into supported AI tools. The Skills guide also covers training `my-voice` from your own writing. Use [vendored skills](vendored-skills.md) for reviewed third-party workflows.

[Setup](../getting-started/setup.md) connects optional integrations. [Themes](theming.md) control appearance; [task profiles](task-profiles.md) separate home and work queues. The [terminal guide](terminal-and-agent-cli.md) covers docked commands and one-shot AI providers.

[Plugins](../architecture/plugins.md) add team-specific features. DevHub runtime plugins and [Paseo plugins](../reference/paseo-plugins.md) have separate runtimes and management screens.

For a source checkout, see [Installation](../getting-started/installation.md). For the installed app, see [Desktop app](../getting-started/desktop-app.md) and [Recovery](desktop-recovery.md).
