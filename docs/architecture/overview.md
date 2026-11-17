---
title: Architecture overview
description: The runtime, storage and configuration boundaries that make DevHub a local workspace.
order: 1
icon: Compass
tags: [architecture]
related:
  - architecture/dashboard
  - architecture/notes-system
  - architecture/tasks
  - architecture/storage
  - architecture/sync-engine
  - architecture/mcp-server
---

# Architecture overview

DevHub runs a Node core server with a Vite and React dashboard. The desktop app wraps that runtime in Tauri. A checkout and the installed app use the same product code, with different locations for resources and writable data.

## Main parts

| Part | Responsibility |
| --- | --- |
| `apps/core/` | HTTP routes, local operations, integrations, task storage and background work |
| `apps/ui/` | React screens, browser state and the Vite build |
| `packages/shared/` | Shared contracts and helpers, including browser-facing libraries |
| `packages/mcp/` | MCP access to local content and dashboard workflows |
| `apps/desktop/` | Native window, runtime startup, updates and packaging |
| Plugin repos | Optional skills, agents, integrations and reviewed runtime features |

```mermaid
flowchart LR
  user["You"] --> ui["Dashboard"]
  ui --> core["Core server"]
  agent["AI tool"] --> mcp["DevHub MCP"]
  mcp --> core
  mcp --> files[("Local content")]
  core --> files
  core --> paseo["Paseo daemon"]
  core --> integrations["Optional integrations"]
```

See [Dashboard](dashboard.md) for code boundaries, [Desktop shell](desktop-shell.md) for packaging, and [Plugins](plugins.md) for extensions.

## Storage

| Data | Canonical storage |
| --- | --- |
| Notes and docs | Markdown; legacy BlockNote JSON remains readable |
| Diagrams | tldraw files under the notes vault |
| Tasks | One JSON file per task under `tasks/items/`, or the selected profile |
| Agent runs | Local SQLite by default; see [Local storage](storage.md) for import and rollback |
| Skills, agents, persona and MCP definitions | Files in the shared catalogue or plugin repo |
| Recall | Derived search indexes beside the content, plus an append-only event log |

A linked private Git repo can back up selected content. Browser preferences and machine runtime state have their own local stores; they aren't all part of that backup. See [Notes and vaults](notes-system.md), [Tasks](tasks.md) and [Recall](recall.md).

## Local services

| Service | Checkout default | Installed app default |
| --- | --- | --- |
| Dashboard | `1437` | `1337` |
| Terminal peer | `1439` | `1339` |
| Paseo daemon | `6767` | `6767` |

Explicit settings and shell-supervised sessions can use other ports. Use the URL printed at startup. Paseo is managed separately; a missing daemon doesn't stop notes or tasks.

## Access and configuration

DevHub is designed for one user on a trusted machine. The dashboard binds to loopback by default. Its desktop session and origin/secret guards aren't a multi-user login system. See [API access](../reference/api-routes.md#access).

The [sync engine](sync-engine.md) copies shared skills, agents, persona and MCP configuration into supported AI tools. Edit the catalogue source, then sync; generated tool copies aren't the source of truth.
