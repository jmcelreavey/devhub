"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { BoardCard } from "@shared/ui-lib/storyboard/notes-board-shared";

const STORAGE_KEY = "devhub.work.thread-seen";
/** Your own click writes the note a moment later; that write is not "something changed". */
const OWN_ACTION_GRACE_MS = 2 * 60 * 1000;
const KEEP_MS = 30 * 24 * 60 * 60 * 1000;

type SeenMap = Readonly<Record<string, number>>;

export interface ThreadSeen {
  /** The card changed since you last touched its row (or first saw it). */
  unread: (card: Pick<BoardCard, "taskId" | "updatedAt">) => boolean;
  mark: (taskId: string) => void;
}

function read(): SeenMap {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, number] => typeof entry[1] === "number" && Number.isFinite(entry[1])));
  } catch {
    return {}; // private mode or a corrupt value: start again
  }
}

/**
 * Per-task "last looked" times for the board's unread dot, kept in localStorage.
 * One instance per board: two copies would overwrite each other's marks.
 */
export function useThreadSeen(cards: readonly BoardCard[] | undefined): ThreadSeen {
  // null until storage is read, so first-sight baselines never overwrite stored marks.
  const [seen, setSeen] = useState<SeenMap | null>(null);
  useEffect(() => {
    // Storage is only readable after mount.
    setSeen(read());
  }, []);

  useEffect(() => {
    if (!seen) return;
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(seen));
    } catch {
      // quota or private mode: the marks still apply for this session
    }
  }, [seen]);

  const loaded = seen !== null;
  const idKey = useMemo(() => (cards ?? []).map((card) => card.taskId).join("\n"), [cards]);
  useEffect(() => {
    if (!loaded || !idKey) return;
    const ids = idKey.split("\n");
    const now = Date.now();
    // First sight of a task is its baseline, so only later changes count as unread.
    setSeen((current) => {
      if (!current) return current;
      const live = new Set(ids);
      const missing = ids.filter((id) => current[id] === undefined);
      const expired = Object.keys(current).filter((id) => !live.has(id) && now - current[id] > KEEP_MS);
      if (missing.length === 0 && expired.length === 0) return current;
      const next: Record<string, number> = { ...current };
      for (const id of expired) delete next[id];
      for (const id of missing) next[id] = now;
      return next;
    });
  }, [loaded, idKey]);

  const mark = useCallback((taskId: string) => {
    setSeen((current) => (current ? { ...current, [taskId]: Date.now() } : current));
  }, []);
  const unread = useCallback((card: Pick<BoardCard, "taskId" | "updatedAt">) => {
    const at = seen?.[card.taskId];
    return at !== undefined && Date.parse(card.updatedAt) > at + OWN_ACTION_GRACE_MS;
  }, [seen]);
  return useMemo(() => ({ unread, mark }), [unread, mark]);
}
