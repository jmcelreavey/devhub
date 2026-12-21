---
title: API routes
description: Where to find route contracts, how requests are authenticated, and which guide covers each workflow.
order: 1
icon: Route
tags: [reference, api]
related:
  - architecture/dashboard
  - architecture/mcp-server
  - reference/environment-variables
---

# API routes

The core HTTP API serves the local dashboard and DevHub MCP. Request and response contracts live with the handlers; this page covers the shared behaviour and where to look.

## Source of truth

| Location | Purpose |
| --- | --- |
| `apps/core/src/http/routes/` | Route handlers and their input validation |
| `apps/core/src/http/routes.generated.ts` | Generated route inventory |
| `apps/core/src/http/router.ts` | Route matching and dispatch |
| `apps/core/src/http/auth.ts` | Shared dashboard authentication |
| `packages/shared/actions/` | Typed action contracts shared by clients and core |
| `packages/mcp/src/tools/` | Agent-facing wrappers |

Add or change the handler, then run `node scripts/gen-core-routes.mjs`. Don't edit the generated inventory by hand. Runtime plugin routes are registered separately.

Use the running dashboard's origin, printed at startup. Checkout and packaged defaults differ; see [Installation](../getting-started/installation.md#run-the-dashboard).

## Access

Mutating `/api/*` requests (`POST`, `PUT`, `PATCH`, `DELETE`) pass through `dashboardApiGuard` before route dispatch. `requireDashboardAuth` accepts any of:

- An authenticated desktop session.
- A strict same-origin `Origin` matching the request Host.
- `X-DevHub-Secret` matching a configured `DEVHUB_API_SECRET`.

For safe methods, the shared helper also accepts a same-origin Referer. Sensitive GET handlers must call the helper themselves; guarding writes doesn't make every read private. Database routes, for example, authenticate reads too.

Setting the API secret doesn't disable session or origin access. These checks filter browser requests; they aren't a user login or a boundary against local callers that can forge headers. Keep the dashboard local.

Editor pairing has a narrow exception: `POST /api/editor/incoming` can authenticate its short-lived bearer token in the handler. Plugin-management operations have additional local-access and reviewed-bundle requirements. Preserve those checks when changing a route.

## Find a workflow

| Route family | Guide |
| --- | --- |
| `/api/notes/*`, `/api/docs/*`, `/api/tree`, vault history and assets | [Notes and vaults](../architecture/notes-system.md) |
| `/api/tasks/*` | [Tasks](../architecture/tasks.md) and [Plan loop](../guides/plan-loop.md) |
| Task runs, handoffs and evidence | [Task agent handoff](../guides/task-agent-handoff.md) and [Task checks and reviews](../guides/task-checks-and-reviews.md) |
| `/api/agent/*`, `/api/paseo/*` | [Agents (Paseo)](../guides/paseo-agents.md) |
| `/api/agent-usage`, `/api/paseo/plugins?view=usage` | [Agents (Paseo) — AI usage](../guides/paseo-agents.md#ai-usage) |
| `/api/repos/*`, `/api/github/*` | [GitHub and the git client](../integrations/github.md) |
| `/api/db/*` | [Database client](../architecture/database-client.md) |
| `/api/share/*` | [Sharing](../guides/sharing.md) |
| `/api/jobs/*` | [Scheduled jobs](../guides/scheduled-jobs.md) |
| `/api/editor/*` | [Editor and selection chat](../guides/editor.md) |
| `/api/plugins/runtime/*` | [Plugin system](../architecture/plugins.md) and [Plugin actions](../guides/plugin-actions.md) |
| `/api/setup/*`, `/api/status/*`, `/api/scripts/*` | [Setup](../getting-started/setup.md) and [Scripts](scripts.md) |
| `/api/status/mobile` | [Setup — Local access](../getting-started/setup.md#local-access) (phone listener; manage from this computer only) |
| `/api/desktop/ui-context`, `/api/desktop/screenshot` | [MCP server](../architecture/mcp-server.md) (`ui_context_get`, `ui_screenshot`) |
| `/api/notes-media/*` | [Notes and vaults — Assets](../architecture/notes-system.md#assets-and-sharing) |
| `/api/tasks/webpage`, `/api/tasks/ready-prs` | [Task agent handoff](../guides/task-agent-handoff.md#webpage-output) and [Plan loop](../guides/plan-loop.md#5-follow-the-pr) |
| `/api/skills/proposals`, `/api/skills/upstream` | [Skills — Skill proposals](../guides/skills.md#skill-proposals) and [Skills — Where skills live](../guides/skills.md#where-skills-live) |
| `/api/github/prs/merge`, `POST /api/integrations/actions` (`pr.merge`) | [GitHub — Merge](../integrations/github.md#merge) |

For agent access, prefer the matching MCP tool where one exists. Run `npm run mcp:inventory` for the current surface.

## Request handling

Routes usually return JSON; some return redirects, binary content or event streams. Read the handler before depending on a response shape.

Validate paths and bodies at the boundary. Use `withErrorHandler` and `parseBody` from `apps/core/src/lib/api-utils.ts` where appropriate. Preserve task-profile checks, code revisions and request IDs required by the workflow.

A conflict response needs a fresh read or explicit resolution, rather than an automatic retry. A timeout can leave an external write with an uncertain outcome; inspect the destination or saved receipt first.

External commands must use `execExternal`, including a timeout. Inspect `GET /api/status/exec` when a command appears stuck. Long-running actions should expose their existing run/status or event-stream contract instead of holding an unbounded request open.
