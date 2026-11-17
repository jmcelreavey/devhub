"use client";

import { isDesktop, notifyPermission, requestNotifyPermission } from "@/lib/desktop/bridge";

const attempted = new Set<string>();

/** Called directly by the bell click so browsers retain the user gesture. */
export async function requestFeedNotificationPermission(): Promise<void> {
  const desktop = isDesktop();
  if (!desktop && (typeof Notification === "undefined" || Notification.permission !== "default")) return;
  const key = `devhub:feed-alert:permission:v1:${desktop ? "desktop" : "browser"}`;
  if (attempted.has(key)) return;
  attempted.add(key);
  try {
    if (localStorage.getItem(key)) return;
    localStorage.setItem(key, "1");
  } catch (error) {
    console.warn("[notifications] Cannot persist permission prompt guard", error);
  }
  if (desktop && await notifyPermission() !== "default") return;
  await requestNotifyPermission();
}
