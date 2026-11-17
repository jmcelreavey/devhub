import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { safeReadJSON, withMutex, writeAtomic } from "../../lib/atomic-write";
import type { Notification, NotificationSourcePrefs } from "../../../../../packages/shared/notifications/types";
import { DEFAULT_NOTIFICATION_SOURCE_PREFS, NOTIFICATION_SOURCE_KEYS, NOTIFICATION_SOURCE_TOGGLE } from "../../../../../packages/shared/notifications/types";

const entry = z.object({
  read: z.string().optional(),
  dismissed: z.string().optional(),
  seen: z.string(),
  version: z.string().optional(),
  createdAt: z.string().optional(),
});
const schema = z.object({ v: z.literal(1), profiles: z.record(z.string(), z.record(z.string(), entry)) });
type State = z.infer<typeof schema>;
type Entry = z.infer<typeof entry>;
const configFile = (name: string) => path.join(os.homedir(), ".config", "devhub", name);
const stateFile = () => configFile("notifications.json");
const prefsFile = () => configFile("ui-prefs.json");
function readState(file: string): State {
  return schema.parse(safeReadJSON<unknown>(file, { v: 1, profiles: {} }));
}

function earlierTime(...times: Array<string | undefined>): string | undefined {
  const valid = times.filter((value): value is string => typeof value === "string" && !Number.isNaN(Date.parse(value)));
  return valid.sort()[0];
}

/** Snapshot events that used to hash a volatile updatedAt into version. Legacy rows have no stored version. */
function isLegacySnapshot(id: string): boolean {
  return id.startsWith("batch:") || /^orch:[^:]+:pr-created$/.test(id);
}

function sameNotificationState(previous: Entry | undefined, item: Notification): boolean {
  if (!previous) return false;
  if (previous.version) return previous.version === item.version;
  return isLegacySnapshot(item.id);
}

export function applyNotificationState(items: Notification[], profile: string, file = stateFile()): Notification[] {
  const stored = readState(file).profiles[profile] ?? {};
  return items.map(item => {
    const previous = stored[item.id];
    const same = sameNotificationState(previous, item);
    const createdAt = same ? earlierTime(previous?.createdAt, previous?.seen, item.createdAt) ?? item.createdAt : item.createdAt;
    return {
      ...item,
      createdAt,
      read: same && previous?.version === undefined ? previous.read != null : previous?.read === item.version,
      dismissed: same && previous?.version === undefined ? previous.dismissed != null : previous?.dismissed === item.version,
    };
  });
}

/** Persist the first-seen time and current state fingerprint so a restart cannot re-emit the same event. */
export async function rememberNotificationEvents(profile: string, items: readonly Notification[], file = stateFile(), now = Date.now()): Promise<void> {
  await withMutex(file, async () => {
    const state = readState(file);
    const stored = new Map(Object.entries(state.profiles[profile] ?? {}));
    let changed = false;
    for (const item of items) {
      const previous = stored.get(item.id);
      const next: Entry = {
        seen: previous?.seen ?? new Date(now).toISOString(),
        version: item.version,
        createdAt: item.createdAt,
        ...(item.read ? { read: item.version } : {}),
        ...(item.dismissed ? { dismissed: item.version } : {}),
      };
      if (previous && previous.version === next.version && previous.createdAt === next.createdAt && previous.read === next.read && previous.dismissed === next.dismissed) continue;
      stored.set(item.id, next);
      changed = true;
    }
    if (!changed) return;
    const cutoff = now - 30 * 86_400_000;
    const bounded = [...stored].filter(([, value]) => Date.parse(value.seen) >= cutoff)
      .sort((a, b) => b[1].seen.localeCompare(a[1].seen)).slice(0, 500);
    state.profiles = { ...state.profiles, [profile]: Object.fromEntries(bounded) };
    await writeAtomic(file, JSON.stringify(state) + "\n");
  });
}

export async function updateNotificationState(profile: string, items: Pick<Notification, "id" | "version">[], ids: string[], action: "read" | "dismiss" | "restore", file = stateFile(), now = Date.now()): Promise<void> {
  await withMutex(file, async () => {
    const state = readState(file);
    const stored = new Map(Object.entries(state.profiles[profile] ?? {}));
    const selected = new Set(ids);
    for (const item of items) {
      const previous = stored.get(item.id);
      if (!previous && !selected.has(item.id)) continue;
      const next = { ...previous, seen: new Date(now).toISOString() };
      if (selected.has(item.id)) {
        if (action === "restore") delete next.dismissed;
        else next[action === "read" ? "read" : "dismissed"] = item.version;
      }
      stored.set(item.id, next);
    }
    const cutoff = now - 30 * 86_400_000;
    const bounded = [...stored].filter(([, value]) => Date.parse(value.seen) >= cutoff)
      .sort((a, b) => b[1].seen.localeCompare(a[1].seen)).slice(0, 500);
    state.profiles = { ...state.profiles, [profile]: Object.fromEntries(bounded) };
    await writeAtomic(file, JSON.stringify(state) + "\n");
  });
}

export function readNeedsYouOwnedReposOnly(file = prefsFile()): boolean {
  return safeReadJSON<{ needsYouOwnedReposOnly?: unknown } | null>(file, null)?.needsYouOwnedReposOnly === true;
}

export function readNotificationSourcePrefs(file = prefsFile()): NotificationSourcePrefs {
  const stored = safeReadJSON<{ notificationSources?: unknown } | null>(file, null)?.notificationSources;
  const prefs = { ...DEFAULT_NOTIFICATION_SOURCE_PREFS };
  if (stored && typeof stored === "object" && !Array.isArray(stored)) {
    for (const key of NOTIFICATION_SOURCE_KEYS) {
      const value = (stored as Record<string, unknown>)[key];
      if (typeof value === "boolean") prefs[key] = value;
    }
  }
  return prefs;
}
/** Merge prefs into ui-prefs.json, preserving every other key (including needsYouOwnedReposOnly). */
export async function writeNotificationSourcePrefs(update: Partial<NotificationSourcePrefs>, file = prefsFile()): Promise<NotificationSourcePrefs> {
  return withMutex(file, async () => {
    const current = safeReadJSON<Record<string, unknown> | null>(file, null);
    const base = current && typeof current === "object" && !Array.isArray(current) ? current : {};
    const sources = { ...readNotificationSourcePrefs(file), ...update };
    await writeAtomic(file, JSON.stringify({ ...base, notificationSources: sources }, null, 2) + "\n");
    return sources;
  });
}
export async function writeNeedsYouOwnedReposOnly(value: boolean, file = prefsFile()): Promise<void> {
  await withMutex(file, async () => {
    const current = safeReadJSON<Record<string, unknown> | null>(file, null);
    const base = current && typeof current === "object" && !Array.isArray(current) ? current : {};
    await writeAtomic(file, JSON.stringify({ ...base, needsYouOwnedReposOnly: value }, null, 2) + "\n");
  });
}

/** When "Only PRs I own" is on, keep authored PR/CI rows and every non-PR source. Peer reviews are hidden. */
export function filterOwnedNotifications(items: Notification[], authoredUrls: ReadonlySet<string> | null): Notification[] {
  if (!authoredUrls) return items;
  return items.filter(item => {
    if (item.source !== "github" && item.source !== "ci") return true;
    const url = item.link.toLowerCase();
    if (!/^https?:\/\/(www\.)?github\.com\//.test(url)) return true;
    return authoredUrls.has(url) || authoredUrls.has(item.id.replace(/^(pr|ci):/i, ""));
  });
}

export function filterBySourcePrefs(items: Notification[], prefs: NotificationSourcePrefs): Notification[] {
  return items.filter(item => prefs[NOTIFICATION_SOURCE_TOGGLE[item.source]]);
}
