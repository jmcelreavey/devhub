---
title: Radar and dependencies
description: Mark signals as seen and find dependency versions that differ across repos.
order: 15
icon: Activity
tags: [guides, radar, dependencies]
related:
  - architecture/dashboard
  - guides/repo-ownership
---

# Radar and dependency divergence

Use **Radar** (`/radar`) to review capability drift and dependency versions across your repos.

## Mark a signal as seen

**Seen** records the signal's current magnitude. The row stays hidden while it remains at or below that level, and returns if it spreads further. For capability drift, magnitude is the number of repos affected.

Open **Show N already seen** to inspect acknowledged rows or undo an acknowledgement. Marking something as seen does not change the repos or suppress future growth.

Acknowledgements live in `notes/.radar/acknowledgements.json`. They are synced user choices, separate from the rebuildable scan cache. Clearing the cache preserves them. Entries for signals that disappear are pruned automatically.

## Compare dependency versions

Release Radar's dependency divergence panel compares declared versions across local repos. Expand a package to see which repos use each version line.

This is an offline comparison. It does not query the npm registry or tell you whether any repo has the latest release.

Rows rank by the number of repos behind the highest observed line. Raw version distance is shown as context but does not control the order. Defaults require at least three repos using the package and two behind; `prodOnly=1` excludes dev-only dependencies in the API.

### How versions are read

- The scan reads direct declarations, rather than transitive packages in lockfiles.
- Stable packages compare major versions. For `0.x`, each minor is a separate line.
- A bounded range such as `>=2.0.0 <3` selects line 2.
- Ambiguous or unbounded declarations such as `*`, `1 || 2`, `workspace:*`, `>=1` and Git URLs are treated as unpinned.

Different version lines are a review prompt. Check each repo's constraints before copying an upgrade.

## API

| Route | Purpose |
| --- | --- |
| `GET /api/capability/radar` | Capability drift, including acknowledged rows |
| `GET /api/radar/releases` | Dependency divergence and acknowledged rows |
| `POST /api/radar/acknowledge` | Mark seen with `{ kind, id, watermark }` |
| `DELETE /api/radar/acknowledge` | Undo with `{ kind, id }` |

`kind` is `capability` or `release`. The watermark is the magnitude shown to the user when they acknowledge it.
