---
title: Sync engine
description: How shared skills, agents, persona and MCP config get copied into each tool's local directories.
order: 4
icon: RefreshCw
tags: [architecture, sync]
related:
  - guides/skills
  - guides/agents
  - architecture/plugins
---

# Sync Engine

The sync engine keeps AI tool configuration consistent across machines and tools.

```mermaid
graph LR
  subgraph sources["Sources, in precedence order"]
    core["Core repo<br/>skills/, agents/, mcp/shared/"]
    ai["ai-tools checkout<br/><i>optional upstream</i>"]
    plug["Registered plugins<br/><i>e.g. team-tools</i>"]
    personal["~/.config/devhub/<br/>mcp-personal/"]
  end

  core --> merge{{"Merge<br/>core wins on collision"}}
  ai --> merge
  plug --> merge
  personal --> merge

  merge --> claude["~/.claude.json"]
  merge --> codex["~/.codex/config.toml"]
  merge --> cursor["~/.cursor/mcp.json"]
  merge --> oc["OpenCode config"]
  merge --> agy["~/.gemini/config/mcp_config.json"]
```

> [!IMPORTANT]
> Sync is one-way by default: repo to tool. Local edits in a tool directory are
> overwritten on the next sync unless the entry is excluded.

## What It Syncs

| Asset           | Source In Repo         | Destination                     |
| --------------- | ---------------------- | ------------------------------- |
| Skills          | `skills/shared/` plus optional `ai-tools` checkout | Local tool skill directories    |
| Agents          | Shared agent files     | Local tool agent directories    |
| Persona         | Persona files          | Tool-specific instruction files |
| MCP configs     | Core `mcp/shared/*.json`, enabled plugin `mcp/*.json`, and machine-local `~/.config/devhub/mcp-personal/` | `~/.claude.json`, `~/.codex/config.toml`, `~/.cursor/mcp.json`, OpenCode `mcp` block, `~/.gemini/config/mcp_config.json` |
| OpenCode config | `opencode/shared/opencode.json` | `~/.config/opencode/opencode.json` (curated keys only) |

Only `model`, `small_model`, `provider`, and `theme` are merged. MCP entries, schema, and agent metadata that OpenCode maintains locally are preserved. Provider credentials use `{env:VAR}` in the repo; sync resolves them from the environment (including 1Password-backed vars) into the local file.

Codex MCP sync edits only the matching `[mcp_servers.*]` tables in `~/.codex/config.toml`; unrelated settings, ordering, and comments remain untouched. Canonical `startupTimeoutSec` and `toolTimeoutSec` values are emitted as Codex's `startup_timeout_sec` and `tool_timeout_sec` fields. An optional Codex-only `"codex": { "approvedTools": [...], "disabledTools": [...] }` becomes `[mcp_servers.<name>.tools.<tool>] approval_mode = "approve"` and `disabled_tools`. Approve only read-only tools the server leaves unannotated, never tools that run commands or edit files; disable tools that duplicate Codex's own shell or editor. Approvals Codex saves itself ("Always allow") survive each sync.

DevHub `skills/shared/` is the source of truth for personal and dotfiles skills. Optional upstream/shared team skills can stay canonical in an **ai-tools** checkout; DevHub reads a local clone (default `~/Developer/ai-tools`) and merges it at sync time. DevHub wins when the same skill name exists in both trees.

For compatibility with older shared catalogs, ai-tools skills are exposed with a `upstream-`
catalog prefix unless the source directory already has that prefix. That prefix is a
catalog naming convention, not a requirement that the upstream repo be company-specific.

**Plugins generalise this.** Skills, agents, and MCP configs can also come from registered **plugins** (separate repos, e.g. the private `team-tools`) and are marked read-only. Core still wins collisions; for skills, an explicitly enabled plugin wins over the same name in the general ai-tools catalog. See [`plugins.md`](plugins.md) for the manifest, machine-local registry (`~/.config/devhub/plugins.json`), and complete precedence rules.

Environment:

| Variable | Purpose |
| -------- | ------- |
| `AI_TOOLS_ROOT` | Path to ai-tools clone (default `~/Developer/ai-tools`) |
| `AI_TOOLS_SYNC=0` | Disable upstream merge |
| `AI_TOOLS_REFRESH_ON_SYNC=0` | Skip upstream skills fetch during sync (offline-friendly; uses last cache or local checkout) |
| `AI_TOOLS_BRANCH` | Branch to fetch skills from (default: repo default branch via `gh repo view`) |

On **Sync skills**, DevHub may fetch the ai-tools default branch into `~/.cache/devhub/ai-tools-upstream/` (uses GitHub CLI auth; does not modify your checkout), then copies the merged catalog. Opening the **Skills** tab also fetches upstream once per visit (background; shows last cached catalog until the fetch finishes).

**Exclude (eye icon):** excluded skills/agents/MCP servers are not copied on sync and are not pruned; local copies stay until you delete them or include the entry again.

**Prune:** off by default for skills, agents, and MCP. Enable prune to remove local entries that are no longer in the repo catalog (recognized shapes only).

**Parked skills:** `skills/parked/<slug>/` is the retirement shelf. The next skill sync **uninstalls** those names from every tool directory even when prune is off — but only when the installed copy is identical to the parked tree. A user-edited or independently installed copy is kept (`KEPT PARKED`). Deleting a skill from `skills/shared/` without parking it leaves stale installs behind. See [Skills — Retiring a skill](../guides/skills.md#retiring-a-skill).

**Default skill excludes:** `project-graveyard` and `scope-creep-detector` are skipped on all-target sync (`DEFAULT_SYNC_EXCLUDE_SKILLS`) so they stay in-repo for provenance/evals without landing in every tool. The eye icon adds to this list; it does not replace it. Explicit `sync_skills --tool …` of a named skill still copies it.

**Cursor skill paths:** Sync writes user skills to `~/.cursor/skills` and `~/.agents/skills` (the Agent Skills spec root Cursor Customize → Skills actually lists). Do not write catalog skills to `~/.cursor/skills-cursor` — that directory is Cursor's internal builtin store.

**Cursor MCP path:** DevHub syncs to `~/.cursor/mcp.json` (where Cursor stores user MCP servers such as agentmemory). A legacy `~/.config/cursor/mcp.json` is merged on read and cleared after sync.

**Antigravity MCP path:** `~/.gemini/config/mcp_config.json`. Remote servers use `{ serverUrl, headers? }` (not Cursor's `{ url }`). Stdio entries match the shared shape. Sync merges the rest of that file so local Antigravity settings survive.

**Personal MCP catalog:** Machine-local definitions under `~/.config/devhub/mcp-personal/` sync to every tool like `mcp/shared/` but are never committed — use for agentmemory, remote HTTP entries, or other per-machine setup.

### MCP catalog resolution

Forward sync resolves each server name through three catalogs (`readCatalogMcpServer` in
`apps/core/src/lib/sync/mcp.ts`):

1. **Core** — `mcp/shared/<name>.json` in the DevHub repo
2. **Plugins** — `<plugin>/mcp/<name>.json` for enabled plugins in `~/.config/devhub/plugins.json`
3. **Personal** — `~/.config/devhub/mcp-personal/<name>.json`

Core wins on name collision. Plugin configs are **not** copied into `mcp/shared/`; they
stay in the plugin checkout and are merged at sync time. `PLUGIN_ROOT` in a plugin
config is replaced with that plugin's registered path. Among plugins, the first
registered plugin wins when two define the same server name.

## Sync Vs Collect

DevHub uses two directions:

| Direction | Meaning                                           |
| --------- | ------------------------------------------------- |
| Sync      | Copy from the repo into local AI tool directories |
| Collect   | Copy useful local tool changes back into the repo |

Use sync after pulling changes or editing shared assets in the repo.

Use collect when you created something in a local tool and want to preserve it in DevHub.

## Update And Sync

The full update flow usually does four things:

1. Checks the repo state.
2. Pulls remote changes when safe.
3. Syncs shared assets to local tools.
4. Optionally commits and pushes collected changes.

This keeps machines aligned without requiring every tool to be configured by hand.

## Preview Without Applying

`GET /api/sync-preview?kind=skill|agent` builds a read-only diff of what forward sync would write, prune, or leave unchanged per tool directory. The Agents library and Status skill-sync panel use this before you commit to a sync.

| Query param | Effect |
| ----------- | ------ |
| `kind=skill` or `kind=agent` | Required — which catalog to preview |
| `prune=true` | Include entries that would be removed locally |
| `exclude=a,b` | Skip catalog slugs (same semantics as the eye icon) |

This is **not** the same as `dry_run_scoped_sync` (Actions), which previews staged **content** paths (`notes/`, `tasks/`, `docs/`, `collections/`) for git commit — not skill/agent/MCP tool directories.

## Safety Rules

- Avoid syncing real secrets into shared config.
- Use environment variable placeholders for credentials.
- Keep shared assets broadly useful, not machine-specific.
- Review collected local assets before committing them.

## When To Use It

| Situation                       | Action             |
| ------------------------------- | ------------------ |
| You pulled DevHub updates       | Run sync           |
| A skill is missing in a tool    | Run skill sync     |
| You wrote a useful local skill  | Run collect skills |
| Persona changes are not visible | Run persona sync   |
| MCP tools are stale             | Run MCP sync       |
