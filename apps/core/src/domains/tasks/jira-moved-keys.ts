import { getTicket } from "../../lib/jira/client";

/**
 * Jira gives a ticket a new key when it moves project (PTF-5509 → BI-8703). The old key still
 * resolves, so a task that stored it keeps working, but a list of current tickets no longer matches it.
 */
const MOVED_TTL_MS = 24 * 60 * 60 * 1000;
const SAME_TTL_MS = 6 * 60 * 60 * 1000;
// Jira was unreachable or the ticket is gone: look again soon without asking on every request.
const UNKNOWN_TTL_MS = 10 * 60 * 1000;
const CONCURRENCY = 6;

interface Resolved { current: string | null; expires: number }
const resolved = new Map<string, Resolved>();
const inflight = new Map<string, Promise<void>>();

/** The ticket's key today, from what has been resolved so far. Unresolved keys come back unchanged. */
export function currentJiraKey(key: string): string {
  return resolved.get(key)?.current ?? key;
}

async function resolve(key: string, lookup: typeof getTicket): Promise<void> {
  let current: string | null = null;
  try {
    current = (await lookup(key))?.key ?? null;
  } catch (error) {
    console.warn(`[jira] could not check whether ${key} has moved`, error);
  }
  const ttl = current === null ? UNKNOWN_TTL_MS : current === key ? SAME_TTL_MS : MOVED_TTL_MS;
  resolved.set(key, { current, expires: Date.now() + ttl });
}

/**
 * Look up the keys that are due a check. Waits at most `waitMs`; slower lookups finish in the
 * background and apply to the next read, so a cold start never holds a page on Jira.
 */
export async function refreshMovedJiraKeys(keys: Iterable<string>, waitMs: number, lookup: typeof getTicket = getTicket): Promise<void> {
  const now = Date.now();
  const due = [...new Set(keys)].filter((key) => (resolved.get(key)?.expires ?? 0) <= now && !inflight.has(key));
  let next = 0;
  const worker = async () => {
    while (next < due.length) {
      const key = due[next++];
      const work = resolve(key, lookup).finally(() => inflight.delete(key));
      inflight.set(key, work);
      await work;
    }
  };
  // Lookups an earlier call left running count too, or this read would miss what they are about to learn.
  const earlier = [...inflight.values()];
  const workers = Array.from({ length: Math.min(CONCURRENCY, due.length) }, worker);
  const pending = Promise.all([...earlier, ...workers]);
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([pending, new Promise<void>((done) => { timer = setTimeout(done, waitMs); })]);
  clearTimeout(timer);
}

/** Test seam. */
export function resetMovedJiraKeys(): void {
  resolved.clear();
  inflight.clear();
}
