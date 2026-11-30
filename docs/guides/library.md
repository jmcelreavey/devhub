---
title: Library
description: Find, edit and organise notes, docs and diagrams without adding another filing system.
order: 1
icon: BookOpen
tags: [library, docs, notes, search]
related:
  - architecture/notes-system
  - guides/sharing
  - architecture/recall
---

# Library

Open **Library** in the sidebar, then choose **Notes**, **Docs** or **Diagrams** in the top bar.

| Use | For |
| --- | --- |
| Notes | Working context: daily notes, meetings, plans and learnings |
| Docs | Instructions and reference that describe how something works now |
| Diagrams | Editable tldraw canvases |
| Live links | Content you've published; see [Sharing](sharing.md) |
| Radar | Your technology radar and capability drift |

## Find a page

On **Docs**, browse by area or use **Find a doc by title, topic or tag**. That filter matches page metadata. The sidebar's **Filter docs…** searches page content once you've entered two characters.

Use **Search** or **⌘P** when you don't know which part of Library holds something. Articles have a contents list and links to related pages and pages that reference them.

### Screenshots

**Search → Screenshots** finds pasted note images by text visible in them, plus filename, caption and note title. Indexing stays on this computer (macOS Vision OCR). See [Notes and vaults — Assets](../architecture/notes-system.md#assets-and-sharing).

## Edit or create a doc

Choose **Edit** on an article to open the editor. Wait for the save to finish before closing it. Docs are Markdown files, so you can also edit them in your usual editor.

Choose **New doc**, give it a path such as `guides/local-setup`, and add the content. Folders supply the default navigation area. In a checkout, the file lives under `docs/`; `DOCS_DIR` can point elsewhere.

For a page maintained in Git, add a small frontmatter block:

```markdown
---
title: Local setup
description: Start the project and check that it is ready.
tags: [setup]
---

# Local setup

The steps go here.
```

Optional `order` controls sorting within an area. `related` accepts doc slugs such as `getting-started/setup`. Use relative Markdown links, such as `../getting-started/setup.md`, so links work in the app and on GitHub.

Mermaid code fences render as diagrams. GitHub callouts such as `> [!NOTE]` render inline too.

## Keep it small

Update an existing page before adding another. Keep plans and session history in notes or tasks. Remove completed checklists and implementation diaries from current docs; Git retains their history.

After moving or deleting a page, fix incoming links and `related` entries. From the repo root:

```sh
npm run docs:links
```

Run `npm run docs:diagrams` when you change Mermaid diagrams.

Docs can be read by local AI tools and included in Git backups or shares. Keep credentials in local configuration or a secret manager. See [Notes and vaults](../architecture/notes-system.md) for storage and [Sharing](sharing.md) before publishing content.
