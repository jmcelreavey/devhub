---
title: Notes and vaults
description: Markdown storage, links, shared checklists and Git sync for notes and docs.
order: 3
icon: NotebookPen
tags: [architecture, notes]
related:
  - guides/library
  - architecture/recall
  - architecture/tasks
  - guides/sharing
---

# Notes and vaults

Notes and docs are local Markdown files. The dashboard edits them as BlockNote blocks; MCP uses the same storage and codecs. Files keep content inspectable and easy to back up, while [Recall](recall.md) supplies derived retrieval rather than replacing the source.

For browsing and editing, see [Library](../guides/library.md). Tasks have a separate [storage model](tasks.md).

## Storage and migration

| Content | Default location | Format |
| --- | --- | --- |
| Notes | `NOTES_DIR`, or `notes/` | Markdown; legacy BlockNote JSON remains readable |
| Docs | `DOCS_DIR`, or `docs/` | Markdown with optional navigation frontmatter |
| Diagrams | Notes vault | tldraw files |
| Master checklists | `collections/` | JSON |
| Vault ordering | `.devhub-order.json` in each vault | JSON |

Installed-app defaults live under writable app data; a linked checkout or explicit directory setting can point elsewhere. See [Desktop shell](desktop-shell.md#the-path-contract).

`packages/shared/vault/` owns filesystem storage and codecs. Note Markdown preserves block IDs and properties in `<!-- devhub:block … -->` comments. Blocks that can't round-trip through ordinary Markdown use a `devhub-block` fence with their exact JSON. Keep those comments and fences when editing directly.

Existing JSON notes can be migrated from a checkout:

```sh
npm exec -w apps/ui -- tsx ../../scripts/migrate-notes.ts ../../notes
npm exec -w apps/ui -- tsx ../../scripts/migrate-notes.ts ../../notes --apply
```

The first command is a dry run. Use your actual vault path and rebuild/restart installed instances before applying. The migration checks exact round-trips, refuses collisions and concurrent changes, and preserves modification times. Mixed vaults remain readable, and converted JSON paths remain aliases. Diagrams, assets and runtime state keep their formats.

## Main note areas

Folders organise daily notes, meetings, projects, learnings and other working context. Use short learning notes for information worth finding again. Keep temporary session material out of always-loaded persona files.

MCP `notes_list` and `notes_search` default to the workspace slice: dated daily notes and root scratch notes. Other areas need an explicit note path or their dedicated tool. Docs list/search covers the full docs tree.

## Daily notes

Daily notes live at `daily/YYYY-MM-DD` relative to the notes vault. They hold the day's working context. Task, meeting and PR review notes have stable paths so reopening the same entity doesn't create another note.

## Create tasks from plan

Choose **Spawn tasks from plan** on a planning note. Review the proposed work items, project or parent Jira key, repos and instructions before launching the `devhub-create-tasks-from` skill.

The parser prefers PR-shaped headings, then falls back to list and checklist items. It skips completed items, code examples and the `## Links` section. The agent creates or reuses linked Jira and DevHub tasks and writes the links back to the plan. It must check existing entity links to avoid duplicates.

This workflow creates tasks; [Plan loop](../guides/plan-loop.md) covers planning and implementation.

## Cross-entity linking

Tasks, notes, repos, PRs, Jira tickets and calendar events share `EntityRef` from `packages/shared/entity-note/`. Links are stored in a note's `## Links` section, in `Task.links`, or through stable entity-note paths. Reverse lookups combine those sources.

| Entity note | Path |
| --- | --- |
| Task | `task-notes/YYYY-MM-DD-<taskId>` |
| Meeting | `meetings/YYYY-MM-DD-<slug>` |
| PR review | `pr-reviews/<owner-repo-slug>-<number>` |

Use **Link**, **Add link** or the relations panel. In the task composer, `@` finds attachable entities; calendar events use the Link picker.

The shared parser recognises labelled Markdown links and task markers such as `::task-ref`. Use the shared builders or MCP tools when writing links programmatically so aliases and duplicates stay canonical.

## Cursor note working copies

A note linked to a local repo can use **Open with** to open a persistent Markdown working copy in Cursor. **Apply Cursor changes** writes it back only if conversion is lossless and the source note still matches the opening revision.

Copies live under `.devhub/cursor-notes/` with a manifest and private file permissions. Keep the `DEVHUB NOTE WORKING COPY` header. Rich content that can't round-trip opens read-only. A stale-source conflict protects edits made in DevHub; compare both versions before reopening or applying.

**Delete working copy** removes the projection and manifest, leaving the source note intact. Agents can use `notes_cursor_open`, `notes_cursor_apply` and `notes_cursor_delete`; pass the intended worktree when reviewing an isolated checkout.

## Appraisal notes

The optional [Career plugin](../guides/appraisal.md) stores appraisal notes under `appraisal/self/<year>` and `appraisal/people/<slug>/<year>`. Disabling it removes its features, not the notes. These paths sit outside the default workspace search slice.

## Master checklists

Open **Checklists** from Library. A master list belongs to a folder; the longest matching folder prefix determines scope. Linked checklist blocks share checked state across notes. Renaming a master item can leave label drift in linked blocks until labels are synced.

Checklist state lives in `collections/` and writes are serialised. Use the existing collections API and block format rather than copying checklist state into each note.

## In-editor AI

Select text and choose **AI**, or use `/ai`. This is optional and needs `AI_API_KEY`; when unset, the editor hides those controls. See [Environment variables](../reference/environment-variables.md#notes-and-repo-learning-ai-optional) for the provider settings.

## Content vaults

Docs default to an article view with contents, backlinks, Mermaid and search. **Edit** opens the shared editor. The history chip combines the live file modification time with Git history when available.

Custom tree order is stored per vault. Reorder through the existing sidebar controls; file order and a doc's frontmatter order serve different views.

### Content sync workflow

Content sync stages configured content paths, commits them and pushes the current branch. It needs a linked checkout. The scope is defined by `apps/core/src/lib/content/sync-paths.ts`; use **Dry Run Scoped Sync** to inspect it before a first sync.

Machine-local timers and runtime state aren't part of the content backup. Daily review reps are also outside scoped sync. Content-directory overrides don't automatically make an external folder part of the linked Git repo.

Merge conflicts block sync. Resolve them through Status or Repo Git, preserving both sides' intended content, then retry. [Fork workflow](../contributing/fork-workflow.md) covers public-core changes separately.

### Assets and sharing

Vault-relative assets can live beside notes. Pasted images are stored by content hash under the machine's `note-media` state directory (`~/.local/state/devhub/note-media`, or `DEVHUB_NOTE_MEDIA_DIR`) and referenced by `/api/notes-media/` URLs; a Git backup of Markdown alone doesn't include those bytes. The upload cap is 8 MB; PNG, JPEG, GIF and WebP are sniffed from the bytes.

**Search → Screenshots** (`GET /api/notes-media/search`) finds those images by visible text, filename, caption or the note they belong to. Indexing (`POST /api/notes-media/search`) runs on-device: macOS uses Swift Vision OCR; other platforms report the images as unavailable rather than sending them anywhere. Recognised text stays in `.ocr-v1/` beside the media store. **Index image text** retries failed files.

HTTP and MCP that pass `profile` write notes under `notes/<profile>/` for that request only. See [Task profiles](../guides/task-profiles.md).

[Sharing](../guides/sharing.md) exports portable content and has its own media and privacy limits. Check the exported result before distributing it.

## Editor saves and navigation

Editors autosave after a short debounce. Wait for saving to finish before closing or switching pages. Save generations prevent an earlier page's in-flight save from overwriting a later page.

Notes use a heading as their display title; docs prefer frontmatter `title`. Renaming a file changes its path, so check incoming links.

Internal note/doc links resolve within the app. Relative Markdown links resolve from the current file. [Repo-aware links](dashboard.md#repo-aware-links) open a known local repo in Cursor; external links open in the browser.
