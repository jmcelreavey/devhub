import { AsyncLocalStorage } from "node:async_hooks";

interface TaskDirectoryScope { root: string; directory: string }
const scope = new AsyncLocalStorage<TaskDirectoryScope>();
const notesScope = new AsyncLocalStorage<TaskDirectoryScope>();

export function withNotesDirectory<T>(root: string, directory: string, work: () => T): T {
  return notesScope.run({ root, directory }, work);
}

export function scopedNotesDirectory(root: string): string | undefined {
  const current = notesScope.getStore();
  return current?.root === root ? current.directory : undefined;
}

export function withTaskDirectory<T>(root: string, directory: string, work: () => T): T {
  return scope.run({ root, directory }, work);
}

export function scopedTaskDirectory(root: string): string | undefined {
  const current = scope.getStore();
  return current?.root === root ? current.directory : undefined;
}
