import { noteFilePath } from "../../shared/vault/note-codec.ts";
export { noteFilePath };
export {
  readNoteContent as readNote,
  writeNoteContent as writeNote,
} from "../../shared/vault/note-content.ts";

export function docFilePath(path: string): string {
  return path.endsWith(".md") ? path : `${path}.md`;
}
