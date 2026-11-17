# Shared vault layer

Single source of truth for file-backed **notes** and **docs** (`.md`) vaults. Legacy `.json` notes remain readable.

Used by:

- **Dashboard** — [`apps/ui/lib/vault/`](../../../apps/ui/lib/vault/) extends this layer with note assets, BlockNote search, and browser-only path helpers.
- **MCP server** — [`packages/mcp/src/storage.ts`](../../mcp/src/storage.ts) wraps `VaultStorage` for workspace-scoped note search and assets.

## Dashboard imports

The Vite dashboard lives in `apps/ui/`; the Node server lives in `apps/core/`.

Use relative imports from dashboard code:

```typescript
import { VAULT_PATHS } from "../../packages/shared/vault/vault-routes.ts";
```

Do not use a bare `@shared` alias — Node instrumentation hooks do not resolve it at runtime.

**Client components** must only import client-safe modules (`vault-routes.ts`, `relative-path.ts`, `vault-path.ts`, `vault-codec.ts`) — never `vault-storage.ts` or `index.ts` (those pull in `node:fs`).

MCP and other Node scripts should keep relative imports (`../../../packages/shared/vault/…`).

## Quick start

```typescript
import {
  VaultStorage,
  markdownVaultCodec,
  flattenTree,
  VAULT_PATHS,
} from "../../packages/shared/vault/index.ts";
import { noteMarkdownCodec } from "../../packages/shared/vault/note-codec.ts";

const notes = new VaultStorage("/path/to/notes", noteMarkdownCodec);
const docs = new VaultStorage("/path/to/docs", markdownVaultCodec);

docs.write("architecture/overview", "# Overview\n");
const page = VAULT_PATHS.docs.pageHref("architecture/overview"); // "/docs/architecture/overview"
flattenTree(docs.list()); // MCP-friendly tree lines
```

## Modules

| Module | Purpose |
|--------|---------|
| `vault-storage.ts` | List/read/write/delete/rename + text search |
| `vault-codec.ts` | Codec contract, generic JSON and plain Markdown codecs |
| `note-codec.ts` | Lossless Markdown ↔ BlockNote codec, legacy JSON reads; Node-only |
| `migrate-notes.ts` | Revision-checked vault migration with an exact round-trip preflight |
| `vault-path.ts` | Slug ↔ URL helpers (no `window` / `fetch`) |
| `relative-path.ts` | Resolve relative links in editor content |
| `tree.ts` | Flatten vault trees for MCP list output |
| `content-dirs.ts` | `NOTES_DIR` / `DOCS_DIR` env resolution |

When adding a third vault type, extend `VaultCodec` and register paths in `content-dirs.ts` / dashboard `vault-public.ts` — do not copy storage logic again.
