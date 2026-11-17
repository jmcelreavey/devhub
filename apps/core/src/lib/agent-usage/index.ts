import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { writeAtomic } from "../atomic-write";
import { loadClaudeUsage } from "./claude";
import { loadCodexUsage } from "./codex";
import { loadCopilotUsage } from "./copilot";
import { loadCursorUsage } from "./cursor";
import { loadExperientialUsage } from "./experiential";
import { loadOpenCodeGoUsage } from "./opencode-go";
import { loadOpenRouterUsage } from "./openrouter";
import { loadVercelUsage } from "./vercel";
import { loadZaiUsage } from "./zai";
import { UsageLoadError } from "./load-error";
import type { ProviderUsage, UsageProviderId } from "./types";

export const USAGE_CACHE_MS = 5 * 60_000;
const USAGE_ERROR_CACHE_MS = 30_000;
/** How long an uncached request waits for slow providers before returning the rest as loading. */
export const USAGE_RESPOND_MS = 1_000;

export type UsageLoader = () => Promise<ProviderUsage | null>;
export type UsageSource = { id: UsageProviderId; name: string; load: UsageLoader };

const sources: UsageSource[] = [
  { id: "claude", name: "Claude", load: loadClaudeUsage },
  { id: "codex", name: "Codex", load: () => loadCodexUsage() },
  { id: "opencode-go", name: "OpenCode Go", load: loadOpenCodeGoUsage },
  { id: "experiential", name: "Experiential Labs", load: loadExperientialUsage },
  { id: "cursor", name: "Cursor", load: loadCursorUsage },
  { id: "copilot", name: "GitHub Copilot", load: loadCopilotUsage },
  { id: "openrouter", name: "OpenRouter", load: loadOpenRouterUsage },
  { id: "vercel", name: "Vercel AI Gateway", load: loadVercelUsage },
  { id: "zai", name: "z.ai", load: loadZaiUsage },
];

export interface CachedUsage {
  value: ProviderUsage | null;
  savedAt: number;
}

export interface UsageCache {
  memory: Map<UsageProviderId, CachedUsage>;
  inflight: Map<UsageProviderId, Promise<ProviderUsage | null>>;
  persist?: boolean;
}

const defaultCache: UsageCache = { memory: new Map(), inflight: new Map(), persist: true };
let diskHydrated = false;
let persistTimer: ReturnType<typeof setTimeout> | null = null;

function cachePath(): string {
  return process.env.DEVHUB_AGENT_USAGE_CACHE?.trim() || path.join(os.homedir(), ".cache", "devhub", "agent-usage.json");
}

function hydrateDisk(cache: UsageCache): void {
  if (!cache.persist || diskHydrated) return;
  diskHydrated = true;
  try {
    const raw = JSON.parse(fs.readFileSync(cachePath(), "utf8")) as { providers?: Record<string, CachedUsage> };
    if (!raw.providers || typeof raw.providers !== "object") return;
    for (const [id, entry] of Object.entries(raw.providers)) {
      if (!entry || typeof entry.savedAt !== "number") continue;
      if (cache.memory.has(id as UsageProviderId)) continue;
      cache.memory.set(id as UsageProviderId, entry);
    }
  } catch {
    // Missing or unreadable cache: start empty and refresh from providers.
  }
}

function schedulePersist(cache: UsageCache): void {
  if (!cache.persist) return;
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    persistTimer = null;
    try {
      const providers: Record<string, CachedUsage> = {};
      for (const [id, entry] of cache.memory) {
        // An error is a moment, not a reading: restoring it after a restart would show a failure nobody just saw.
        if (entry.value?.status === "loading" || entry.value?.status === "error") continue;
        providers[id] = entry;
      }
      const file = cachePath();
      fs.mkdirSync(path.dirname(file), { recursive: true });
      // The surrounding try can't see an async failure; unhandled, it would take the core process down.
      writeAtomic(file, JSON.stringify({ providers }) + "\n").catch(() => {});
    } catch {
      // Usage still works without a disk cache.
    }
  }, 50);
}

export function resetAgentUsageCacheForTests(cache = defaultCache): void {
  cache.memory.clear();
  cache.inflight.clear();
  diskHydrated = false;
  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
}

function errorUsage(id: UsageProviderId, name: string, err: unknown): ProviderUsage {
  console.error(`[agent-usage:${id}]`, err);
  return {
    id, name, status: "error", meters: [], spend: [],
    summary: `Couldn't load ${name} usage`,
    message: `Couldn't load ${name} usage. Try again.`,
    reason: err instanceof UsageLoadError ? err.reason : "Unexpected error. The DevHub server log has the details.",
  };
}

function loadingUsage(id: UsageProviderId, name: string): ProviderUsage {
  return {
    id, name, status: "loading", meters: [], spend: [],
    summary: `Loading ${name} usage…`,
    retryable: false,
  };
}

function startLoad(source: UsageSource, cache: UsageCache): Promise<ProviderUsage | null> {
  const existing = cache.inflight.get(source.id);
  if (existing) return existing;
  const promise = source.load().then((value) => {
    cache.memory.set(source.id, { value, savedAt: Date.now() });
    schedulePersist(cache);
    return value;
  }, (err: unknown) => {
    const value = errorUsage(source.id, source.name, err);
    // A failure stays fresh for 30s, not the full five minutes: the next look retries behind the last answer.
    cache.memory.set(source.id, { value, savedAt: Date.now() });
    schedulePersist(cache);
    return value;
  }).finally(() => {
    if (cache.inflight.get(source.id) === promise) cache.inflight.delete(source.id);
  });
  cache.inflight.set(source.id, promise);
  return promise;
}

const unset = Symbol("unset");

async function peekSettled<T>(promise: Promise<T>): Promise<{ settled: true; value: T } | { settled: false }> {
  const value = await Promise.race([promise, Promise.resolve(unset)]);
  return value === unset ? { settled: false } : { settled: true, value: value as T };
}

/**
 * One provider failing or hanging (expired token, slow vendor API) must not blank
 * or block the others. A loader returning null means the provider isn't installed
 * or signed in, so it is left out.
 *
 * Fresh cached values are returned immediately. Stale values are returned while a
 * refresh runs in the background. Uncached providers are waited on for
 * `respondMs`, then shown as loading so the page can render.
 */
export async function collectAgentUsage(
  input: UsageSource[],
  opts: { refresh?: string; now?: number; respondMs?: number; cache?: UsageCache } = {},
): Promise<ProviderUsage[]> {
  const cache = opts.cache ?? defaultCache;
  const now = opts.now ?? Date.now();
  const respondMs = opts.respondMs ?? USAGE_RESPOND_MS;
  hydrateDisk(cache);

  const slots = input.map((source) => {
    if (opts.refresh === "all" || source.id === opts.refresh) {
      const cached = cache.memory.get(source.id);
      return { source, promise: startLoad(source, cache), cached, wait: true };
    }
    const cached = cache.memory.get(source.id);
    const ttl = cached?.value?.status === "error" ? USAGE_ERROR_CACHE_MS : USAGE_CACHE_MS;
    const fresh = cached !== undefined && now - cached.savedAt < ttl;
    if (fresh) return { source, promise: Promise.resolve(cached.value), cached, wait: false };
    const already = cache.inflight.get(source.id);
    return { source, promise: startLoad(source, cache), cached, wait: cached === undefined && !already };
  });

  const waiting = slots.filter((slot) => slot.wait).map((slot) => slot.promise);
  if (waiting.length) {
    await Promise.race([Promise.all(waiting), new Promise<void>((resolve) => setTimeout(resolve, respondMs))]);
  }
  if (opts.refresh) {
    const retry = slots.find((slot) => slot.source.id === opts.refresh);
    if (retry) await retry.promise;
  }

  const results: ProviderUsage[] = [];
  for (const slot of slots) {
    const peeked = await peekSettled(slot.promise);
    const value = peeked.settled
      ? peeked.value
      : slot.cached !== undefined
        ? slot.cached.value
        : loadingUsage(slot.source.id, slot.source.name);
    if (value) {
      const savedAt = cache.memory.get(slot.source.id)?.savedAt;
      results.push({
        ...value,
        ...(savedAt !== undefined && value.status !== "loading" ? { refreshedAt: new Date(savedAt).toISOString() } : {}),
        ...(cache.inflight.has(slot.source.id) ? { refreshing: true } : {}),
      });
    }
  }
  return results;
}

export async function loadAgentUsage(refresh?: string): Promise<ProviderUsage[]> {
  return collectAgentUsage(sources, { refresh });
}
