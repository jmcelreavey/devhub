"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { useLive } from "@/lib/hooks/use-fetch";
import { profileKey, profileHeaders } from "@shared/tasks/profile-scope";
import type { NotificationsFeed, NotificationSourcePrefs } from "@shared/notifications/types";

export function useNotificationProfile() {
  const identity = useLive<{ active: string }>("/api/tasks/profiles?identity=1", { revalidateOnMount: true, keepPreviousData: false });
  const { mutate } = identity;
  const [switching, setSwitching] = useState(false);
  const retry = useCallback(() => {
    setSwitching(true);
    void mutate().finally(() => setSwitching(false)).catch(() => undefined);
  }, [mutate]);
  useEffect(() => {
    const start = () => { setSwitching(true); void mutate(undefined, { revalidate: false }); };
    window.addEventListener("devhub:task-profile-changing", start);
    window.addEventListener("devhub:task-profile-changed", retry);
    return () => { window.removeEventListener("devhub:task-profile-changing", start); window.removeEventListener("devhub:task-profile-changed", retry); };
  }, [mutate, retry]);
  return { profile: !switching && !identity.error ? identity.data?.active : undefined, error: identity.error, retry };
}

type ItemAction = "read" | "dismiss" | "restore";
type Override = { version: string; action: ItemAction };
type QueuedUpdate = { action: ItemAction; versions: Array<{ id: string; version: string }> };

function feedCounts(items: NotificationsFeed["items"]): Pick<NotificationsFeed, "unread" | "urgent"> {
  return {
    unread: items.filter(item => !item.read && !item.dismissed).length,
    urgent: items.filter(item => item.severity === "urgent" && !item.dismissed).length,
  };
}

/** Apply local read/dismiss actions on top of a feed, even if a late GET arrives first. */
export function applyNotificationOverrides(feed: NotificationsFeed, overrides: ReadonlyMap<string, Override>): NotificationsFeed {
  if (overrides.size === 0) return feed;
  const items = feed.items.map(item => {
    const override = overrides.get(item.id);
    if (!override || override.version !== item.version) return item;
    if (override.action === "restore") return { ...item, dismissed: false };
    if (override.action === "dismiss") return { ...item, dismissed: true };
    return { ...item, read: true };
  });
  return { ...feed, items, ...feedCounts(items) };
}

export function dropAppliedNotificationOverrides(feed: NotificationsFeed, overrides: Map<string, Override>): void {
  for (const [id, override] of overrides) {
    const item = feed.items.find(entry => entry.id === id);
    if (item && item.version !== override.version) { overrides.delete(id); continue; }
    if (!item) continue;
    if (override.action === "read" && item.read) overrides.delete(id);
    if (override.action === "dismiss" && item.dismissed) overrides.delete(id);
    if (override.action === "restore" && !item.dismissed) overrides.delete(id);
  }
}

export function useNotifications() {
  const identity = useNotificationProfile();
  const result = useLive<NotificationsFeed>(profileKey("/api/notifications", identity.profile), { refreshInterval: 60_000, refreshWhenHidden: true, keepPreviousData: false });
  const overridesRef = useRef(new Map<string, Override>());
  const queueRef = useRef<QueuedUpdate[]>([]);
  const drainingRef = useRef<Promise<void> | null>(null);
  const [overrides, setOverrides] = useState<ReadonlyMap<string, Override>>(() => new Map());
  const publish = () => setOverrides(new Map(overridesRef.current));

  const data = identity.profile && result.data ? applyNotificationOverrides(result.data, overrides) : undefined;

  const update = async (body: { ids: string[]; action: ItemAction } | { ownedReposOnly: boolean } | { sources: Partial<NotificationSourcePrefs> }) => {
    if (!identity.profile) throw new Error("Confirm the active profile before changing notifications.");
    const key = profileKey("/api/notifications", identity.profile)!;
    const headers = { "Content-Type": "application/json", ...profileHeaders(identity.profile) };
    if ("ownedReposOnly" in body || "sources" in body) {
      const response = await fetch(key, { method: "PUT", headers, body: JSON.stringify(body) });
      if (!response.ok) throw new Error("Couldn't update notifications. Please try again.");
      await result.mutate();
      return;
    }
    const snapshot = data ?? result.data;
    if (!snapshot) throw new Error("Wait for notifications to load before changing them.");
    const versions = snapshot.items.filter(item => body.ids.includes(item.id)).map(({ id, version }) => ({ id, version }));
    dropAppliedNotificationOverrides(result.data ?? snapshot, overridesRef.current);
    for (const item of versions) overridesRef.current.set(item.id, { version: item.version, action: body.action });
    publish();
    queueRef.current.push({ action: body.action, versions });
    const drain = async (): Promise<void> => {
      if (drainingRef.current) return drainingRef.current;
      const run = (async () => {
        try {
          let firstError: unknown;
          while (queueRef.current.length) {
            const action = queueRef.current[0]!.action;
            const part: QueuedUpdate[] = [];
            queueRef.current = queueRef.current.filter(entry => {
              if (entry.action !== action) return true;
              part.push(entry);
              return false;
            });
            const seen = new Set<string>();
            const merged = part.flatMap(entry => entry.versions).filter(item => {
              if (seen.has(item.id)) return false;
              seen.add(item.id);
              return true;
            });
            try {
              const response = await fetch(key, { method: "POST", headers, body: JSON.stringify({ ids: merged.map(item => item.id), action, versions: merged }) });
              if (!response.ok) throw new Error("Couldn't update notifications. Please try again.");
            } catch (error) {
              for (const item of merged) {
                const override = overridesRef.current.get(item.id);
                if (override && override.version === item.version && override.action === action) overridesRef.current.delete(item.id);
              }
              publish();
              firstError ??= error;
            }
          }
          if (firstError) throw firstError;
        } finally {
          drainingRef.current = null;
        }
        if (queueRef.current.length) return drain();
      })();
      drainingRef.current = run;
      return run;
    };
    await drain();
  };

  return { ...result, profile: identity.profile, data, error: identity.error ?? result.error, retry: identity.error ? identity.retry : () => { void result.mutate(); }, update };
}
