---
title: Scripts
description: The main checkout commands, maintenance action catalogue and linked-checkout requirement.
order: 3
icon: SquareTerminal
tags: [reference]
related:
  - getting-started/installation
  - guides/terminal-and-agent-cli
  - contributing/fork-workflow
  - contributing/desktop-development
---

# Scripts

Run checkout commands from the repo root. `npm run` lists the current script catalogue; `package.json` and the workspace package files are the source of truth.

## Root scripts

| Task | Command |
| --- | --- |
| Install workspaces | `npm install` |
| Start core, Vite and the terminal | `npm run dev` |
| Build the UI, then serve production | `npm run build`, then `npm run start` |
| Lint / typecheck / test | `npm run lint`, `npm run typecheck`, `npm run test` |
| Run tests through the verification alias | `npm run verify` |
| Diagnose setup | `npm run doctor` |
| Install or update managed Paseo | `npm run agents:install` |
| List current MCP tools | `npm run mcp:inventory` |
| Check local documentation links | `npm run docs:links` |
| Render Mermaid checks | `npm run docs:diagrams` |

`verify` doesn't include lint, typecheck or build. The Git pre-push hook (`npm run prepush`) is the developer gate: leak scan, typecheck, changed-file lint and a smoke subset. Use [Testing](../contributing/testing.md) to choose meaningful checks.

The full machine bootstrap is `bash scripts/install.sh`; see [Installation](../getting-started/installation.md) for its requirements. Desktop stage, build, signing and installation commands are in [Desktop development](../contributing/desktop-development.md), rather than duplicated here.

## Maintenance actions

**Settings → Actions** and other dashboard controls use the in-process action catalogue. `GET /api/scripts` returns current IDs, labels, effects and whether an action mutates state. Action handlers live under `apps/core/src/lib/actions/`.

Common families include content sync, catalogue sync, validation, diagnostics and public-core updates. Use the catalogue to inspect the exact action; don't infer its effects from an old script name.

The CLI uses the same runner. For example:

```sh
npm exec -w apps/ui -- tsx ../core/src/scripts/run-action.ts validate
npm exec -w apps/ui -- tsx ../core/src/scripts/run-action.ts sync
```

The first validates the repo. The second writes catalogue configuration into local AI tool directories.

### Linked checkout requirement

Git and content-sync actions need the linked DevHub checkout, even when launched from the installed app. App data alone isn't a Git checkout. Without one, the action reports:

```text
No linked git checkout
```

This applies to previews that read Git state too. Content-directory settings don't grant a checkout. See [Desktop development](../contributing/desktop-development.md#running-against-your-checkout) for Attach and [Fork workflow](../contributing/fork-workflow.md) for mirror setup.

### Content sync

**Sync content** stages its configured content paths, commits them and pushes the current branch. **Dry Run Scoped Sync** previews the change. The scope is defined in `apps/core/src/lib/content/sync-paths.ts`; see [Notes and vaults](../architecture/notes-system.md#content-sync-workflow).

Catalogue sync is separate: it writes skills, agents, persona and MCP configuration into local tools. See [Sync engine](../architecture/sync-engine.md).

## Fork workflow scripts

| Script | Purpose |
| --- | --- |
| `scripts/devhub-update.sh` | Preview or apply public-core content patches to a private mirror |
| `scripts/devhub-backport.sh` | Preview a generic patch, then explicitly publish a backport |
| `scripts/devhub-ship.sh` | Commit and push private, public-core and enabled plugin changes |

Read [Fork workflow](../contributing/fork-workflow.md) for flags and boundaries before using them. Ship can push directly to public `main`; inspect the dry-run patch and destinations first.

## Git hooks

Hooks live in `.githooks/`. The pre-push hook runs `npm run prepush`; its implementation in `scripts/prepush.sh` defines the current checks.

If a hook fails, read its output and fix the cause before retrying. DevHub records Git hook failures for inspection and provides the `git-hook-fix` skill. Don't work around a failing hook by treating `verify` as an equivalent check.

## Docs maintenance

Run `npm run docs:links` after moves, deletions or heading changes. Run `npm run docs:diagrams` for Mermaid changes. Inspect the rendered article as well; a passing link check doesn't prove the wording or layout is useful.
