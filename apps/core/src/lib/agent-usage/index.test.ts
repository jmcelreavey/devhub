import { afterEach, expect, it, vi } from "vitest";
import { collectAgentUsage, resetAgentUsageCacheForTests, USAGE_CACHE_MS, type UsageCache, type UsageSource } from "./index";
import type { ProviderUsage, UsageProviderId } from "./types";

afterEach(() => {
  resetAgentUsageCacheForTests();
});

function card(id: UsageProviderId, name: string, status: ProviderUsage["status"] = "ok"): ProviderUsage {
  return { id, name, status, meters: [], spend: [] };
}

function cache(): UsageCache {
  return { memory: new Map(), inflight: new Map(), persist: false };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

it("returns fast providers without waiting for a hanging one", async () => {
  const hanging = deferred<ProviderUsage>();
  const started = Date.now();
  const sources: UsageSource[] = [
    { id: "claude", name: "Claude", load: async () => card("claude", "Claude") },
    { id: "experiential", name: "Experiential Labs", load: () => hanging.promise },
  ];
  const providers = await collectAgentUsage(sources, { cache: cache(), respondMs: 40 });
  expect(Date.now() - started).toBeLessThan(400);
  expect(providers.map((p) => [p.id, p.status])).toEqual([
    ["claude", "ok"],
    ["experiential", "loading"],
  ]);
  hanging.resolve(card("experiential", "Experiential Labs"));
  await hanging.promise;
});

it("serves stale usage immediately while a slow refresh runs", async () => {
  const store = cache();
  const sources: UsageSource[] = [
    { id: "claude", name: "Claude", load: async () => card("claude", "Claude") },
  ];
  expect((await collectAgentUsage(sources, { cache: store, now: 1_000 })).map((p) => p.status)).toEqual(["ok"]);

  const hanging = deferred<ProviderUsage>();
  const started = Date.now();
  const refreshing: UsageSource[] = [
    { id: "claude", name: "Claude", load: () => hanging.promise },
  ];
  const providers = await collectAgentUsage(refreshing, {
    cache: store,
    now: 1_000 + USAGE_CACHE_MS + 1,
    respondMs: 200,
  });
  expect(Date.now() - started).toBeLessThan(100);
  expect(providers).toMatchObject([card("claude", "Claude")]);
  hanging.resolve(card("claude", "Claude"));
  await hanging.promise;
});

it("waits for an explicit retry even when the provider is slow", async () => {
  const hanging = deferred<ProviderUsage>();
  const sources: UsageSource[] = [
    { id: "experiential", name: "Experiential Labs", load: () => hanging.promise },
  ];
  const store = cache();
  const first = collectAgentUsage(sources, { cache: store, respondMs: 20 });
  const retry = collectAgentUsage(sources, { cache: store, refresh: "experiential", respondMs: 20 });
  hanging.resolve(card("experiential", "Experiential Labs"));
  expect((await first)[0]?.status).toBe("ok");
  expect((await retry)[0]?.status).toBe("ok");
});

it("refreshes all providers despite fresh caches and reports when each reading was fetched", async () => {
  const store = cache();
  const loadClaude = vi.fn(async () => card("claude", "Claude"));
  const loadCodex = vi.fn(async () => card("codex", "Codex"));
  const sources: UsageSource[] = [
    { id: "claude", name: "Claude", load: loadClaude },
    { id: "codex", name: "Codex", load: loadCodex },
  ];
  await collectAgentUsage(sources, { cache: store });
  await collectAgentUsage(sources, { cache: store });
  expect(loadClaude).toHaveBeenCalledTimes(1);
  const refreshed = await collectAgentUsage(sources, { cache: store, refresh: "all" });
  expect(loadClaude).toHaveBeenCalledTimes(2);
  expect(loadCodex).toHaveBeenCalledTimes(2);
  expect(refreshed.map((provider) => provider.refreshedAt)).toEqual(sources.map((source) => new Date(store.memory.get(source.id)!.savedAt).toISOString()));
});

it.each([undefined, "all"])("keeps the last reading while a refresh is pending (%s)", async (refresh) => {
  const store = cache();
  const savedAt = Date.now() - USAGE_CACHE_MS - 1;
  store.memory.set("claude", { value: card("claude", "Claude"), savedAt });
  const pending = deferred<ProviderUsage>();
  const sources: UsageSource[] = [{ id: "claude", name: "Claude", load: () => pending.promise }];
  const stale = await collectAgentUsage(sources, { cache: store, refresh, respondMs: 20 });
  expect(stale[0]).toMatchObject({ refreshedAt: new Date(savedAt).toISOString(), refreshing: true });
  pending.resolve(card("claude", "Claude"));
  await pending.promise;
  const fresh = await collectAgentUsage(sources, { cache: store });
  expect(fresh[0]?.refreshing).not.toBe(true);
  expect(fresh[0]?.refreshedAt).not.toBe(stale[0]?.refreshedAt);
});
