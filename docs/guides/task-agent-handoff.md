---
title: Task agent handoff
description: Durable task↔agent-run records and markdown handoffs for Implement and Resume with Agent.
order: 3
icon: Bot
tags: [workflow, agents, tasks]
related:
  - reference/api-routes
  - architecture/mcp-server
  - guides/auto-pr-review
  - guides/agents
  - guides/plan-loop
---

# Task agent handoff

Durable link between a DevHub task and one or more agent runs, plus markdown a later session reads before continuing.

## Why

`Implement with Agent…` can pause mid-task (EOD, blocked, abandon). Chat scrollback is not a contract. The sidecar stores run ids/status and a **handoff** the `devhub-implement-task` skill writes before stopping and reads first on resume.

## Storage

- `notes/.config/task-agent-runs/<taskId>.json` — `{ version, taskId, handoff, handoffUpdatedAt?, runs[] }`
- `notes/.config/task-agent-runs/_index.json` — `runId → taskId` for status sync when `/api/agent/runs` updates

Run fields: `runId`, `status` (`queued` | `running` | `paused` | `done` | `failed` | `abandoned`), `provider?`, `startedAt` / `updatedAt`, optional `prUrl` / `branch` / `cwd` / `sessionId` / `terminalSessionId`.

PR watcher fields (see [Plan loop](plan-loop.md)): `prState` (`open` | `merged` | `closed`), `prCheckedAt`, `prSeenAt`, `attention` (`{ kind: ci-failing | changes-requested | new-comments, summary, detectedAt, key }`), `attentionHandled`.

`updatedAt` only moves when a record actually changes — reading a finished run must not make it the task's "latest".

**Identity.** A task keeps one id. Import collapses older day-file copies onto the earliest id and rewrites agent-run sidecars onto that id, so Running / Resume / PR state stays attached. `legacyIds` on the item still resolve.

**Task notes.** `notePath` identifies the companion plan. For older tasks without that field, readers try the view date, then `rolledFromId` / `rolledFromDate`, then `startDate` and each legacy id, and prefer a file that exists. Older notes stay as previous notes. No bulk rewrite of historical notes is required.

**Legacy links.** An old UUID resolves to the surviving item, including prerequisite checks and live checkboxes embedded in notes. `GET /api/tasks?taskId=<id>` returns that item.

## Automatic handoff snapshot

When a task-linked run ends — CLI exit, `agent_interactive_finish`, cancel, or a closed tab — DevHub appends one entry per run:

```markdown
### Run run-mu43p05l-1ca8a3ee — failed (exit 1) · 2026-09-17 10:02 UTC
- CLI: claude
- Branch: `feat/x` at abc1234 Add x
- Changes vs origin/main: 3 files changed, 20 insertions(+)
- Uncommitted: 2 file(s) — inspect before continuing
- Continue with CLI session `433c5245-…`
```

It also stores `branch` and `cwd` on the run as context for resuming work. These do not link a PR: the agent must explicitly record its `prUrl` through `tasks_agent_runs`. Clearing or changing that URL clears the old PR state and alerts. Agent-written notes stay above; the snapshot only appends.

## Interactive leftover

Implement, Resume and Write plan now dispatch through Paseo (`POST /api/agent/runs`), not a docked CLI. `POST /api/agent/runs/interactive` still exists for wrap fragments around a shell CLI (`--interactive-start` / `--interactive-finish`); the current UI does not call it.

Cancelling a run from **Agents → Chats** stops the Paseo agent. For direct dispatches, isolated worktrees are the default unless the launch set `worktree: false` (planning runs do).

## Where Auto works

Auto works in the repo's own checkout, one task at a time. Worktrees are opt-in.

- **One writer per checkout.** DevHub doesn't know which files another run will touch, so a task queues ("another agent is working in this checkout") while another agent run is working there. Batch tasks queue the same way and run one after another.
- **Planning and local-only work** use the checkout as it is. Before a local-only Build, DevHub fast-forwards it to latest main if it is already on main and the fast-forward is clean.
- **PR tasks and batch tasks get their own branch.** Build starts only from a clean checkout on the default branch. Files the app syncs itself (`notes/`, `tasks/`) don't count as dirty. DevHub fast-forwards main, then creates or switches to `devhub/task-<jira-key or id>` from latest main. Batch tasks branch from the base their plan was approved against. Retries and Resume switch back to the same branch.
- **A dirty checkout waits, untouched.** Someone else's uncommitted edits, another branch or a merge/rebase in progress means "Waiting for a clean checkout on main". This is a queue wait, not Needs you, and it retries on its own. DevHub never stashes, resets, commits or cleans to make room.
- **Handing the checkout back.** When the PR is opened or the run stops or fails, DevHub commits and pushes as before, then switches back to main and fast-forwards. The task branch stays for the PR. If it can't switch back (uncommitted changes, an operation in progress), it never forces: the checkout stays on the task branch and the task's error says why.
- **Opt in to isolation.** Choose an isolated worktree in the launch options to run a task in its own worktree. Tasks started in a worktree before this change keep it. `agent_dispatch` uses the checkout unless asked for a worktree (`DEVHUB_AGENT_DEFAULT_WORKTREE=1` restores the old default).
- **Worktree cleanup.** When a task in a DevHub-created worktree finishes, fails, stops or is closed (or its batch closes it out or is cancelled), DevHub runs `git worktree remove` + prune, which removes its ignored build directories with it. This happens only when the work is committed and pushed, or merged. Otherwise the worktree is kept and the task says why. A cheap sweep shortly after core starts retries this and removes empty worktree roots. Dirty trees are never force-removed. Branches are always kept.

## Review on Auto

On Auto and in batches, the review step runs on the review model and fixes what it finds in the same run. Nothing goes back to the implementing model.

- **Where it fixes.** In the task's own checkout and branch, where the implementer worked. On a PR task it commits its fixes and pushes to the same branch, so the open PR updates. Local-only and batch tasks keep the fixes uncommitted; in a batch the host commits at publication.
- **Verdicts.** Pass (nothing to change), pass after fixes (the review note and task log list what changed), or fail for findings it can't fix because they need you or fall outside the task. A fail stops at **Needs you** with those findings. **Retry** runs the review again.
- **QA waits for the review**, because the review can change the code. A Jev QA failure still goes to a bounded implementer fix round, then back through review.
- **The reviewer checks its own fixes.** Nobody independently re-reviews them. In a batch, DevHub reruns the required checks on the fixed code before the item can reach Ready for PR, and a failing check stops at Needs you.

See [Batch orchestration](batch-orchestration.md).

## UI

- **Implement with Agent…** (ready tasks only) opens the Agents handoff sheet, starts a Paseo agent, registers the run on **Agents → Chats**, and links it to the task. "Default" is the Agents default assistant (usually Cursor).
- The dialog stays on the page; the toast has **View activity**.
- Task row **chip**, most urgent first: Running · CI failing / Changes requested / New PR comments (opens Fix PR) · PR merged · PR closed · PR open · Paused · Continue / Ready to resume · Draft. PR chips open the pull request; the rest open `/agents?run=<id>`.
- **Resume with Agent…** when the latest run is `paused`, `abandoned` or `failed`; **Continue with Agent…** when it is `done` with a CLI session; **Fix PR with Agent…** when the PR needs attention. Picking the prior CLI continues its session; the banner says which will happen.
- Task rows share one poll of `GET /api/tasks/agent-runs/summary` (15s) instead of one request per row.
- The model field remembers the last model per stage (planning vs implementing) and CLI.

## Webpage output

Select **Output notes as a webpage** in the task's Plan / Implement with Agent sheet or Start on auto dialog. Notes remains the default. The choice applies to the detailed report; the summary, plan steps, acceptance criteria, questions, status and verification records stay in the task note so the workflow can still read them. Existing note content is preserved.

The agent builds a single HTML file with embedded CSS and JavaScript, references, expandable evidence and useful interactive comparisons. It checks the page at desktop and mobile widths before publishing. The launch instructions ask it to record its approach and checks in the report for reuse; they do not create a skill automatically.

At publication, DevHub saves the HTML under `notes/task-notes/assets/webpages/<profile>/<taskId>/<requestId>.html`, adds a report link to the task note's header and opens the report in the system browser. The returned download URL saves the same portable file. DevHub must be running to use the saved browser link; a downloaded file opens independently. A browser-open failure keeps the report and note link and returns the error to the agent.

Auto saves `outputFormat: "webpage"` in its launch options for later planning / implementation attempts. Batches save it with their approved settings; see [Batch orchestration](batch-orchestration.md). Review and QA receipts keep their structured formats. A new auto cycle defaults to Notes unless webpage output is selected again.

Agents publish finished output with authenticated `POST /api/tasks/webpage?taskProfile=<profile>` and JSON `{ requestId, taskId, date, title, html }`. Generate a UUID once for each report and reuse the exact payload on retry. The endpoint accepts complete HTML up to 2 MB. Replaying the same request does not overwrite the report or open another tab; different bytes need a new request ID. Concurrent note changes return a conflict for retry rather than overwriting someone else's work.

The report URL carries its original profile and an unguessable report ID, so it keeps working after a profile switch. Treat that URL as private. Served reports use an opaque sandbox origin, with inline scripts and styles allowed for interaction and network requests blocked. Downloaded HTML runs under the browser's normal local-file rules; only publish content intended for the report.

## HTTP

```bash
# List
curl -sS -H "Origin: http://127.0.0.1:1400" \
  'http://127.0.0.1:1400/api/tasks/agent-runs?taskId=<TASK_UUID>'

# Link / update a run
curl -sS -X POST -H "Origin: http://127.0.0.1:1400" -H 'content-type: application/json' \
  http://127.0.0.1:1400/api/tasks/agent-runs \
  -d '{"taskId":"<TASK_UUID>","runId":"run-…","status":"running","provider":"claude"}'

# Read / write handoff
curl -sS -H "Origin: http://127.0.0.1:1400" \
  'http://127.0.0.1:1400/api/tasks/agent-runs/handoff?taskId=<TASK_UUID>'
curl -sS -X PUT -H "Origin: http://127.0.0.1:1400" -H 'content-type: application/json' \
  http://127.0.0.1:1400/api/tasks/agent-runs/handoff \
  -d '{"taskId":"<TASK_UUID>","handoff":"## Handoff\n…","mode":"replace"}'

# Resume headlessly (MCP/API). 409 while a run is active; continues the session when
# the provider matches and supports resume; otherwise a new run quoting the handoff.
curl -sS -X POST -H "Origin: http://127.0.0.1:1400" -H 'content-type: application/json' \
  http://127.0.0.1:1400/api/tasks/agent-runs/resume \
  -d '{"taskId":"<TASK_UUID>","date":"YYYY-MM-DD","origin":"http://127.0.0.1:1400"}'
```

When `DEVHUB_API_SECRET` is set, also send `X-DevHub-Secret`.

## MCP

- `tasks_agent_runs` — list (`taskId` only) or upsert (`taskId` + `runId` + fields)
- `tasks_agent_handoff_get` / `tasks_agent_handoff_set`
- `tasks_agent_resume` — same behaviour as the UI Resume action (`POST /api/tasks/agent-runs/resume`)
- `tasks_agent_plan` — a plan-only run, same as the UI's Write plan with agent (`POST /api/tasks/agent-runs/plan`): one read-only `plan` run that writes Plan / Acceptance / Open questions into the task note and stops. It never starts auto mode or implements
- `tasks_implement_review_settings_get` / `tasks_implement_review_settings_set` — which assistant reviews a finished implementation
- `tasks_implement_review` — start that reviewer on an implementation checkout (see [Review with another assistant](#review-with-another-assistant))

Manual compose (when you need finer control): `tasks_agent_handoff_get` → `agent_followup` (or `agent_dispatch`) → `tasks_agent_runs` upsert.

## Skill

`skills/shared/devhub-implement-task` §0.5 documents the contract.

## Review with another assistant

Before an implementing agent asks to commit, it reviews its own diff with the `pr-explain-review` skill and saves the result as a note. By default the agent that wrote the code does that review. You can assign a different assistant and model instead, say Codex reviewing Claude's work.

**Assign it** in the **Implement with Agent…** sheet: **Review with** and **Review model**, under the agent and model you're implementing with. The choice is saved to `notes/.config/implement-review.json` and applies to every implement run that starts afterwards, until you change it. **Same agent (default)** switches it back off. Over MCP it's `tasks_implement_review_settings_get` / `_set`, and `PUT /api/tasks/implement/review-settings` over HTTP.

**What happens.** The plan payload the implementing agent reads first carries `reviewer` (`{ provider, model }`, or `null`). When it's set, the skill's review step calls `tasks_implement_review` instead of reviewing itself:

1. DevHub starts the assigned assistant on the same checkout, read-only, with a fixed prompt: run `pr-explain-review` in local pre-PR mode and save the review at `pr-reviews/<repo>-<branch>`.
2. The implementing agent waits, reads the note, and checks the working tree didn't change.
3. It fixes every must-fix finding, reruns the checks, and records what it did in a `## Resolution` section of the same note.
4. The review note opens in Cursor beside the worktree, and the agent asks before it commits, as always.

This assigned reviewer stays read-only. Auto and batch reviews fix their own findings instead (see [Review on Auto](#review-on-auto)).

**Limits to know about**

- **Read-only is an instruction, not a sandbox.** Reviewers run in the harness's full-auto mode like every other run. The implementing agent compares `git status` before and after and stops if the tree moved.
- **Bounded delegation.** `DEVHUB_AGENT_MAX_DEPTH` defaults to `2`, so a dispatched coordinator can start a specialist, but that specialist can't dispatch another regular agent. The assigned reviewer keeps its separate exception and guard against review-on-review calls. The exception lives in the review route, not in `agent_dispatch`. A specialist at depth `2` needs the host or coordinator to request its review. An explicit limit of `1` still prevents ordinary delegation from dispatched agents.
- **It doesn't block.** If the reviewer can't start (provider not ready, Paseo down), the implementing agent says so, reviews its own diff, and notes that the assigned reviewer didn't run.
- **The review run isn't linked to the task.** The task chip and Resume follow the implementation run. Find the reviewer on **Agents → Chats**.

HTTP: `POST /api/tasks/implement/review` with `{ taskId, date, cwd, notePath, branch?, base? }`. See [API routes](../reference/api-routes.md).

## Implement ready

Optional light checklist before **Implement with Agent…** is a good idea — **warn by default**, hard-block only when flipped.

Checks:

1. **Acceptance / plan** — Jira description has content, **or** the task note has a `## Plan` / `## Acceptance` section with real body text (scaffold `- ` alone does not count).
2. **Open questions** — no unchecked lines under `## Open questions` in the task note (`- [x]` counts as answered).
3. **Repo** — at least one `kind: "repo"` link (or a hub checkout when links are empty). Several links stay on the task; **Add repo** is additive. If more than one is linked, pick which checkout to start in (`selectedRepoId`) — the others are not dropped.
4. **Prerequisites** — no open linked task (outbound or inbound) tagged `#prerequisite`, `#prereq`, or `#blocker`.

```bash
curl -sS -H "Origin: http://127.0.0.1:1400" \
  'http://127.0.0.1:1400/api/tasks/implement/ready?taskId=<TASK_UUID>&date=YYYY-MM-DD'
```

Response includes `items[]` (`ok`, `label`, `detail`, optional `fixHref` / `fixLabel`), plus `ok` / `warn` / `blocked` / `hardBlock` / `selectedRepoId`.

Hard-block sources (first match wins for the request):

- Query `hardBlock=1`
- UI checkbox (localStorage `devhub:implement-ready-hard-block`)
- Vault prefs `notes/.config/implement-ready.json` → `{ "version": 1, "prefs": { "hardBlock": true } }`

MCP: `tasks_implement_ready` (`taskId`, optional `date`, `selectedRepoId`, `hubRepoId`, `hardBlock`).
