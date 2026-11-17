import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CODEX_MODEL_PRICES, loadCodexUsage, refreshCodexModelPrices, resetCodexModelPricesForTests, resetCodexRolloutCacheForTests, responseCostUsd } from "./codex";

let tmp = "";

function writeSession(dir: string, timestamp: string) {
  const day = path.join(dir, "sessions", timestamp.slice(0, 4), timestamp.slice(5, 7), timestamp.slice(8, 10));
  fs.mkdirSync(day, { recursive: true });
  const file = path.join(day, "rollout.jsonl");
  fs.writeFileSync(file, [
    JSON.stringify({ timestamp, type: "turn_context", payload: { model: "gpt-5.5" } }),
    JSON.stringify({ timestamp, type: "token_usage_record", payload: { usage: { input_tokens: 1_000, output_tokens: 500, cached_input_tokens: 0, cache_write_input_tokens: 0 } } }),
  ].join("\n") + "\n");
  return file;
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "codex-usage-"));
  vi.stubEnv("CODEX_HOME", tmp);
  vi.stubEnv("DEVHUB_CODEX_TALLY_CACHE", path.join(tmp, "tallies.json"));
  resetCodexModelPricesForTests();
  resetCodexRolloutCacheForTests();
  writeSession(tmp, new Date().toISOString());
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  fs.rmSync(tmp, { recursive: true, force: true });
});

it("does not block usage on a models.dev refresh when seed prices exist", async () => {
  vi.stubGlobal("fetch", vi.fn(() => new Promise(() => {})));
  const started = Date.now();
  await refreshCodexModelPrices(Date.now() + 48 * 60 * 60 * 1000);
  expect(Date.now() - started).toBeLessThan(100);
});

it("reuses on-disk tallies so a restart does not re-read unchanged rollouts", async () => {
  const spy = vi.spyOn(fs, "createReadStream");
  const first = await loadCodexUsage();
  expect(first.status).toBe("ok");
  const reads = spy.mock.calls.length;
  expect(reads).toBeGreaterThan(0);

  await loadCodexUsage();
  expect(spy.mock.calls.length).toBe(reads);

  resetCodexRolloutCacheForTests();
  const restarted = await loadCodexUsage();
  expect(restarted.status).toBe("ok");
  expect(restarted.spend).toEqual(first.spend);
  expect(spy.mock.calls.length).toBe(reads);
});

it("counts OpenAI usage without including other providers saved in Codex rollouts", async () => {
  const timestamp = new Date().toISOString();
  const file = writeSession(tmp, timestamp);
  for (const model of ["deepseek-v4.1-flash", "gemini-4-argon", "claude-sonnet-5.5", "gpt-future", "gpt-6.1-sol"]) {
    fs.appendFileSync(file, [
      JSON.stringify({ timestamp, type: "turn_context", payload: { model } }),
      JSON.stringify({ timestamp, type: "token_usage_record", payload: { usage: { input_tokens: 1_000, output_tokens: 500 } } }),
    ].join("\n") + "\n");
  }
  const usage = await loadCodexUsage();
  expect(usage.spend.find((spend) => spend.label === "Today")?.amount).toBeCloseTo(0.027);
  expect(usage.message).toContain("gpt-future (1,500 tokens)");
  expect(usage.message).not.toMatch(/deepseek|gemini|claude-sonnet/);
});


it("prices gpt-6.1-sol from the official OpenAI seed", () => {
  expect(CODEX_MODEL_PRICES["gpt-6.1-sol"]).toEqual({ input: 2, cachedInput: 0.1, cacheWrite: 2.5, output: 10 });
  // $2/1M input, $0.10/1M cached, $10/1M output — https://developers.openai.com/api/docs/models/gpt-6.1-sol
  expect(responseCostUsd(CODEX_MODEL_PRICES["gpt-6.1-sol"]!, {
    input_tokens: 1_000_000,
    cached_input_tokens: 0,
    cache_write_input_tokens: 0,
    output_tokens: 1_000_000,
  })).toBe(12);
});

it("shows subscription allowance rather than dollar estimates and discards expired or invalid windows", async () => {
  const now = new Date();
  fs.writeFileSync(path.join(tmp, "auth.json"), JSON.stringify({ auth_mode: "chatgpt" }));
  const file = writeSession(tmp, now.toISOString());
  const reset = Math.floor(now.getTime() / 1000) + 3600;
  const window = { used_percent: 37, window_minutes: 300, resets_at: reset };
  fs.appendFileSync(file, [
    JSON.stringify({ timestamp: now.toISOString(), type: "event_msg", payload: { type: "token_count", rate_limits: { primary: window, secondary: { ...window, used_percent: 14, window_minutes: 10080 } } } }),
    JSON.stringify({ timestamp: new Date(now.getTime() + 1).toISOString(), type: "event_msg", payload: { type: "token_count", rate_limits: { primary: { ...window, used_percent: "bad" } } } }),
  ].join("\n") + "\n");
  const usage = await loadCodexUsage(now);
  expect(usage.billingMode).toBe("subscription");
  expect(usage.spend).toEqual([]);
  expect(usage.meters.map(meter => [meter.label, meter.percent])).toEqual([["5-hour allowance", 37], ["Weekly allowance", 14]]);
  resetCodexRolloutCacheForTests();
  expect((await loadCodexUsage(now)).meters).toEqual(usage.meters);
  expect((await loadCodexUsage(new Date((reset + 1) * 1000))).meters).toEqual([]);
});
