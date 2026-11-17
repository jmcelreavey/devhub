"use client";

import { useEffect, useRef } from "react";
import type { NotificationsFeed } from "@shared/notifications/types";
import { notify, notifyPermission } from "@/lib/desktop/bridge";
import { NOTIFY_MIN_MS } from "@/lib/terminal/dock-state";
import { FeedAlertTracker } from "./feed-alerts";

export function useFeedAlerts(feed: NotificationsFeed | undefined, profile: string | undefined) {
  const tracker = useRef<{ profile: string; alerts: FeedAlertTracker } | undefined>(undefined);
  const lastSent = useRef(0);

  useEffect(() => {
    if (!profile) { tracker.current = undefined; return; }
    if (!feed) return;
    if (tracker.current?.profile !== profile) {
      let storage: Storage | undefined;
      try { storage = window.localStorage; }
      catch (error) { console.warn("[notifications] Alert dedupe storage unavailable", error); }
      tracker.current = { profile, alerts: new FeedAlertTracker(profile, storage) };
    }
    const { alerts } = tracker.current;
    alerts.observe(feed.items);
    let disposed = false;
    const timer = window.setTimeout(() => {
      void (async () => {
        const permission = await notifyPermission();
        if (disposed) return;
        const items = alerts.take({
          focused: document.visibilityState === "visible" && document.hasFocus(),
          bellOpen: !!document.querySelector(".notification-bell-pop"),
          location: window.location.href,
        });
        if (permission !== "granted" || !items.length) return;
        lastSent.current = Date.now();
        // Keep task and PR text off the lock screen, as workflow alerts do.
        const agents = items.filter(item => item.source === "agent").length;
        const prs = items.length - agents;
        const body = [
          agents ? `${agents === 1 ? "An agent needs" : `${agents} agents need`} you.` : "",
          prs ? `${prs === 1 ? "A pull request needs" : `${prs} pull requests need`} your attention.` : "",
          "Open the notification bell to review.",
        ].filter(Boolean).join(" ");
        await notify("DevHub needs you", body);
      })().catch((error: unknown) => console.error("[notifications] Feed alert failed", error));
    }, Math.max(0, NOTIFY_MIN_MS - (Date.now() - lastSent.current)));
    return () => { disposed = true; window.clearTimeout(timer); };
  }, [feed, profile]);
}
