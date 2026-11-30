---
title: MCP server
description: How AI tools reach local DevHub content and dashboard workflows, and how to inspect the current tool surface.
order: 6
icon: Server
tags: [architecture, mcp]
related:
  - architecture/dashboard
  - architecture/plugins
  - guides/paseo-agents
  - reference/environment-variables
---

# MCP server

The `devhub` MCP server gives AI tools access to DevHub content and workflows. Its implementation lives in `packages/mcp/`; the shared launch definition is `mcp/shared/devhub.json`.

## Two paths

| Tool backing | Needs the dashboard | Examples |
| --- | --- | --- |
| Local storage | No | Notes, docs, tasks, diagrams and MCP history |
| Dashboard HTTP | Yes | Repos and Git, PRs, databases, calendar, agent runs, scheduled jobs, and the open window (`ui_context_get`, `ui_screenshot`) |

Both paths use the same content and domain code as the dashboard. Plugin toolsets can add their own capabilities and access rules.

Dashboard discovery reads `~/.config/devhub/dashboard.json` on each request and falls back to `http://localhost:1337`. `DEVHUB_BASE_URL` explicitly pins another origin. The client sends a matching `Origin` and includes `X-DevHub-Secret` when `DEVHUB_API_SECRET` is configured.

## Connect a client

Run MCP sync from DevHub after changing the catalogue. Supported clients then launch `packages/mcp/bin/devhub-mcp.mjs` over stdio. The launcher builds or reuses a cached bundle and can fall back to `tsx`.

Sync resolves `REPO_ROOT` and content-directory placeholders. Keep credentials in local client configuration or the environment, rather than committed MCP definitions.

After a catalogue change, reconnect the client so it reloads the server metadata. A connected server with missing tools can also mean a client tool limit or a restricted `DEVHUB_MCP_TOOLSETS` selection.

## Look up the current tools

Don't maintain a second tool catalogue in Markdown. From the repo root:

```sh
npm run mcp:inventory
node packages/mcp/scripts/call-tool.mjs docs_list '{}'
```

The second command calls the real server using the current environment. Inspect the tool description for its arguments and effects; JSON arguments must be an object.

`DEVHUB_MCP_TOOLSETS` narrows the exposed surface. Use the same setting when checking the inventory as the client you're diagnosing. See `packages/mcp/src/toolsets.ts` and the registrations under `src/tools/`.

## Connect over HTTP

For a client that accepts an MCP URL:

```sh
npm run mcp:http -w packages/mcp
```

The default endpoint is `http://127.0.0.1:1340/mcp`. Every request needs `Authorization: Bearer <token>`. The token comes from `DEVHUB_MCP_HTTP_TOKEN` or the private local token file. `npm run mcp:token -w packages/mcp` prints connection details; treat its output as a credential.

The HTTP peer checks Host and Origin. Remote access needs an explicitly allowed host and a reachable listener or tunnel. That exposes the enabled tools, so choose the toolsets deliberately. Stdio clients should keep using their synced configuration.

A dashboard with a linked checkout can start its own HTTP peer; checkout defaults use `1440`. `DEVHUB_MCP_HTTP=0` disables that peer. See [Environment variables](../reference/environment-variables.md).

## Writes and agent runs

Tools can write files, run local commands or affect external systems. Where a tool requires `confirm: true`, inspect its preview and use that flag only for the action the user requested. A flag isn't a substitute for authorisation.

Long-running tools return a run ID; use the matching status or wait tool. After a timeout or uncertain external write, inspect the outcome before retrying.

Coding runs use [Paseo](../guides/paseo-agents.md). `sessions_recap` reads OpenCode sessions only; use the current conversation's own history for other harnesses. [Task checks and reviews](../guides/task-checks-and-reviews.md) retain evidence separately from publication decisions.

The open DevHub window publishes a short digest to `POST /api/desktop/ui-context` (same-origin UI client only — MCP cannot publish it). `ui_context_get` reads that snapshot (`detail=default|full`; stale after about three minutes). `ui_screenshot` asks the active window over SSE and returns JPEG or PNG (at most 1280 px wide, 300 KB, ~12 s). **409** means no window answered. Screenshots are on demand, not background capture.

## Plugin tools

An enabled plugin can contribute MCP definitions, its own server package or reviewed runtime toolsets. Availability depends on the installed plugin and its review state. See [Plugin system](plugins.md) and [Plugin actions](../guides/plugin-actions.md); core tools don't weaken a plugin's access rules.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| Dashboard-backed tools can't connect | Dashboard URL, discovery file and any `DEVHUB_BASE_URL` override |
| Wrong content | `NOTES_DIR`, `TASKS_DIR` and `DOCS_DIR` in the client environment |
| Missing or old tools | Toolsets, client limits, MCP sync, then reconnect |
| Integration errors | The matching integration in Setup and the client's local credentials |
| Plugin server won't start | Plugin registration, review status and its package dependencies |
| Agent dispatch is unavailable | Agents → Connection and current run capacity |

MCP history is redacted operational evidence, not a guarantee that all prompts or output are free of secrets. Content paths are scoped, but anything intentionally shared with an agent or external integration leaves that local boundary.
