import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Context } from "../context.ts";
import { afterEach, expect, it, vi } from "vitest";
import { registerBatchTools } from "./orchestration-batches.ts";
import { batchPrepareInput, batchStartInput, batchControlInput, batchSettingsSchema } from "../../../shared/actions/orchestration-batches.ts";

afterEach(() => vi.unstubAllEnvs());
it("does not let an owned worker reset its depth through batch start/control", async () => {
  const handlers = new Map<string, (input: unknown) => Promise<{ isError?: boolean }>>();
  const server = { registerTool: (name: string, _config: unknown, handler: (input: unknown) => Promise<{ isError?: boolean }>) => handlers.set(name, handler) } as unknown as McpServer;
  const get = vi.fn().mockResolvedValue({ batches: [] }), post = vi.fn();
  registerBatchTools(server, { dashboard: { get, post } } as unknown as Context);
  vi.stubEnv("DEVHUB_AGENT_DEPTH", "2");
  const input = { profile: "legacy", batchId: "11111111-1111-4111-8111-111111111111", revision: 0, confirm: true, modes: [], action: "resume", interruptOwned: false };
  expect((await handlers.get("work_orchestrations_start")!(input)).isError).toBe(true);
  expect((await handlers.get("work_orchestrations_control")!(input)).isError).toBe(true);
  expect(post).not.toHaveBeenCalled();
  expect((await handlers.get("work_orchestrations_read")!({ profile: "legacy" })).isError).not.toBe(true);
  expect(get).toHaveBeenCalledTimes(1);
  vi.stubEnv("DEVHUB_BATCH_ID", input.batchId);
  expect((await handlers.get("work_orchestrations_read")!({ profile: "legacy" })).isError).not.toBe(true);
  expect(get).toHaveBeenLastCalledWith("/api/work/orchestrations", { profile: "legacy", batchId: input.batchId }, 120_000);
  expect((await handlers.get("work_orchestrations_read")!({ profile: "legacy", batchId: "22222222-2222-4222-8222-222222222222" })).isError).toBe(true);
  expect(get).toHaveBeenCalledTimes(2);
});

it("preserves the shared root launch, complete recovery controls and canonical activity over MCP", async () => {
  vi.stubEnv("DEVHUB_AGENT_DEPTH", "0"); vi.stubEnv("DEVHUB_BATCH_ID", "");
  const handlers = new Map<string, (input: unknown) => Promise<{ content: Array<{ text?: string }>; isError?: boolean }>>();
  const server = { registerTool: (name: string, _config: unknown, handler: (input: unknown) => Promise<{ content: Array<{ text?: string }> }>) => handlers.set(name, handler) } as unknown as McpServer;
  const receipt = { id: "11111111-1111-4111-8111-111111111111", revision: 7, profile: "legacy", activity: { scheduler: "Paused — finishing active steps", decision: "idle", activeCount: 1, items: { task: { phase: "Checks", state: "active", step: "npm run verify", reason: "Other items await approval", evidence: [{ label: "Check log", path: "/owned/log" }], recent: [{ at: "2026-11-09T13:00:00.000Z", text: "Owned check started" }] } }, recent: [] }, sourceContexts: { task: { snapshot: { revision: "source", source: { description: "Full source", comments: [{ body: "Full comment" }] } }, briefRevision: "brief" } } };
  const get = vi.fn().mockResolvedValue({ batches: [receipt] }), post = vi.fn().mockResolvedValue(receipt);
  registerBatchTools(server, { dashboard: { get, post } } as unknown as Context);
  const role = { provider: "codex", model: "gpt-6.1-sol", effort: "high" };
  const settings = batchSettingsSchema.parse({ roles: { orchestrator: role, implementer: role, reviewer: { ...role, effort: "max" } }, endpoint: "ready-for-pr", pauseAfterPlan: true, pauseBeforePublication: true });
  const prepare = batchPrepareInput.parse({ profile: "legacy", requestId: receipt.id, selections: [{ kind: "task", id: "task" }, { kind: "jira", id: "FAKE-1" }], settings });
  expect(JSON.parse((await handlers.get("work_orchestrations_prepare")!(prepare)).content[0].text!)).toEqual(receipt);
  expect(post).toHaveBeenLastCalledWith("/api/work/orchestrations/prepare", { ...prepare, depth: 0 }, 120_000);
  const start = batchStartInput.parse({ profile: "legacy", batchId: receipt.id, revision: 7, confirm: true, modes: [{ taskId: "task", mode: "plan-only", repo: "fixture/repo" }] });
  await handlers.get("work_orchestrations_start")!(start);
  expect(post).toHaveBeenLastCalledWith("/api/work/orchestrations/start", { ...start, depth: 0 }, 120_000);
  for (const action of batchControlInput.shape.action.options) {
    const control = batchControlInput.parse({ profile: "legacy", batchId: receipt.id, revision: 7, action, taskId: "task", sourceRevision: "source", briefRevision: "brief", jiraStage: "publication", transitionId: "review", interruptOwned: action === "cancel" });
    expect(JSON.parse((await handlers.get("work_orchestrations_control")!(control)).content[0].text!)).toEqual(receipt);
    expect(post).toHaveBeenLastCalledWith("/api/work/orchestrations/control", { ...control, depth: 0 }, 120_000);
  }
  expect(JSON.parse((await handlers.get("work_orchestrations_read")!({ profile: "legacy", batchId: receipt.id })).content[0].text!)).toEqual({ batches: [receipt] });
  expect(get).toHaveBeenLastCalledWith("/api/work/orchestrations", { profile: "legacy", batchId: receipt.id }, 120_000);
  expect(batchStartInput.safeParse({ ...start, confirm: false }).success).toBe(false);
  expect(batchControlInput.safeParse({ ...start, profile: "../foreign", action: "resume" }).success).toBe(false);
  expect(batchControlInput.safeParse({ ...start, revision: -1, action: "resume" }).success).toBe(false);
});
