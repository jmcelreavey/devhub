"use client";

import { useEffect } from "react";
import { useLive } from "@/lib/hooks/use-fetch";
import { notify, notifyPermission } from "@/lib/desktop/bridge";
import { useNotifications } from "@/lib/notifications/use-notifications";
import { useFeedAlerts } from "@/lib/notifications/use-feed-alerts";
import { profileKey } from "@shared/tasks/profile-scope";
import type { WorkflowInboxResponse } from "../../../../packages/shared/ui-lib/workflows/inbox";

/** Delivery markers survive reloads; notification bodies never contain task text. */
export function WorkflowNotifications() {
  const feed = useNotifications();
  useFeedAlerts(feed.data, feed.profile);
  const { data } = useLive<WorkflowInboxResponse>(profileKey("/api/tasks/workflow", feed.profile), { refreshWhenHidden: true, keepPreviousData: false });
  useEffect(() => {
    if (!data || !feed.data || !feed.profile || !feed.data.sourcePrefs.agent) return;
    const profile = feed.profile;
    const feedTaskIds = new Set(feed.data.items.filter(item => item.source === "agent").map(item => item.id));
    let disposed = false;
    void (async () => {
      if (await notifyPermission() !== "granted" || disposed) return;
      const pending = data.items.filter(({ workflow }) => !feedTaskIds.has(`task:${workflow.taskId}`) && ["waiting-user", "blocked"].includes(workflow.status) && workflow.seenRevision < workflow.revision);
      const unseen = pending.filter(({ workflow }) => {
        try { return Number(localStorage.getItem(`devhub:workflow-alert:${encodeURIComponent(profile)}:${workflow.taskId}`) ?? 0) < workflow.revision; }
        catch { return false; }
      });
      if (!unseen.length) return;
      for (const { workflow } of unseen) localStorage.setItem(`devhub:workflow-alert:${encodeURIComponent(profile)}:${workflow.taskId}`, String(workflow.revision));
      await notify("DevHub needs you", unseen.length === 1 ? "A task has an update. Open the Storyboard inbox to review it." : unseen.length + " tasks have updates. Open the Storyboard inbox to review them.");
    })().catch((error: unknown) => console.error("[workflow] Notification delivery failed", error));
    return () => { disposed = true; };
  }, [data, feed.data, feed.profile]);
  return null;
}
