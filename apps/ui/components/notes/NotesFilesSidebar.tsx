"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ChevronLeft, ChevronRight, FolderOpen, Plus, Search, X } from "lucide-react";
import type { ReactNode } from "react";
import { FileTree } from "@/components/FileTree";
import { SectionMenuHint } from "@/components/shell/ContextMenu";
import { ResizeHandle } from "@/components/shell/ResizeHandle";
import { createPersistedBoolStore } from "@/lib/hooks/use-persisted-bool";
import { useIsMobile } from "@/lib/hooks/use-is-mobile";

const STORAGE_KEY = "notes-files-sidebar-collapsed";
const WIDTH_STORAGE_KEY = "notes-files-sidebar-width";
const STORAGE_EVENT = "devhub:notes-files-sidebar-storage";
const usePersistedBool = createPersistedBoolStore(STORAGE_EVENT);

const DEFAULT_WIDTH = 208;
const MIN_WIDTH = 180;
const MAX_WIDTH = 480;
const COLLAPSED_WIDTH = 44;

function readStoredWidth(): number {
  if (typeof window === "undefined") return DEFAULT_WIDTH;
  const stored = localStorage.getItem(WIDTH_STORAGE_KEY);
  const n = stored ? Number(stored) : DEFAULT_WIDTH;
  if (!Number.isFinite(n)) return DEFAULT_WIDTH;
  return Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, n));
}

function subscribeStoredWidth(callback: () => void): () => void {
  window.addEventListener(STORAGE_EVENT, callback);
  window.addEventListener("storage", callback);
  return () => {
    window.removeEventListener(STORAGE_EVENT, callback);
    window.removeEventListener("storage", callback);
  };
}

export function NotesFilesSidebar({
  search,
  onSearch,
  onNew,
  children,
}: {
  search: string;
  onSearch: (q: string) => void;
  onNew: () => void;
  /** Replaces the raw file tree. Notes pass an area-grouped nav instead. */
  children?: ReactNode;
}) {
  const isMobile = useIsMobile();
  const [collapsed, setCollapsed] = usePersistedBool(STORAGE_KEY, isMobile);
  const storedWidth = useSyncExternalStore(subscribeStoredWidth, readStoredWidth, () => DEFAULT_WIDTH);
  const [resizingWidth, setResizingWidth] = useState<number | null>(null);
  const dragging = useRef(false);
  const expandedWidth = resizingWidth ?? storedWidth;
  const expandedWidthRef = useRef(expandedWidth);

  useEffect(() => {
    expandedWidthRef.current = expandedWidth;
  }, [expandedWidth]);

  const width = collapsed ? COLLAPSED_WIDTH : expandedWidth;
  const mobileDrawer = isMobile && !collapsed;
  const layoutWidth = mobileDrawer ? COLLAPSED_WIDTH : width;
  const sidebarRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!mobileDrawer) return;
    const previousFocus = document.activeElement;
    sidebarRef.current?.querySelector<HTMLInputElement>("input")?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (event.key === "Escape") setCollapsed(true);
      if (event.key !== "Tab") return;
      const focusable = [...(sidebarRef.current?.querySelectorAll<HTMLElement>("a[href], button:not(:disabled), input:not(:disabled)") ?? [])]
        .filter((element) => element.getClientRects().length > 0);
      const first = focusable[0];
      const last = focusable.at(-1);
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first?.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus();
    };
  }, [mobileDrawer, setCollapsed]);

  const toggle = () => setCollapsed((prev) => !prev);

  const handleResizeStart = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    dragging.current = true;
    const startX = e.clientX;
    const startWidth = expandedWidthRef.current;

    const shield = document.createElement("div");
    shield.style.cssText = "position:fixed;inset:0;z-index:var(--z-shield);cursor:col-resize;";
    document.body.appendChild(shield);

    let nextWidth = startWidth;
    const onMove = (ev: MouseEvent) => {
      if (!dragging.current) return;
      nextWidth = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, startWidth + (ev.clientX - startX)));
      setResizingWidth(nextWidth);
    };
    const onUp = () => {
      dragging.current = false;
      localStorage.setItem(WIDTH_STORAGE_KEY, String(nextWidth));
      window.dispatchEvent(new Event(STORAGE_EVENT));
      setResizingWidth(null);
      shield.remove();
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
    };
    shield.addEventListener("mousemove", onMove);
    shield.addEventListener("mouseup", onUp);
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
  }, []);

  return (
    <>
      {mobileDrawer ? (
        <div
          className="modal-backdrop fixed inset-0 z-[9550]"
          style={{ background: "var(--scrim-strong)" }}
          onClick={() => setCollapsed(true)}
          aria-hidden
        />
      ) : null}
      <aside
        ref={sidebarRef}
        role={mobileDrawer ? "dialog" : undefined}
        aria-modal={mobileDrawer || undefined}
        aria-label={mobileDrawer ? "Browse notes" : undefined}
        onClick={(event) => {
          if (mobileDrawer && event.target instanceof Element && event.target.closest("a[href]")) setCollapsed(true);
        }}
        className="relative flex shrink-0 flex-col border-r overflow-hidden"
        style={{
          width: layoutWidth,
          minWidth: layoutWidth,
          background: "var(--bg-surface)",
          borderColor: "var(--border)",
          transition: "none",
          ...(mobileDrawer
            ? {
                position: "fixed",
                left: 0,
                top: "var(--mobile-topbar-h, 48px)",
                bottom: "env(safe-area-inset-bottom, 0px)",
                zIndex: 9600,
                width: "min(88vw, 320px)",
                minWidth: "min(88vw, 320px)",
                boxShadow: "var(--shadow-lg)",
              }
            : {}),
        }}
      >
      {collapsed ? (
        <div className="flex flex-1 min-h-0 flex-col items-center py-2 gap-1">
          <button
            type="button"
            onClick={toggle}
            className="flex min-h-11 w-full items-center justify-center text-text-muted"
            title="Browse notes"
            aria-label="Browse notes"
          >
            <FolderOpen size={18} aria-hidden />
          </button>
          <button
            type="button"
            onClick={onNew}
            className="flex items-center justify-center rounded p-1.5 text-accent"
            title="New note"
            aria-label="New note"
          >
            <Plus size={14} strokeWidth={2.5} aria-hidden />
          </button>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <NotesSidebarHeader onNew={onNew} search={search} onSearch={onSearch} />
          <div className="min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto">
            {children ?? <FileTree search={search} />}
          </div>
        </div>
      )}

      {!collapsed && !isMobile ? (
        <ResizeHandle
          axis="e"
          onMouseDown={handleResizeStart}
          title="Drag to resize"
          style={{
            position: "absolute",
            right: 0,
            top: 0,
            bottom: 0,
            width: 6,
            zIndex: 10,
          }}
        />
      ) : null}

      <div
        className="shrink-0 flex items-center justify-center border-t"
        style={{ borderColor: "var(--border)" }}
      >
        <button
          type="button"
          onClick={toggle}
          className="sidebar-collapse-btn"
          title={collapsed ? "Expand files panel" : "Collapse files panel"}
          aria-label={collapsed ? "Expand files panel" : "Collapse files panel"}
        >
          {collapsed ? <ChevronRight size={16} /> : <ChevronLeft size={16} />}
        </button>
      </div>
    </aside>
    </>
  );
}

function NotesSidebarHeader({
  onNew,
  search,
  onSearch,
}: {
  onNew: () => void;
  search: string;
  onSearch: (q: string) => void;
}) {
  return (
    <div className="shrink-0 border-b" style={{ borderColor: "var(--border)" }}>
      <div className="flex items-center justify-between px-3 pt-2 pb-1">
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="text-xs font-semibold text-text-muted">Notes</span>
          <SectionMenuHint />
        </span>
        <button
          type="button"
          onClick={onNew}
          className="text-xs px-1.5 py-0.5 rounded"
          style={{ color: "var(--accent-text, var(--accent))", background: "var(--bg-elevated)" }}
          title="New note"
          aria-label="New note"
        >
          <Plus size={12} aria-hidden />
        </button>
      </div>
      <div className="px-2 pb-2">
        <div
          className="focus-host flex items-center gap-1.5 px-2 py-1 rounded"
          style={{ background: "var(--bg-elevated)" }}
        >
          <Search size={11} style={{ color: "var(--text-subtle)", flexShrink: 0 }} />
          <input
            type="text"
            value={search}
            onChange={(e) => onSearch(e.target.value)}
            placeholder="Filter notes"
            aria-label="Filter notes"
            className="bg-transparent border-none outline-none text-xs w-full text-text"
          />
          {search ? (
            <button type="button" onClick={() => onSearch("")} className="text-text-subtle" aria-label="Clear filter">
              <X size={10} aria-hidden />
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
