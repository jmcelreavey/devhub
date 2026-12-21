---
title: Agents (Paseo)
description: Run DevHub's coding agents in the managed Paseo daemon — setup, ownership, phone access, AI usage and limitations.
order: 4
icon: Bot
tags: [agents, paseo, mcp]
related:
  - guides/agents
  - guides/scheduled-jobs
  - reference/environment-variables
---

# Agents (Paseo)

Paseo is DevHub's agent runtime. Older run records remain on disk; continue old tasks by starting a Paseo conversation with their saved handoff.

[Paseo](https://github.com/getpaseo/paseo) is a local daemon that runs Claude Code, Codex and OpenCode natively and other agents (Cursor, Copilot) over ACP, with its own web UI, mobile app and TypeScript SDK.

## Setup

Set **Agents password** in DevHub Setup (`DEVHUB_PASEO_PASSWORD`) before running the installer:

```bash
npm run agents:install
```

Or **Agents → Connection → Set up Paseo**. Works on **macOS** (launchd) and **Linux, including WSL2** (a `systemd --user` service, `devhub-paseo.service`; in WSL enable `systemd=true` in `/etc/wsl.conf`). The installer:

- installs the pinned `@getpaseo/cli` (`scripts/paseo-release.json`) with npm into `~/.local/share/devhub/paseo`
- registers the `devhub.paseo.daemon` launch agent (macOS) or `devhub-paseo.service` (Linux) on `127.0.0.1:6767`, in the **foreground** — a detached daemon breaks Cursor's ACP agent ("Failed to initialize session services")
- sets the daemon password from the **Agents password** in Setup (`DEVHUB_PASEO_PASSWORD`; the legacy `OPENCHAMBER_UI_PASSWORD` still works), stored as a bcrypt hash, turns voice off (it otherwise downloads ~1 GB of speech models) and registers Cursor as an ACP provider when `cursor-agent` is installed
- keeps your other `config.json` edits, your default agent and your phone-access choice across reinstalls

The first time you open **Chats**, Paseo's web UI asks for a connection once: **Direct connection**, host `localhost`, port `6767`, the same password.

**Already running your own Paseo on 6767?** The installer refuses to start over it. A daemon older than 0.8 has no web UI, so **Chats** shows `Cannot GET /`. Stop yours first (`systemctl --user disable --now paseo` on Linux), then run setup. The managed daemon has its own home (`~/.local/share/devhub/paseo/home`), so chats from `~/.paseo` stay on disk but do not appear in it.

## Who owns what

| DevHub | Paseo |
| --- | --- |
| Dispatch rules: budget, depth, request claims, allowed roots | Harness processes, sessions, streaming |
| Run worktrees (`devhub/agent/…` branches, `agent_diff` baseline) | Chat UI, session import, agent handoff |
| Durable run records, task links, PR review results | Permission modes per harness |
| Scheduled jobs (catch up after sleep, wake the Mac, approval gate) | Its own schedules for chats you start in Paseo |
| DevHub MCP (`devhub`) passed to each run | The user's own MCP config, loaded by each harness |

Each run is created with the harness's full-auto mode (`bypassPermissions` for Claude, `agent` plus auto-confirm for Cursor, `build` for OpenCode) and labelled `devhubRunId`. Results, token counts and cost come back from Paseo's timeline; cost is reported for Claude, not Cursor.

Task chips and **Open chat** go straight to the run's chat through `/api/paseo/open?run=<id>`.

Resuming a task whose Paseo chat was archived restores its saved conversation before applying the selected model settings and sending the follow-up. A missing saved session or a failed restore stops before any prompt is submitted.

## Connection tab

Shows daemon health, which agents are ready (and why not), the default agent for background work, and **Phone access**: **Pair a phone** enables Paseo's end-to-end-encrypted relay and shows a pairing QR. The pairing link controls your *agents* — treat it like a password. **Turn off phone access** disables the relay and restarts the daemon. **Restart** waits for running chats; **Force restart** skips that guard, stops those chats mid-turn and is the escape hatch for a wedged daemon.

That Paseo relay is not the dashboard listener. To open DevHub itself on a phone, use **Settings → Status → Phone access** (home Wi-Fi or Tailscale). See [Setup — Local access](../getting-started/setup.md#local-access).

## Not replaced on purpose

- **Scheduled jobs** stay in DevHub: Paseo schedules don't document catch-up after sleep, waking the Mac, scripts, or an approval step.
- **`agent_dispatch` / `agent_race`** stay: they apply DevHub's budget and depth limits and link runs to tasks. Paseo's own agent tools default to off (`injectIntoAgents: false`); enabling them in Paseo Settings allows native orchestration outside DevHub's dispatch limits.
- **Run worktrees** stay DevHub's: Jira-keyed branches and the `agent_diff` baseline depend on them. Finished ones (merged PR or a stopped run) are listed on **PRs → Worktrees** (`/prs?tab=cleanup`).
- **Review MCP set** is smaller on purpose: review and auto-review attach only `devhub` and `lean-ctx`, so Cursor's tool cap does not drop Jira. Other launches attach every enabled non-builtin server.

## Known gaps

- **Claude model list.** Paseo ships its own hardcoded list of Claude models (`model-manifest.js`), so a model released after the pinned Paseo version is missing from its picker even when your Claude Code CLI supports it. The installer currently pins `@getpaseo/cli` **0.15.4** (`scripts/paseo-release.json`, matching `@getpaseo/client` in `apps/ui/package.json` and `apps/core/package.json`). When a new model is absent, bump those together, then **Agents → Connection → Update**. (Models named in `~/.claude/settings.json` are also merged in, but that changes what `sonnet`/`opus` mean in every Claude Code session.)

- Agent availability depends on the installed CLI and its authentication. Initializing or failed providers are not selectable. A provider catalog check is not an end-to-end model request; launch failures appear on the task and in Paseo.
- Daemon calls (including cancel) go through `@getpaseo/client` and its internal `DaemonClient`. The Vite dashboard does not bundle those packages.
- A failed update keeps the installed version.

## Chats and setup

Paseo owns chat history, providers and plugins. DevHub has Chats, Usage and Connection tabs; old Activity links open Chats. Usage reads this machine's sign-ins independently of Paseo — see [AI usage](#ai-usage). The Agents sidebar does not count historical DevHub runs as unread chats. A missing or pre-migration chat leaves Paseo available with a Back to chats action. Historical run records stay on disk for task results and automation.

DevHub leaves finished plan, implementation and review chats in Paseo. It does not archive chats or workspaces automatically, including when a worktree is removed. Idle chats can keep their provider processes running.

Providers and plugins can be added from Paseo Settings inside Chats. Reinstalling or updating keeps those settings. Codex can be discovered from either the CLI PATH or the Codex/ChatGPT macOS app bundle.

DevHub-launched Cursor and Copilot chats enable Paseo's persisted Auto Accept feature. In chats started directly in Paseo, choose Auto Accept for ACP providers, Full Access for Codex, or Bypass for Claude; Paseo remembers the provider preferences. These choices apply to tool approval, not questions that need an answer from you.

Shared skills and specialist agents use the existing native-tool sync. Persona sync also maintains a marked block in Paseo's host system prompt, including the shared skill and agent locations, and preserves instructions written outside that block. This covers custom providers as well as the built-in harnesses.

## Updates

Agents → Connection checks the latest npm release when opened and hourly while open. It offers an update only after the release is at least 24 hours old, matching the default age policy in Safe-Chain 1.1.10. Missing or invalid publish times prevent an update. This is an age check, not a malware scan or a check of custom Safe-Chain settings; the installer invokes npm directly. Updates install the version shown, wait for active chats to finish, and keep chat data, providers, plugins and personal settings.

The primary DevHub process also checks supported agent CLIs daily. It updates native Claude, Cursor and OpenCode installations with their own updater and npm-installed Claude, OpenCode, Copilot, Codex and Gemini through Safe-Chain. CLI updates run whether or not chats are active. Native installs keep the running binary; an npm reinstall can interrupt a chat that's mid-run on that CLI. Codex from the ChatGPT app follows the app's updates. Updates to other installation methods remain with their package manager. The managed Paseo daemon itself waits until chats are idle before installing. Set `DEVHUB_AGENT_AUTO_UPDATE=0` to disable DevHub's agent CLI updater; results are written to the scheduler log.

## AI usage

**Agents → Usage** (`/agents?view=usage`) shows plan allowances and API credits from this machine. Providers you don't use need no setup: a missing sign-in is omitted or shows a command, and one slow vendor does not blank the others.

| Provider | Where credentials come from | What the card shows |
| --- | --- | --- |
| Claude | Claude Code OAuth: macOS Keychain `Claude Code-credentials`, else `~/.claude/.credentials.json`. API-only: `ANTHROPIC_API_KEY` or OpenCode's saved Anthropic key | Subscription meters (5-hour session, weekly all/Opus/Sonnet). Extra usage when that top-up is on. API key shows no meters — costs appear on tasks |
| Codex | Local logs under `CODEX_HOME` (`~/.codex/sessions` and `archived_sessions`) | ChatGPT sign-in: allowance last reported in those logs. API: estimate at list prices; `OPENAI_ADMIN_KEY` (organisation admin with `api.usage.read`) adds billed spend. Project keys cannot read costs |
| Cursor | Desktop `state.vscdb`. On WSL, Windows `%APPDATA%`, not the WSL agent CLI | Plan meters. Encrypted tokens unlock only on macOS (`Cursor Safe Storage` Keychain) |
| GitHub Copilot | `gh auth token` | Premium / chat / completions. Hidden when unsigned, 403/404, or on the free plan |
| OpenCode Go | `OPENCODE_GO_API_KEY`, `OPENCODE_API_KEY`, or OpenCode's credential store | 5-hour, weekly and monthly allowance |
| Experiential Labs | `EXPLABS_API_KEY`, or `~/.config/devhub/secrets/experiential_paseo_api_key` / `experiential_api_key` | Remaining organisation credits |
| OpenRouter | `OPENROUTER_API_KEY` or OpenCode. Credits need a management key | Remaining credits and spend. Hidden when remaining credits are zero |
| Vercel AI Gateway | `AI_GATEWAY_API_KEY`, or macOS Keychain `devhub.vercel-ai-gateway` | Remaining team credits. Requests that use your own provider key may be billed by that provider |
| z.ai | `ZAI_API_KEY` or OpenCode (`zai-coding-plan`, `zai`, `zhipuai-coding-plan`) | Plan meters from z.ai's quota endpoint (undocumented; parse defensively) |

`GET /api/agent-usage` is a sensitive read (`requireDashboardAuth`). Fresh cards cache for **five minutes**; a failed load retries after **30 seconds**. Uncached providers wait at most **one second**, then the page shows Loading until they settle. `?refresh=all` or `?refresh=<id>` bypasses the cache (the Refresh usage button uses a 60-second timeout). Disk cache: `DEVHUB_AGENT_USAGE_CACHE` or `~/.cache/devhub/agent-usage.json` (errors and in-flight loads are not persisted). Codex session tallies: `DEVHUB_CODEX_TALLY_CACHE` or `~/.cache/devhub/codex-rollout-tallies.json`. Unknown Codex model prices fill in from [models.dev](https://models.dev) (24-hour cache).

**Usage by task** is collapsed by default. It reads `GET /api/paseo/plugins?view=usage` for the selected local day (and the ISO week). Turns count on the day they finish. Subscription cards show as Subscription; API cards show reported or estimated USD. Tokens appear when the harness reports them.

DevHub does not refresh Claude Code's OAuth token — that would rotate it out from under the CLI. An expired sign-in needs `claude auth login` in DevHub's terminal (inside WSL on Windows). Codex billed spend can lag by a few hours; the local estimate covers the gap. Claude and z.ai usage endpoints are unofficial and can change shape.

See [Environment variables — External commands and usage](../reference/environment-variables.md#external-commands-and-usage).

## Troubleshooting

| Symptom | Check |
| --- | --- |
| Agents or Status says the daemon is down | **Agents → Connection → Restart**. If that fails, `launchctl print gui/$(id -u)/devhub.paseo.daemon` and the log at `~/.local/share/devhub/paseo/devhub.paseo.daemon.log`. Re-running `npm run agents:install` is safe. |
| Cursor chats fail with "Failed to initialize session services" | The daemon was started detached. Reinstall with `npm run agents:install` so launchd runs it in the foreground. |
| Chats keeps asking for a connection | Use **Direct connection**, host `localhost`, port `6767`, and the Agents password from Setup (`DEVHUB_PASEO_PASSWORD`). Chats only auto-connects when DevHub is opened on this Mac. |
| A provider is missing or greyed out | The CLI isn't installed or signed in. Fix it in a terminal (`claude`, `codex`, `cursor-agent`, `opencode`), then refresh Connection. |
| A task run is stuck on "running" | Open the chat from the task chip. Paseo owns the session; DevHub reconciles the record from its timeline. |
| Usage card missing or "Not available" | That provider isn't signed in here. Follow the command on the card, or ignore it if you don't use that CLI. Copilot's free plan is omitted on purpose. |
| Cursor usage fails on Linux / WSL | Encrypted desktop tokens unlock on macOS only. WSL reads the Windows Cursor database, not a WSL `cursor-agent` login. |
| Codex spend is an estimate | Set `OPENAI_ADMIN_KEY` to an organisation admin key. ChatGPT-signed Codex shows allowance, not USD. |
