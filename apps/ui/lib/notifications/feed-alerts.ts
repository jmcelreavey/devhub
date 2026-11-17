import type { Notification } from "@shared/notifications/types";

interface AlertContext {
  focused: boolean;
  bellOpen: boolean;
  location: string;
}

function alertId(item: Notification): string {
  // Failing checks change the feed prefix, but this is still the same PR.
  return item.id.replace(/^ci:/, "pr:");
}

function isActionable(item: Notification): boolean {
  return !item.read && !item.dismissed && item.severity !== "info" && ["agent", "github", "ci"].includes(item.source);
}

function isBeingViewed(item: Notification, context: AlertContext): boolean {
  if (!context.focused) return false;
  if (context.bellOpen) return true;
  if (!item.link.startsWith("/")) return false;
  const current = new URL(context.location);
  const target = new URL(item.link, current);
  return target.pathname === current.pathname && [...target.searchParams].every(([key, value]) => current.searchParams.get(key) === value);
}

/** One tracker per mounted profile; only ids are persisted, never notification text. */
export class FeedAlertTracker {
  private initial = true;
  private seen = new Set<string>();
  private acknowledged = new Set<string>();
  private pending = new Map<string, Notification>();
  private storage: Pick<Storage, "getItem" | "setItem"> | undefined;
  private prefix: string;

  constructor(profile: string, storage?: Pick<Storage, "getItem" | "setItem">) {
    this.prefix = `devhub:feed-alert:v1:${encodeURIComponent(profile)}:`;
    this.storage = storage;
  }

  observe(items: readonly Notification[]): void {
    const current = new Map(items.map(item => [alertId(item), item]));
    for (const id of this.pending.keys()) {
      const item = current.get(id);
      if (!item || !isActionable(item)) this.pending.delete(id);
      else this.pending.set(id, item);
    }
    for (const [id, item] of current) {
      if (this.seen.has(id)) {
        // You acknowledged it and it is asking again (same task, second question): that is a new event.
        // A plain version bump is not, and neither is a row that only vanished while its source was down.
        if (item.read || item.dismissed) this.acknowledged.add(id);
        else if (this.acknowledged.delete(id) && isActionable(item)) this.pending.set(id, item);
        continue;
      }
      const key = this.prefix + encodeURIComponent(id);
      let known = false;
      try {
        known = this.storage?.getItem(key) === "1";
        this.storage?.setItem(key, "1");
      } catch (error) {
        console.warn("[notifications] Cannot persist alert dedupe; using memory for this session", error);
        this.storage = undefined;
      }
      this.seen.add(id);
      if (!this.initial && !known && isActionable(item)) this.pending.set(id, item);
    }
    this.initial = false;
  }

  take(context: AlertContext): Notification[] {
    const items = [...this.pending.values()].filter(item => !isBeingViewed(item, context));
    this.pending.clear();
    return items;
  }
}
