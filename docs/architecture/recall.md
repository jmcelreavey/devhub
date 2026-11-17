---
title: Recall
description: Cited retrieval over local content, with a rebuildable index and durable event history.
order: 10
icon: Sparkles
tags: [architecture, notes, mcp]
related:
  - architecture/notes-system
  - architecture/mcp-server
  - architecture/persona-system
---

# Recall

Recall finds cited passages in notes, docs, learnings, diagrams, task history and recorded events. It combines keyword matching with local similarity search and derives entity relationships from the same content.

Implementation lives in `apps/core/src/lib/recall/`.

## Storage

| Path | Purpose | Keep in Git? |
| --- | --- | --- |
| `notes/.index/events/` | Append-only event history, sharded by month | Yes, in the private content repo |
| `notes/.index/recall/` | Chunks, vectors and index manifest | No; derived and rebuildable |

Files and recorded events remain canonical. Each indexed chunk retains its source ID for citations. Clearing the derived index must preserve the event history.

Dot-directories keep both stores out of the normal notes tree. A changed corpus or embedder causes a full index rebuild; no incremental migration is needed.

## Ranking

| Signal | Role |
| --- | --- |
| BM25 | Exact terms, identifiers and ticket keys |
| Hashed character trigrams | Similar spellings and word forms |
| Recency | A small preference for newer evidence |
| Entity references | A small preference for entities named in the query |

Lexical and vector rankings combine through reciprocal rank fusion, which compares positions rather than incompatible raw scores.

The default embedder runs locally without a model download. It recognises related word forms such as “purge” and “purging”; it does not understand arbitrary synonyms. Treat its vector score as morphological similarity.

### Result-set quality

Recall caps chunks per file, suppresses near-duplicate task copies and limits any one source kind's share of mixed results. An explicit source-kind query lifts that last limit.

Duplicate suppression also checks entity references, so similar text about different tickets remains distinct.

## Derived graph

Explicit [entity links](notes-system.md#cross-entity-linking) record relationships a person chose. Recall adds a separate graph from entities appearing together in indexed content.

Both use `EntityRef`. Derived evidence does not overwrite explicit relationships. Full commit SHAs, conservative ticket matching and a cap on entities per chunk reduce accidental edges from IDs and long release lists.

## Evidence grading

A high-ranked result can still be irrelevant. The deterministic grader returns:

| Verdict | Meaning |
| --- | --- |
| `answerable` | Results share the query's terms or named entities |
| `weak` | Some overlap; cite cautiously |
| `no-evidence` | No usable support in the vault |

Grading labels the evidence without dropping hits. API and MCP callers should inspect the verdict before using snippets to support an answer. The markdown formatter puts it before the citations.

`recallGraded()` returns results and their grade; `GET /api/recall` includes `grade`. The UI's score breakdown and sliders expose retrieval signals; the grade verdict is API/MCP-only.

## Context pack

The context pack combines direct reads with retrieval:

| Content | Selection |
| --- | --- |
| Open tasks, daily note and standup | Direct reads for today's facts |
| Learnings | Recall query built from those facts and their Jira keys |

When there is no usable query or index, learning selection falls back to recency. The output labels that fallback through `learningSelection` and its markdown heading.

## Ingestion

Git commits are the first automatic event source. Agents can append decisions with `recall_remember`. Event IDs are deterministic, so repeated ingestion does not duplicate the same event.

`POST /api/recall/ingest` accepts `allRepos`, `limit`, `since` and `reindex`. The DevHub checkout is always included; sibling repos are optional. Repo conventions have a dedicated reader because they live under the otherwise skipped `notes/.config/` tree.

## Surfaces

| Surface | Entry point |
| --- | --- |
| UI | `/recall` |
| Query | `GET /api/recall` |
| Index status or rebuild | `GET` / `POST /api/recall/index` |
| Events | `GET` / `POST /api/recall/events` |
| Derived relationships | `GET /api/recall/graph` |
| MCP | `recall`, `recall_graph`, `recall_remember`, `recall_index` |

Index rebuilds, ingestion and event writes require [dashboard authentication](../reference/api-routes.md#access). Use the live tool schemas for optional parameters rather than duplicating them here.
