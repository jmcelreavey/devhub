export { type TreeEntry } from "./vault.ts";

import { noteMarkdownCodec } from "../../../../../packages/shared/vault/note-codec.ts";
import { searchNotes } from "../../../../../packages/shared/notes-search/search.ts";
import { VaultStorage } from "./vault.ts";

/** Markdown on disk, BlockNote at the editor boundary. Reads legacy JSON until migration. */
export class NotesStorage extends VaultStorage {
  constructor(rootDir: string) {
    super(rootDir, noteMarkdownCodec);
  }

  search(query: string, options?: Parameters<VaultStorage["search"]>[1]) {
    return searchNotes(this.confined(this.root), query, { ...options, includeTldraw: true });
  }

  getAllNoteFiles(): string[] {
    return this.getAllVaultFiles();
  }
}
