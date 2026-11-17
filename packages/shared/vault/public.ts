/**
 * Client-safe vault metadata (no node:fs). Used by UI and vault-client.
 */
import { createVaultPathHelpers, type VaultPathHelpers } from "./vault-path.ts";

export type VaultId = "notes" | "docs";

export interface VaultPublicConfig {
  id: VaultId;
  pagePrefix: string;
  apiPrefix: string;
  treeApi: string;
  orderApi: string;
  extension: string;
  treeRefreshEvent: string;
  newItemEvent: string;
  itemLabel: string;
  itemLabelPlural: string;
  paths: VaultPathHelpers;
  supportsAssets: boolean;
  supportsTldrawSearch: boolean;
}

const notesPaths = createVaultPathHelpers({
  pagePrefix: "/notes",
  apiPrefix: "/api/notes",
  extension: ".md",
  legacyExtensions: [".json"],
  treeRefreshEvent: "devhub:notes-tree-changed",
});

const docsPaths = createVaultPathHelpers({
  pagePrefix: "/docs",
  apiPrefix: "/api/docs",
  extension: ".md",
  treeRefreshEvent: "devhub:docs-tree-changed",
});

export const VAULT_PUBLIC: Record<VaultId, VaultPublicConfig> = {
  notes: {
    id: "notes",
    pagePrefix: "/notes",
    apiPrefix: "/api/notes",
    treeApi: "/api/tree",
    orderApi: "/api/note-order",
    extension: ".md",
    treeRefreshEvent: notesPaths.treeRefreshEvent,
    newItemEvent: "devhub:new-note",
    itemLabel: "note",
    itemLabelPlural: "notes",
    paths: notesPaths,
    supportsAssets: true,
    supportsTldrawSearch: true,
  },
  docs: {
    id: "docs",
    pagePrefix: "/docs",
    apiPrefix: "/api/docs",
    treeApi: "/api/docs/tree",
    orderApi: "/api/note-order?vault=docs",
    extension: ".md",
    treeRefreshEvent: docsPaths.treeRefreshEvent,
    newItemEvent: "devhub:new-doc",
    itemLabel: "doc",
    itemLabelPlural: "docs",
    paths: docsPaths,
    supportsAssets: false,
    supportsTldrawSearch: false,
  },
};

export function parseVaultId(raw: string | null | undefined): VaultId {
  if (raw === "docs") return "docs";
  return "notes";
}
