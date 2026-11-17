---
title: Paseo plugins
description: Install reviewed plugins and use their tools inside Agents.
order: 7
icon: Blocks
tags: [reference, agents, plugins]
related:
  - guides/paseo-agents
  - architecture/plugins
---

# Paseo plugins in DevHub

DevHub uses Paseo's plugin runtime. These are separate from DevHub runtime plugins: their panels appear inside Agents → Chats, and their server code runs on the Paseo host.

Agents → Tools → Plugins shows the selected pack's status and can install, enable or disable each package. Installation uses the reviewed npm version or Git commit in `packages/shared/paseo-plugins.ts`. Updates stay in Paseo's existing update flow. DevHub does not enable Paseo's global plugin switch or restart the daemon.

| Tool | DevHub entry point |
| --- | --- |
| Asks | Needs you notifications and Agents → Tools → Decisions. Answers wait for a running turn to finish. |
| Transcript Search | Search → Conversations searches active and archived transcripts on the connected local host. Paseo's search screen also supports its connected hosts. |
| Playwright Pulse | QA → Live test results, or Agents → Tools → Tests, devices and services. Open Playwright Pulse in Chats for artifacts. |
| Unit Test Pulse | The same workspace view, with run counts and the installed helper command. Open its panel in Chats for failure details and logs. |
| Devices | Workspace device status and assignments, beside DevHub's active native verification lease. Live views and controls stay in Chats. |
| TokenLedger | Agents → Usage shows recorded turns, cache tokens and cost estimates. The conversation's TokenLedger panel has per-turn detail. |
| Ports | Workspace services and container ports. Open Ports in Chats for preview links and optional sharing. |
| Side Chat | `/btw`, `/side` and `/fork` in the chat composer. |
| PDF and Office viewer | Local document files in the workspace file viewer. |
| Image markup and Annotations | Image feedback and annotations in the embedded web chat. |

New agents receive the added tools. Existing turns are left running; plugins with creation-only hooks apply when a new agent is created.

## Test reporters

Installing a dashboard does not instrument an existing test command. The workspace view supplies commands for a monitored invocation. Run the project's usual setup first; Unit Test Pulse launches the runner directly and does not run package-script prerequisites. Change the runner and arguments to match the project.

Playwright Pulse writes its reporter under `~/.local/share/playwright-pulse`. Unit Test Pulse writes its helper under `~/.local/share/unit-test-pulse`. Neither requires edits to the project's configuration. Tests retain their exit status. Artifact inspection stays in the plugin panels, rather than exposing arbitrary file reads through DevHub.

DevHub's installer provides `~/.local/share/devhub/tools/bin/paseo` on the daemon's PATH. It invokes the existing managed CLI with its managed home. The two test plugins use it to find their installed source and prepare the reporter/helper. `node scripts/install-paseo.mjs --prepare-plugin-cli` repairs this launcher without restarting Paseo.

## Native device ownership

Before a native verification command starts, DevHub reserves its exact device in Devices with a lease-specific owner. It never takes a device from another workspace, boots it or grants agent tools. Cleanup releases only that lease's assignment; a manual takeover is preserved. Recovery retries cleanup of a completed or interrupted lease.

Devices can be absent or disabled. If an installed Devices plugin has failed, native verification stops because ownership cannot be coordinated. Device tool access and public port sharing remain separate actions in Paseo.

## Limits

TokenLedger starts recording when enabled; it does not reconstruct earlier turns. Unavailable counts remain unavailable, and estimates are labelled separately from bills. Transcript search reports literal-search fallback and partial results. Archived matches have an explicit **Restore and open** action, which returns the conversation to Paseo's sidebar before opening it. Each workspace panel can show its own plugin error while the other panels remain usable.

Check each reviewed plugin revision's Paseo compatibility before upgrading the daemon. The selected versions and commits live in `packages/shared/paseo-plugins.ts`. Image markup depends on Paseo's web DOM and needs a visual check after app updates.

Plugin management uses DevHub's existing desktop or local-only management check. A loopback Host header alone does not grant access through a LAN listener or proxy. Decision replies and conversation restores work through the authenticated remote dashboard. The API accepts the selected package IDs and specific operations; it does not expose arbitrary installation sources, RPC methods, device commands or public-sharing operations.
