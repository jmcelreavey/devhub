---
title: Terminal and agent CLI
description: Use the docked terminal, choose AI providers and recap OpenCode sessions.
order: 5
icon: Terminal
tags: [workflow]
related:
  - guides/paseo-agents
  - reference/scripts
  - reference/environment-variables
---

# Terminal and agent CLI

The bottom drawer provides a local terminal. Coding conversations run through [Agents (Paseo)](paseo-agents.md); OpenCode's separate server starts only when session recap needs it.

| Service | Checkout default | Installed default |
| --- | --- | --- |
| Dashboard | `1437` | `1337` |
| Terminal peer | `1439` | `1339` |
| Paseo daemon | `6767` | `6767` |
| OpenCode recap | Ephemeral port | Ephemeral port |

Environment overrides and shell-supervised development can change these ports. Use the running instance's startup output. Paseo runs independently of the dashboard.

## In-app terminal

Open the terminal from the bottom drawer. New tabs start a login shell at `DEVHUB_DEVELOPER_DIR` (default `~/Developer`) unless the action supplies a working directory.

Completed commands appear as block cards with copy, rerun and send-to-prompt actions. Switch to the raw terminal for full-screen or interactive programs. Pasting or dropping an image writes a temporary file and inserts its path at the prompt.

Block cards need shell integration. Set `DEVHUB_TERMINAL_SHELL_INTEGRATION=0` to disable the injected prompt markers. If shell customisation hangs startup, try `DEVHUB_TERMINAL_ARGS=-f` or select another shell with `DEVHUB_TERMINAL_SHELL`.

The terminal peer accepts loopback connections with an exact origin check. Desktop sessions also need a short-lived ticket from the authenticated dashboard. Keep the terminal port local.

### Commands proposed by agents

MCP `terminal_propose_run` proposes a command for the dock. Ordinary commands can run automatically; destructive patterns always need confirmation. The dock's **Auto-run** toggle controls ordinary UI and API proposals, while MCP and plugin proposals request automatic execution independently of that toggle.

Each approved proposal opens its own tab. Agents should poll `terminal_proposal_status` to confirm execution. A proposal can remain pending while the drawer is closed.

Successful MCP command tabs close automatically after a short delay; failed commands stay open for inspection. Tabs you open yourself remain open. Coding dispatch through `agent_dispatch` creates a Paseo agent instead of a terminal proposal.

### Output and closed sessions

Use **Copy all output** for a live session's full on-disk log. **Search closed sessions** in ⌘P opens a read-only transcript after a tab has closed.

Search results are secret-redacted; live **Copy all output** is raw. Check output before sharing it. Logs default to `<tmpdir>/devhub-terminal-logs/`, and old session logs are pruned on terminal startup.

## Agent CLI selection

Choose the coding provider and model under **Agents → Connection**. Background work such as auto-review follows that shared default unless the caller supplies an override.

In-app text generation also follows Paseo by default. **Setup → AI Provider** can select **HTTP API** instead, using `AI_API_KEY`, `AI_BASE_URL` and `AI_MODEL`. BlockNote's in-editor AI uses those HTTP settings directly.

Provider availability comes from the connected Paseo daemon. If a provider is unavailable, check its status and sign-in there. **Agents → Usage** reads the same machine's sign-ins for plan meters and API credits; see [AI usage](paseo-agents.md#ai-usage). See [Agents (Paseo)](paseo-agents.md) for installation and connection recovery.

## OpenCode session recap

`sessions_recap` on the DevHub MCP summarises commands, tool calls, edits and failures from OpenCode sessions. The `devhub-recap` skill uses that tool.

The first request starts an OpenCode server on an ephemeral loopback port. Set `DEVHUB_OPENCODE_BINARY` if the binary is outside PATH. `OPENCODE_SERVER_PASSWORD` enables Basic authentication for that connection.

Use `directory` to scope the recap to a workspace. Recap redacts secrets and omits prompts and reasoning. It sees only OpenCode sessions; for other assistants, use the agent's own history.

Do not set `OPENCODE_PORT`, `OPENCODE_HOST` or `OPENCODE_SKIP_START` for recap.

### Shared OpenCode config

Edit `opencode/shared/opencode.json` through **Skills → Agent CLI**, then choose **Sync OpenCode**.

Sync copies the curated `model`, `small_model`, `provider` and `theme` keys to the local OpenCode config. It preserves unrelated local keys.

Use `{env:VAR_NAME}` placeholders for provider secrets. Sync resolves them locally; never commit raw keys. The shared-config API rejects raw values at secret-like keys.

## Secrets and troubleshooting

DevHub can load missing secrets from a 1Password item named `devhub`. Use `DEVHUB_OP_ITEM` and `DEVHUB_OP_VAULT` to select another item, or `DEVHUB_OP_REFRESH=1` for a one-time refresh. Path settings stay local.

| Symptom | Check |
| --- | --- |
| Agents disconnected | **Agents → Connection**, then the [Paseo guide](paseo-agents.md) |
| Terminal blank or stuck | Terminal peer log and actual port; try plain shell arguments |
| Recap cannot start | `opencode` on PATH or `DEVHUB_OPENCODE_BINARY` |
| HTTP generation fails | API credentials and provider settings in [Environment variables](../reference/environment-variables.md#notes-and-repo-learning-ai-optional) |
