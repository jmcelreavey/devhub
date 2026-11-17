import { afterEach, expect, it, vi } from "vitest";
import { runAutoTick, startStoryboardAutoTicker } from "./auto-ticker";
import { reconcileOrchestrations } from "./orchestrator";
import { reconcileBatches } from "../orchestration-batches/service";

vi.mock("./orchestrator", () => ({ reconcileOrchestrations: vi.fn(async () => []) }));
vi.mock("../orchestration-batches/service", () => ({ reconcileBatches: vi.fn(async () => undefined) }));

afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks(); });

it("keeps a review server from driving live batches through event or HTTP ticks", async () => {
  vi.stubEnv("DEVHUB_STORYBOARD_AUTO", "0");
  startStoryboardAutoTicker();
  await runAutoTick();
  expect(reconcileBatches).not.toHaveBeenCalled();
  expect(reconcileOrchestrations).not.toHaveBeenCalled();
});

it("continues driving batches and standalone tasks on the primary server", async () => {
  vi.stubEnv("DEVHUB_STORYBOARD_AUTO", "1");
  await runAutoTick();
  expect(reconcileBatches).toHaveBeenCalledOnce();
  expect(reconcileOrchestrations).toHaveBeenCalledOnce();
});
