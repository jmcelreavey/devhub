"use client";

import { useEffect, useRef, useState } from "react";
import { AlertTriangle, Bell, Check, CheckCircle2, X } from "lucide-react";
import { useRouter } from "@/lib/navigation";
import { useNotifications } from "@/lib/notifications/use-notifications";
import { requestFeedNotificationPermission } from "@/lib/notifications/permission";
import { useToast } from "@/lib/hooks/use-toast";
import { HoverTip } from "@/components/ui/HoverTip";
import { openInBrowser } from "@/lib/desktop/bridge";
import { relativeAge } from "@/lib/git/overview";
import {
  NOTIFICATION_SOURCE_KEYS,
  NOTIFICATION_SOURCE_TOGGLE_LABELS,
  type Notification,
  type NotificationSource,
  type NotificationSourcePrefs,
} from "@shared/notifications/types";

const SOURCE_LABELS: Record<NotificationSource, string> = {
  github: "PR",
  ci: "CI",
  agent: "Agent",
  datadog: "Datadog",
  plugin: "Plugin",
  "plugin-trust": "Plugin trust",
};
const MAX_ROWS = 30;

function formatItemAge(createdAt: string): string | null {
  const ms = Date.parse(createdAt);
  // 1970-01-01 is used as a sentinel by timeless plugin-trust prompts.
  if (!Number.isFinite(ms) || ms <= 86_400_000) return null;
  return relativeAge(ms);
}

/**
 * The bell is the notifications surface: badge, count, a popover to act on
 * what matters, and the toggles for what surfaces at all. There is no inbox
 * page — this is it, by design.
 */
export function NotificationBell() {
  const feed = useNotifications();
  const toast = useToast();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [prefsSaving, setPrefsSaving] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const data = feed.data;

  useEffect(() => {
    if (!open) return;
    const first =
      ref.current?.querySelector<HTMLButtonElement>("[data-mark-all]:not(:disabled)") ??
      ref.current?.querySelector<HTMLElement>(".notification-bell-title, .notification-bell-toggle input");
    first?.focus();
    const onClick = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { setOpen(false); ref.current?.querySelector<HTMLButtonElement>(".hub-icon-btn")?.focus(); }
    };
    document.addEventListener("mousedown", onClick);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", onClick);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [open]);

  const updateItems = (body: { ids: string[]; action: "read" | "dismiss" | "restore" }) => {
    void feed.update(body).catch(error => {
      toast.error(error instanceof Error ? error.message : "Couldn't update notifications.");
    });
  };

  // One click clears the whole list and sits next to "Mark all seen", so it has to be undoable.
  const dismissAll = () => {
    const ids = items.map(item => item.id);
    updateItems({ ids, action: "dismiss" });
    toast.success(`Dismissed ${ids.length} notification${ids.length === 1 ? "" : "s"}.`, { duration: 7000, action: { label: "Undo", onClick: () => updateItems({ ids, action: "restore" }) } });
  };

  const updatePrefs = async (body: Exclude<Parameters<typeof feed.update>[0], { ids: string[]; action: "read" | "dismiss" | "restore" }>) => {
    setPrefsSaving(true);
    try { await feed.update(body); }
    catch (error) { toast.error(error instanceof Error ? error.message : "Couldn't update notifications."); }
    finally { setPrefsSaving(false); }
  };

  const unread = data?.unread ?? 0;
  const urgent = (data?.items ?? []).some(item => item.severity === "urgent" && !item.read && !item.dismissed);
  const items = (data?.items ?? [])
    .filter(item => !item.dismissed)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, MAX_ROWS);
  const unreadIds = items.filter(item => !item.read).map(item => item.id);

  const openItem = (item: Notification) => {
    setOpen(false);
    if (!item.read) updateItems({ ids: [item.id], action: "read" });
    if (item.link.startsWith("/")) router.push(item.link);
    else void openInBrowser(item.link);
  };

  const toggleOwned = () => void updatePrefs({ ownedReposOnly: !(data?.ownedReposOnly ?? false) });
  const toggleSource = (key: keyof NotificationSourcePrefs) => {
    if (!data) return;
    void updatePrefs({ sources: { [key]: !data.sourcePrefs[key] } });
  };

  const ownedOnly = data?.ownedReposOnly ?? false;

  return (
    <div ref={ref} className="notification-bell">
      <HoverTip label={open ? false : unread ? `Notifications (${unread} unread)` : "Notifications"} pos="bottom-end">
        <button
          type="button"
          className="hub-icon-btn notification-bell-btn"
          aria-expanded={open}
          aria-haspopup="dialog"
          aria-label={unread ? `Notifications, ${unread} unread` : "Notifications"}
          onClick={() => {
            if (!open) void requestFeedNotificationPermission();
            setOpen(v => !v);
          }}
        >
          <Bell size={14} aria-hidden />
          {unread > 0 && <span className="notification-bell-badge" data-urgent={urgent || undefined}>{unread > 99 ? "99+" : unread}</span>}
        </button>
      </HoverTip>
      {open && (
        <div className="notification-bell-pop" role="dialog" aria-label="Notifications">
          <div className="notification-bell-header">
            <div className="notification-bell-header-title">
              <strong>Notifications</strong>
              {unread > 0 && (
                <span className="notification-bell-header-count" data-urgent={urgent || undefined}>
                  {unread} new
                </span>
              )}
            </div>
            <div className="notification-bell-header-actions">
              <button
                type="button"
                className="btn btn-ghost notification-bell-markall"
                data-mark-all
                disabled={unreadIds.length === 0}
                onClick={() => updateItems({ ids: unreadIds, action: "read" })}
              >
                <Check size={11} aria-hidden /> Mark all seen
              </button>
              <button
                type="button"
                className="btn btn-ghost notification-bell-markall"
                disabled={items.length === 0}
                onClick={dismissAll}
              >
                <X size={11} aria-hidden /> Dismiss all
              </button>
            </div>
          </div>
          {feed.error && (
            <div className="notification-bell-degraded" data-tone="danger" role="alert">
              <AlertTriangle size={12} className="notification-bell-degraded-icon" aria-hidden />
              <span>{feed.error.message}</span>
            </div>
          )}
          {!feed.data && !feed.error ? (
            <div className="notification-bell-empty">
              <span>Loading notifications…</span>
            </div>
          ) : null}
          {feed.data && items.length === 0 && (
            <div className="notification-bell-empty" role="status">
              <CheckCircle2 size={18} className="notification-bell-empty-icon" aria-hidden />
              <span className="notification-bell-empty-title">You&apos;re all caught up</span>
              <span className="notification-bell-empty-sub">
                PR reviews, failing checks, finished work, and when an agent needs you land here.
              </span>
            </div>
          )}
          {items.length > 0 && (
            <ul className="notification-bell-list">
              {items.map(item => {
                const age = formatItemAge(item.createdAt);
                return (
                  <li key={item.id} className="notification-bell-row" data-unread={!item.read || undefined}>
                    <span className="notification-bell-dot" data-severity={item.severity} aria-hidden />
                    <button type="button" className="notification-bell-title" onClick={() => openItem(item)}>
                      <span className="notification-bell-title-text">{item.title}</span>
                      <span className="notification-bell-reason">
                        <span className="notification-bell-source" data-severity={item.severity}>
                          {SOURCE_LABELS[item.source]}
                        </span>
                        {item.reason ? <span>{item.reason}</span> : null}
                        {item.repo ? <span className="notification-bell-repo">{item.repo}</span> : null}
                        {age ? <span className="notification-bell-age">{age}</span> : null}
                      </span>
                    </button>
                    <button
                      type="button"
                      className="hub-icon-btn notification-bell-dismiss"
                      aria-label={`Dismiss: ${item.title}`}
                      title="Dismiss"
                      onClick={() => updateItems({ ids: [item.id], action: "dismiss" })}
                    >
                      <X size={12} aria-hidden />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          <div className="notification-bell-toggles" role="group" aria-label="Show">
            <div className="notification-bell-toggles-head">
              <span className="notification-bell-toggles-label">Include in feed</span>
              <label
                className="notification-bell-toggle notification-bell-toggle-scope"
                data-checked={ownedOnly || undefined}
              >
                <input
                  type="checkbox"
                  checked={ownedOnly}
                  disabled={!data || prefsSaving}
                  onChange={toggleOwned}
                />
                <Check size={10} className="notification-bell-toggle-check" aria-hidden />
                <span>Only PRs I own</span>
              </label>
            </div>
            <div className="notification-bell-toggles-grid">
              {NOTIFICATION_SOURCE_KEYS.map(key => {
                const checked = data?.sourcePrefs[key] ?? true;
                return (
                  <label
                    key={key}
                    className="notification-bell-toggle"
                    data-checked={checked || undefined}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={!data || prefsSaving}
                      onChange={() => toggleSource(key)}
                    />
                    <Check size={10} className="notification-bell-toggle-check" aria-hidden />
                    <span>{NOTIFICATION_SOURCE_TOGGLE_LABELS[key]}</span>
                  </label>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
