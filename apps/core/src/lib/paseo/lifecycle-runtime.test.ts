import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentRun } from "../agent-runs/store";
import type { PaseoAgent } from "@getpaseo/client";

const fixture = vi.hoisted(() => ({
  run: null as AgentRun | null,
  agent: null as PaseoAgent | null,
  entries: [] as unknown[],
  cancelAgent: vi.fn(),
}));

vi.mock("../atomic-write", () => ({ withMutex: async (_key: string, work: () => unknown) => work() }));
vi.mock("../agent-runs/claims", () => ({ withAgentAdmission: async (work: () => unknown) => work() }));
vi.mock("../agent-runs/store", () => ({
  readAgentRun: () => fixture.run,
  updateAgentRunStatus: (run: AgentRun, patch: Partial<AgentRun["status"]>) => {
    fixture.run = { ...run, status: { ...run.status, ...patch } };
    return fixture.run;
  },
  listAgentRuns: () => [],
  listCapacityRuns: () => [],
}));
vi.mock("../agent-runs/run-files", async (importOriginal) => ({
  ...await importOriginal<typeof import("../agent-runs/run-files")>(),
  appendRunEvent: vi.fn(),
}));
vi.mock("./client", () => ({
  paseoUrl: () => "test-connection",
  withPaseo: async (work: (session: unknown) => unknown) => work({
    daemon: {
      fetchAgent: async () => ({ agent: fixture.agent }),
      fetchAgentTimeline: async () => ({ entries: fixture.entries, hasOlder: false }),
      cancelAgent: fixture.cancelAgent,
    },
  }),
}));

import { reconcilePaseoRun } from "./lifecycle";

beforeEach(() => {
  vi.clearAllMocks();
  fixture.run = {
    dir: "/unused",
    spec: {
      id: "owned-run", runtime: "paseo", batchId: "batch", createdAt: Date.now(),
      provider: "codex", model: "gpt-6.1-terra", reasoningEffort: "max",
      activity: { taskId: "task", action: "implement" },
    },
    status: {
      state: "running", conversationId: "chat", messageId: "owned-message",
      connectionId: "test-connection", eventCount: 0,
    },
  } as unknown as AgentRun;
  fixture.agent = {
    status: "running", provider: "codex", model: "gpt-6.1-terra",
    effectiveThinkingOptionId: "max", pendingPermissions: [],
  } as unknown as PaseoAgent;
  fixture.entries = [{ item: { type: "user_message", text: "Implement", clientMessageId: "owned-message" } }];
});

describe("batch runtime reconciliation", () => {
  it("records the verified runtime for the currently owned turn", async () => {
    const run = await reconcilePaseoRun(fixture.run!);
    expect(run.status).toMatchObject({
      state: "running", actualRuntime: { provider: "codex", model: "gpt-6.1-terra", effort: "max" },
    });
    expect(fixture.cancelAgent).not.toHaveBeenCalled();
  });

  it("still stops a current turn that changes its required model", async () => {
    fixture.agent = { ...fixture.agent!, model: "different-model" };
    const run = await reconcilePaseoRun(fixture.run!);
    expect(run.status).toMatchObject({
      state: "failed", actualRuntime: { model: "different-model" },
      error: expect.stringContaining("actual runtime model/effort changed"),
    });
    expect(fixture.cancelAgent).toHaveBeenCalledExactlyOnceWith("chat");
  });

  it("does not cancel a newer chat turn or rewrite the completed turn's runtime receipt", async () => {
    const recorded = { provider: "codex", model: "gpt-6.1-terra", effort: "max", verifiedAt: "2026-11-16T12:00:00Z" };
    fixture.run!.status.actualRuntime = recorded;
    fixture.agent = { ...fixture.agent!, model: "different-model", effectiveThinkingOptionId: "high" };
    fixture.entries.push(
      { item: { type: "assistant_message", text: "Completed the dependency update.", messageId: "result" } },
      { item: { type: "user_message", text: "Review the completed change", clientMessageId: "newer-message" } },
    );
    const run = await reconcilePaseoRun(fixture.run!);
    expect(run.status).toMatchObject({ state: "completed", resultText: "Completed the dependency update.", actualRuntime: recorded });
    expect(fixture.cancelAgent).not.toHaveBeenCalled();
  });
});
