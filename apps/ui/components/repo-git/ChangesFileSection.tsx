"use client";

import { ChevronDown, ChevronRight, Folder } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { isUnmergedFile, looksLikeDirectoryPath } from "../../../../packages/shared/ui-lib/repos/git-parsers";
import type { StatusFile } from "./shared";

export type FileGrouping = "flat" | "folders";
export const FILE_GROUPINGS: readonly FileGrouping[] = ["flat", "folders"];

/** File rows render a chunk at a time — a 46k-change repo must not freeze the tab. */
const FILE_LIST_CHUNK = 300;
/** Past this many rows, folders start collapsed so the list opens as an outline. */
const COLLAPSE_BY_DEFAULT_OVER = 200;

interface StatusBadge {
  letter: string;
  kind: "added" | "modified" | "deleted" | "renamed" | "conflict";
  title: string;
}

/**
 * One letter per row, for the side of the change this list shows. Porcelain's
 * raw pair (`??`, `MM`, `AD`) describes both sides at once, which reads as
 * noise in a list that is already split into staged and unstaged.
 */
function statusBadge(file: StatusFile, staged: boolean): StatusBadge {
  if (isUnmergedFile(file)) return { letter: "!", kind: "conflict", title: "In conflict" };
  if (file.untracked) return { letter: "U", kind: "added", title: "Untracked: a new file git is not following yet" };
  const letter = (staged ? file.indexStatus : file.worktreeStatus) || file.status.slice(0, 1) || "M";
  switch (letter) {
    case "A":
      return { letter, kind: "added", title: "Added" };
    case "D":
      return { letter, kind: "deleted", title: "Deleted" };
    case "R":
      return { letter, kind: "renamed", title: "Renamed" };
    case "C":
      return { letter, kind: "renamed", title: "Copied" };
    default:
      return { letter, kind: "modified", title: letter === "T" ? "Type changed" : "Modified" };
  }
}

/** Files a row stands for: an untracked directory counts every file inside it. */
function fileWeight(file: StatusFile): number {
  return file.fileCount ?? 1;
}

function parentDir(filePath: string): string {
  const trimmed = filePath.replace(/\/+$/, "");
  const slash = trimmed.lastIndexOf("/");
  return slash === -1 ? "" : trimmed.slice(0, slash);
}

function baseName(filePath: string): string {
  const trimmed = filePath.replace(/\/+$/, "");
  const name = trimmed.slice(trimmed.lastIndexOf("/") + 1);
  return filePath.endsWith("/") ? `${name}/` : name;
}

interface FileGroup {
  dir: string;
  files: StatusFile[];
  weight: number;
}

function groupByFolder(files: StatusFile[]): FileGroup[] {
  const groups = new Map<string, FileGroup>();
  for (const file of files) {
    const dir = parentDir(file.path);
    const group = groups.get(dir) ?? { dir, files: [], weight: 0 };
    group.files.push(file);
    group.weight += fileWeight(file);
    groups.set(dir, group);
  }
  return [...groups.values()].sort((a, b) => a.dir.localeCompare(b.dir));
}

type Row = { kind: "group"; group: FileGroup; collapsed: boolean } | { kind: "file"; file: StatusFile; grouped: boolean };

export function ChangesFileSection({
  title,
  files,
  selected,
  selectStaged,
  onSelect,
  actions,
  headerAction,
  dropStage,
  dropOver = false,
  onRowDragStart,
  onRowContextMenu,
  grouping,
  groupAction,
}: {
  title: string;
  files: StatusFile[];
  selected: { path: string; staged: boolean } | null;
  selectStaged: boolean;
  onSelect: (path: string) => void;
  actions: (path: string) => ReactNode;
  headerAction?: ReactNode;
  /** Set when this section accepts dragged file rows. */
  dropStage?: "staged" | "unstaged";
  dropOver?: boolean;
  onRowDragStart?: (event: React.PointerEvent, file: StatusFile) => void;
  onRowContextMenu?: (event: React.MouseEvent, file: StatusFile) => void;
  grouping: FileGrouping;
  /** Stage or unstage a whole folder from its header. */
  groupAction?: { label: string; symbol: string; disabled: boolean; run: (paths: string[]) => void };
}) {
  const [renderLimit, setRenderLimit] = useState(FILE_LIST_CHUNK);
  /** Folders the user flipped away from the default (open, or closed for big lists). */
  const [toggled, setToggled] = useState<ReadonlySet<string>>(() => new Set());
  const collapsedByDefault = files.length > COLLAPSE_BY_DEFAULT_OVER;
  const total = useMemo(() => files.reduce((sum, file) => sum + fileWeight(file), 0), [files]);

  const rows = useMemo((): Row[] => {
    if (grouping === "flat") return files.map((file) => ({ kind: "file", file, grouped: false }));
    const out: Row[] = [];
    for (const group of groupByFolder(files)) {
      // A folder holding one change is just that file; a header would double the rows.
      if (group.files.length === 1 && !collapsedByDefault) {
        out.push({ kind: "file", file: group.files[0]!, grouped: false });
        continue;
      }
      const collapsed = collapsedByDefault !== toggled.has(group.dir);
      out.push({ kind: "group", group, collapsed });
      if (!collapsed) for (const file of group.files) out.push({ kind: "file", file, grouped: true });
    }
    return out;
  }, [files, grouping, collapsedByDefault, toggled]);

  const shown = rows.length > renderLimit ? rows.slice(0, renderLimit) : rows;
  const hidden = rows.length - shown.length;

  function toggleGroup(dir: string) {
    setToggled((prev) => {
      const next = new Set(prev);
      if (!next.delete(dir)) next.add(dir);
      return next;
    });
  }

  return (
    <div
      className="repo-git-file-section"
      data-drop-stage={dropStage}
      data-drop-over={dropOver || undefined}
    >
      <div className="repo-git-section-label">
        <span>{title}</span>
        <span className="repo-git-section-label-end">
          {headerAction}
          <span
            className="badge badge-muted"
            title={
              total === files.length
                ? `${total.toLocaleString()} file${total === 1 ? "" : "s"}`
                : `${total.toLocaleString()} files in ${files.length.toLocaleString()} rows: a new folder counts every file inside it`
            }
          >
            {total.toLocaleString()}
          </span>
        </span>
      </div>
      {files.length === 0 ? (
        <div className="repo-git-empty-sm">Nothing here</div>
      ) : (
        shown.map((row) => {
          if (row.kind === "group") {
            const { group, collapsed } = row;
            return (
              <div key={`${title}:group:${group.dir}`} className="repo-git-file-group">
                <button
                  type="button"
                  className="repo-git-file-group-toggle"
                  aria-expanded={!collapsed}
                  onClick={() => toggleGroup(group.dir)}
                >
                  {collapsed ? <ChevronRight size={11} aria-hidden /> : <ChevronDown size={11} aria-hidden />}
                  <Folder size={11} aria-hidden />
                  <span className="truncate font-mono" title={group.dir || "Repository root"}>
                    {group.dir ? `${group.dir}/` : "(root)"}
                  </span>
                  <span className="repo-git-file-count">{group.weight.toLocaleString()}</span>
                </button>
                {groupAction ? (
                  <div className="repo-git-file-actions">
                    <button
                      type="button"
                      className="btn btn-ghost repo-git-icon-btn"
                      aria-label={`${groupAction.label} ${group.dir || "root"}`}
                      title={`${groupAction.label} ${group.weight.toLocaleString()} file${group.weight === 1 ? "" : "s"} in ${group.dir || "the root"}`}
                      disabled={groupAction.disabled}
                      onClick={() => groupAction.run(group.files.map((file) => file.path))}
                    >
                      {groupAction.symbol}
                    </button>
                  </div>
                ) : null}
              </div>
            );
          }
          const f = row.file;
          const active = selected?.path === f.path && selected.staged === selectStaged;
          const badge = statusBadge(f, selectStaged);
          const isDir = looksLikeDirectoryPath(f.path);
          return (
            <div
              key={`${title}:${f.path}`}
              className="repo-git-file-row"
              data-active={active || undefined}
              data-grouped={row.grouped || undefined}
              data-conflict={isUnmergedFile(f) || undefined}
              onPointerDown={onRowDragStart ? (event) => onRowDragStart(event, f) : undefined}
              onContextMenu={onRowContextMenu ? (event) => onRowContextMenu(event, f) : undefined}
              style={{ touchAction: onRowDragStart ? "none" : undefined }}
            >
              <button type="button" className="repo-git-file-main" onClick={() => onSelect(f.path)}>
                <span className="repo-git-file-status" data-kind={badge.kind} title={badge.title}>
                  {badge.letter}
                </span>
                {isDir ? <Folder size={11} aria-hidden /> : null}
                <span className="truncate font-mono" title={f.path}>
                  {row.grouped ? baseName(f.path) : f.path}
                </span>
                {isDir && f.fileCount !== undefined ? (
                  <span className="repo-git-file-count" title="Files this new folder would add">
                    {f.fileCount.toLocaleString()} file{f.fileCount === 1 ? "" : "s"}
                  </span>
                ) : null}
              </button>
              <div className="repo-git-file-actions">{actions(f.path)}</div>
            </div>
          );
        })
      )}
      {hidden > 0 ? (
        <button
          type="button"
          className="btn btn-ghost repo-git-file-more"
          onClick={() => setRenderLimit((limit) => limit + FILE_LIST_CHUNK)}
        >
          Show {Math.min(FILE_LIST_CHUNK, hidden).toLocaleString()} more ({hidden.toLocaleString()} hidden)
        </button>
      ) : null}
    </div>
  );
}
