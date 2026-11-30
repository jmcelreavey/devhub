---
title: Setup
description: Configure paths, ports, and optional integrations from the /setup page instead of hand-editing env files.
order: 2
icon: Settings
tags: [setup]
related:
  - reference/environment-variables
  - getting-started/installation
  - integrations/github
---

# Setup

The setup page is the safest place to configure DevHub after installation.

Open `/setup` on the URL printed by your running dashboard. The installed app normally uses <http://localhost:1337/setup>; an unsupervised checkout, including WSL, normally uses <http://localhost:1437/setup>. Explicit port settings can differ.

## What Setup Controls

| Area            | Purpose                                                                     |
| --------------- | --------------------------------------------------------------------------- |
| Core paths      | Where DevHub stores notes and finds the repo                                |
| Agents password | Connect DevHub to the Paseo daemon                                         |
| Google Calendar | Optional calendar widget and calendar page                                  |
| Jira Cloud      | Optional ticket views and standup support                                   |
| Datadog         | Optional alert summaries and deep links                                     |
| GitHub          | Pull request and repo-related features via the GitHub CLI — **Sign in with GitHub** on this page, or `gh auth login` in a terminal |
| AI Provider     | Default CLI or HTTP API for in-app generation (`cursor-cli`, `chatgpt-cli`, `antigravity-cli`, `opencode`, `api`); coding runs choose a Paseo assistant separately |
| Infra           | Optional internal infrastructure helpers, when an infra plugin is installed |
| Notes AI        | Optional OpenAI-compatible BlockNote AI — **env vars only** (see below)     |

## GitHub sign-in

The GitHub step runs GitHub's **device flow** (the same protocol as `gh auth login --web`) so you do not have to leave `/setup`:

1. Click **Sign in with GitHub**.
2. Enter the shown code at the GitHub verification URL (DevHub can open it).
3. The step completes when GitHub approves. DevHub pipes the token into `gh auth login --with-token` and runs `gh auth setup-git`. The token is **never** returned to the browser and is **not** written to `.env.local`.

Pending device codes live in dashboard process memory (~15 minutes) and die on restart. Manual `gh auth login` still works — **Check connection** is the escape hatch. Optional override: `DEVHUB_GITHUB_OAUTH_CLIENT_ID` (defaults to the GitHub CLI's public OAuth app so `gh` accepts the token). See [GitHub](../integrations/github.md#recommended-setup).

## Core Settings

Most core settings are created automatically during install.

| Setting         | Meaning                                                      |
| --------------- | ------------------------------------------------------------ |
| Notes directory | Where BlockNote notes, diagrams, and learnings are stored    |
| Repo root       | The DevHub checkout used by scripts and sync actions         |
| Dashboard port  | The local port used by the web app                           |
| Bind host       | Dashboard listener address, localhost by default              |

## Local access

The packaged app and checkout dashboard bind to `127.0.0.1` by default. The dashboard has no user login; do not expose it to the public internet.

**Settings → Status → Phone access** opens the dashboard on a phone. That is separate from Paseo's **Agents → Connection → Pair a phone** relay (which only controls coding chats).

| Mode | What it does |
| --- | --- |
| **Enable on home Wi-Fi** | Binds DevHub to a usable LAN IPv4 on ports **1344** (app) and **1345** (Paseo proxy). Prefers `en0`. Refuses loopback, `0.0.0.0`, link-local and Tailscale/CGNAT (`100.64/10`). It never publishes Tailscale Serve. Pairing is **off** unless you tick **Require pairing on home Wi-Fi** — anyone on that network can open DevHub. The address can change if the Mac gets a new Wi-Fi IP. |
| **Enable via Tailscale** | Opt-in HTTPS on `*.ts.net:8443` (Paseo proxy `:9443`) through Tailscale Serve. Always requires a pairing code. Funnel is refused. The address stays stable; Tailscale must be running on the Mac and the phone. |

The Mac must be awake with DevHub running. Manage pairing from this computer (`GET`/`POST /api/status/mobile`); a phone cannot enable, disable or revoke access. MCP workers cannot manage it either. Config lives in `~/.local/state/devhub/phone-access.json`. Set `DEVHUB_PHONE_AUTOSTART=0` to skip resuming the listener on startup.

On iPhone, open the address in Safari, then Share → Add to Home Screen. On Android, use Install app or Add to Home screen.

If plugin management remains blocked after an old LAN *proxy* (not Phone access), stop leftover DevHub processes, remove `DEVHUB_LAN_PROXY_HOST` from the local environment file, and restart. That retired proxy is unrelated to home Wi-Fi phone access.

Mutating API routes accept a desktop session token, a strict same-origin `Origin` header or, when `DEVHUB_API_SECRET` is set, a matching `X-DevHub-Secret`. Put the same secret in MCP env for scripted access to dashboard-backed tools. Setting it doesn't disable same-origin access or add a user login. See [Environment Variables](../reference/environment-variables.md#core-variables).

## Optional Integrations

Integrations are optional. DevHub should still run without them.

If an integration is not configured, the related pages or widgets either hide themselves or show a setup prompt.

## Secrets

Secrets should live in local environment configuration or a secret manager. Do not commit real tokens to the repo.

The shared configuration files should use environment variable placeholders instead of raw secrets.

### AI Features (not on this page)

BlockNote's in-editor AI needs `AI_API_KEY` in `apps/ui/.env.local`. `AI_BASE_URL` and `AI_MODEL` select the HTTP provider and model; the defaults use z.ai. Copy the example lines from `apps/ui/.env.example` and see [Environment Variables](../reference/environment-variables.md#notes-and-repo-learning-ai-optional).

Repo Learning and other text generation follow the default provider and model under **Agents → Connection**. Choose **HTTP API** under **Setup → AI Provider** to use the HTTP settings instead. See [Agent CLI selection](../guides/terminal-and-agent-cli.md#agent-cli-selection).

## After Changing Setup

Some settings are picked up immediately. Changes to core paths may require restarting DevHub.

## Setup API

The `/setup` wizard reads and writes configuration through local API routes (same-origin on mutating calls):

| Route | Purpose |
| ----- | ------- |
| `GET /api/setup/status` | Drives nav item visibility, integration toggles, and peer-service gates. Returns booleans for each integration plus `*Vars` previews (key presence, not secret values). |
| `POST /api/setup/save` | Persists core paths, the Agents password, and integration credentials to `DEVHUB_ENV_FILE` (`apps/ui/.env.local` in a checkout, `<app-data>/config/.env.local` when installed). |
| `POST /api/setup/validate-path` | Validates `reposDir` (code folder), `notesDir`, or the optional `repoRoot` checkout before save. |
| `POST /api/setup/check/datadog` | Tests Datadog API + application keys against the Events API. |
| `POST /api/setup/github/device` | Starts or polls GitHub device-flow login (`action: "start"` \| `"poll"`). Token goes to `gh`, never to the browser. |

The Status page **Agents workspace** card reads `GET /api/status/services`, not setup status.

See [API routes](../reference/api-routes.md) for access rules and the source of route schemas.

## DevHub Desktop App

The Setup completion screen shows desktop status rather than a build button.

Running **in the desktop app**, it reports the installed version, where your
data lives, and that updates arrive in-app. Running **in a browser**, it links
to Releases.

Building an installer is a developer command, not an onboarding step:

```bash
npm run desktop:build     # build and ad-hoc sign
npm run desktop:install   # replace /Applications/DevHub.app, with safety checks
```

See [Desktop development](../contributing/desktop-development.md) for building, signing and releasing, and [Desktop app](desktop-app.md) for installation.
