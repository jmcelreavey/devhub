---
title: Dashboard
description: The Vite UI, core HTTP server, navigation and local workflow boundaries.
order: 2
icon: LayoutDashboard
tags: [architecture, ui]
related:
  - architecture/overview
  - architecture/notes-system
  - reference/api-routes
  - reference/ui-vocabulary
  - guides/feature-tour
---

# Dashboard

The dashboard is a React app built with Vite. It calls the Node core server for file access, commands and integrations. The Tauri shell starts and displays this runtime when DevHub is installed as a desktop app.

## Code boundaries

| Location | Owns |
| --- | --- |
| `apps/ui/src/routes.tsx` and `src/routes/` | React Router route composition |
| `apps/ui/components/` | UI components and feature screens |
| `apps/ui/lib/` | Browser hooks, navigation and UI helpers |
| `apps/core/src/http/routes/` | HTTP handlers |
| `apps/core/src/domains/` and `src/lib/` | Storage, workflows and server-side operations |
| `packages/shared/` | Shared contracts and helpers |

Some screens remain under `apps/ui/app/`; that folder is no longer a Next.js router.

`scripts/dev.mjs` supervises core, Vite and the terminal peer. In development, Vite serves the UI and proxies `/api` to core on an internal loopback port. In production, core serves the built UI. See [Installation](../getting-started/installation.md#run-the-dashboard).

## Navigation and state

`packages/shared/ui-lib/navigation/nav.ts` supplies navigation and destination metadata. Sidebar groups, section tabs and the command palette reuse it. Enabled plugins can contribute reviewed destinations.

**Work** is the home screen. **Library** groups Notes, Docs, Diagrams, Live links and Radar; **Search** is the broader discovery entry. Settings groups operational status and configuration. Some destinations are available through **⌘P** rather than a sidebar row. See [Feature tour](../guides/feature-tour.md).

Core contributes six sidebar rows: **Work**, **Repos**, **Git**, **Library**, **Search** and **Settings**. PRs, Calendar and Storyboard keep their URLs under Work. Agents and Databases remain available through **⌘P**; enabled plugins can add Tools destinations.

Remote data uses existing fetch hooks, including SWR-backed `useLive`. Keep persistent content in the core stores, small display preferences in browser storage, and transient UI state in the component that owns it. Use the existing event and refresh mechanisms when a mutation changes another panel.

## Tasks

[Tasks](tasks.md) are individual JSON files, projected onto the dates they were active. Open tasks remain visible today without being copied between day files. History retains completed and abandoned work.

**Implement with Agent…** opens a launch sheet for the selected assistant and checkout. Task runs, handoffs, checks and publication decisions have their own records. Follow [Plan loop](../guides/plan-loop.md), [Task agent handoff](../guides/task-agent-handoff.md) and [Task checks and reviews](../guides/task-checks-and-reviews.md).

### Focus timer

Starting a task timer stops the previous timer in that task directory. Elapsed time is saved on the task; the running start is machine-local under `tasks/.local/`, or the profile's equivalent. Completing, abandoning or deleting the task settles the timer.

## Weekly review

Open **Work → History → Weekly review**, or find it in **⌘P**. The page at `/review` summarises the seven calendar days ending on the selected date and highlights repeatedly slipped work.

This is separate from the [plan-loop retro](../guides/plan-loop.md#8-retro), which uses finished work to propose improvements to skills.

### Daily review reps

The review page also offers one AI-free PR review a day at `/review/rep`. Pick a PR, save your own findings, then optionally compare and grade against an agent review. Saving findings counts towards the streak; grading is optional.

Records live under `reps/YYYY-MM-DD.json`, overridden by `REPS_DIR`. They aren't included in scoped content sync. Commit them through Repo Git if you want them backed up.

## Cross-entity linking

Tasks, notes, PRs, tickets, calendar events and repos share entity references. Use the **Link** action and relations panels to connect them; don't invent feature-specific link formats. Storage and stable paths are in [Notes and vaults](notes-system.md#cross-entity-linking).

### Repo-aware links

`repo://my-service/src/auth.ts#L42` and `repo:my-service/README.md` open files in a known local repo through Cursor. Paths are validated. Line fragments are parsed but aren't passed to Cursor.

## Git hub (`/git`)

The **Git** sidebar row opens every local clone in a rail, filtered by needs attention, conflicts, changed, behind or unpushed. Its badge counts repos needing attention. The selected repo uses the same `RepoGitWorkspace` as the repo card.

`GET /api/git/overview` caches a lightweight `git status` per clone for **20 seconds**. A clone whose status timed out (8-second ceiling) is retried on a **five-minute** interval so one slow repo cannot stall the rail. `refresh=1` bypasses that cache. Git commands DevHub itself ran drop that clone's snapshot immediately. A browser snapshot keeps the rail visible during refreshes. External Git changes trigger refreshes, push/pull/fetch show live progress (elapsed seconds plus git's last line), and long diffs render in chunks of 1,200 lines (changed-file lists cap at 300 rows). Press **?** in the workspace for keyboard shortcuts.

Git mutations take a per-repo lock (`.git/devhub-mutation.lock`). Waiting is bounded at two minutes, then the request fails and points at `GET /api/status/exec`. A killed child settles within two seconds so it cannot pin the lock. A lease whose owner process is gone, or that is older than 15 minutes, is recovered automatically. SSH fetch/push uses `BatchMode` and a 10-second connect timeout instead of waiting for a host-key prompt.

## Capability Radar

**Library → Radar** combines capability scans with a personal technology radar. Scans find coverage and drift across repos; [acknowledgements](../guides/radar-acknowledgements.md) explain when a seen item resurfaces.

### Personal radar file

Edit `notes/radar/personal-radar.md` using `## Adopt`, `## Trial`, `## Assess` and `## Hold`, with bullet items below each. This strip is maintained by you, independently of scan results.

## Notifications

Notifications live only in the **top-bar bell** (desktop and phone chrome). There is no inbox page: `/notifications` and `/briefing` redirect to `/work`. The old urgent alert bar is gone; urgent items turn the badge red instead.

The popover lists items with open/dismiss, **Mark all seen** and an undoable **Dismiss all**. Per-source Show toggles (Pull requests, CI failing, Agent needs input, Plugins, Datadog on-call) and **Only PRs I own** control both the badge and the list (`PUT /api/notifications`). Plugin-trust prompts share the Plugins switch. Unavailable sources report degraded status.

Read and dismissal state applies to an item's current version, so changed content can surface again. State is profile-scoped in the local DevHub config directory. Meetings remain on Calendar.

## Status and content sync

The top-bar sync control and **Settings → Status** report Git and service state. Content sync commits and pushes its configured content paths; it needs a linked checkout. Read [Notes and vaults](notes-system.md#content-sync-workflow) before using it, and [Fork workflow](../contributing/fork-workflow.md) for private-mirror and public-core changes.

**Status → Phone access** is the dashboard listener for a phone (home Wi-Fi or Tailscale). It is not Paseo's agent relay. See [Setup — Local access](../getting-started/setup.md#local-access).

When a page hangs, inspect `GET /api/status/exec` or MCP `status_exec` first. They identify in-flight external commands. External operations must use `execExternal` in `apps/core/src/lib/exec-external.ts`, which enforces a timeout and records execution.

## Contributor checks

Use [UI vocabulary](../reference/ui-vocabulary.md) before adding components or styles. Check loading, empty, error and narrow-layout states in the rendered app, and respect [motion settings](../contributing/motion.md).

API authentication and request handling belong in core; see [API routes](../reference/api-routes.md). Runtime plugin features belong in their plugin repo and are loaded through the reviewed registry, rather than copied over core files.
