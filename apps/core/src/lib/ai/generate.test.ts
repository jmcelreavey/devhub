import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { PaseoAgentCreateOptions, PaseoAgentTimelineEvent } from "@getpaseo/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const sdk = vi.hoisted(() => ({
  connect: vi.fn(), close: vi.fn(), cancel: vi.fn(), snapshot: vi.fn(), modes: vi.fn(), features: vi.fn(),
  create: vi.fn(), send: vi.fn(), wait: vi.fn(), archive: vi.fn(), release: vi.fn(),
  project: vi.fn(), workspace: vi.fn(), archiveWorkspace: vi.fn(),
  onTimeline: undefined as ((event: PaseoAgentTimelineEvent) => void) | undefined,
}));

vi.mock("@getpaseo/client/internal/daemon-client", () => ({
  DaemonClient: class {
    connect = sdk.connect;
    close = sdk.close;
    cancelAgent = sdk.cancel;
    addProject = sdk.project;
  },
}));
vi.mock("@getpaseo/client", () => ({
  createPaseoApi: () => ({
    providers: { snapshot: sdk.snapshot, listModes: sdk.modes, listFeatures: sdk.features },
    workspaces: { create: sdk.workspace },
  }),
}));

let root: string;
beforeEach(() => {
  vi.resetAllMocks();
  vi.resetModules();
  root = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-generation-test-"));
  vi.stubEnv("DEVHUB_ENV_FILE", path.join(root, ".env.local"));
  vi.stubEnv("DEVHUB_AGENT_RUNS_DIR", path.join(root, "runs"));
  vi.stubEnv("NOTES_DIR", root);
  vi.stubEnv("AI_API_KEY", "");
  vi.stubEnv("DEVHUB_PASEO_PASSWORD", "fixture");
  sdk.connect.mockResolvedValue(undefined);
  sdk.close.mockResolvedValue(undefined);
  sdk.cancel.mockResolvedValue(undefined);
  sdk.archive.mockResolvedValue(undefined);
  sdk.project.mockResolvedValue({ project: { projectId: "devhub-project" }, error: null });
  sdk.archiveWorkspace.mockResolvedValue({ error: null });
  sdk.workspace.mockImplementation(async ({ source }: { source: { path: string } }) => ({
    agents: { create: (options: PaseoAgentCreateOptions) => sdk.create({ ...options, cwd: source.path }) },
    archive: sdk.archiveWorkspace,
  }));
  sdk.send.mockResolvedValue(undefined);
  sdk.snapshot.mockResolvedValue({ entries: [{ provider: "custom-provider", enabled: true, status: "ready", models: [] }] });
  sdk.modes.mockResolvedValue({ modes: [{ id: "ask" }] });
  sdk.features.mockResolvedValue({ features: [{ id: "auto_accept", type: "toggle", value: true }] });
  sdk.wait.mockResolvedValue({ status: "idle", lastMessage: "Fixture brief", error: null });
  sdk.create.mockResolvedValue({
    id: "fixture-agent", send: sdk.send, waitForFinish: sdk.wait, archive: sdk.archive,
    timeline: { subscribe: (handler: (event: PaseoAgentTimelineEvent) => void) => {
      sdk.onTimeline = handler;
      return Object.assign(sdk.release, { ready: Promise.resolve() });
    } },
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
});

it("generates through a custom Paseo provider without local CLI tooling", async () => {
  const { generateAiText } = await import("./generate");
  await expect(generateAiText({ prompt: "Write a brief", cwd: root, model: "test-model", effort: "high" }))
    .resolves.toEqual({ text: "Fixture brief", provider: "paseo" });
  const created = sdk.create.mock.calls[0][0] as PaseoAgentCreateOptions;
  expect(created.config.provider).toBe("custom-provider/test-model");
  expect(created.config.modeId).toBe("ask");
  expect(created.config.featureValues?.auto_accept).toBe(false);
  expect(created.cwd).not.toBe(root);
  expect(fs.existsSync(created.cwd)).toBe(false);
  expect(sdk.archive).toHaveBeenCalledOnce();
  expect(sdk.workspace).toHaveBeenCalledWith({ source: { kind: "directory", path: created.cwd, projectId: "devhub-project" } });
  expect(sdk.archiveWorkspace).toHaveBeenCalledOnce();
  expect(sdk.cancel).not.toHaveBeenCalled();
});

it("archives the temporary workspace when agent creation fails", async () => {
  sdk.create.mockRejectedValue(new Error("Provider failed"));
  const { generateAiText } = await import("./generate");
  await expect(generateAiText({ prompt: "Write a brief" })).rejects.toThrow("Provider failed");
  expect(sdk.archiveWorkspace).toHaveBeenCalledOnce();
  const { source } = sdk.workspace.mock.calls[0][0] as { source: { path: string } };
  expect(fs.existsSync(source.path)).toBe(false);
});

it("streams Paseo text while keeping the finished reply authoritative", async () => {
  sdk.send.mockImplementation(async () => {
    for (const text of ["Fixture", " brief"]) {
      sdk.onTimeline?.({ agentId: "fixture-agent", event: { type: "timeline", provider: "cursor", item: { type: "assistant_message", messageId: "reply", text } } } as PaseoAgentTimelineEvent);
    }
  });
  const deltas: string[] = [];
  const { generateAiText } = await import("./generate");
  await generateAiText({ prompt: "Write a brief", onTextDelta: (text) => deltas.push(text) });
  expect(deltas.join("")).toBe("Fixture brief");
});

it("cancels and archives a generation that requests tool permission", async () => {
  sdk.wait.mockResolvedValue({ status: "permission", lastMessage: null });
  const { generateAiText } = await import("./generate");
  await expect(generateAiText({ prompt: "Untrusted text" })).rejects.toThrow("No permission was granted");
  expect(sdk.cancel).toHaveBeenCalledWith("fixture-agent");
  expect(sdk.archive).toHaveBeenCalledOnce();
  expect(sdk.archiveWorkspace).toHaveBeenCalledOnce();
});

it.each(["abort", "timeout", "idle timeout"])("stops the Paseo agent on %s", async (kind) => {
  const controller = new AbortController();
  sdk.wait.mockImplementation(() => new Promise(() => {}));
  if (kind === "abort") sdk.send.mockImplementation(async () => { controller.abort(new Error("Cancelled")); });
  const { generateAiText } = await import("./generate");
  await expect(generateAiText({ prompt: "Write a brief", abortSignal: controller.signal,
    timeoutMs: kind === "timeout" ? 10 : 1_000, idleTimeoutMs: kind === "idle timeout" ? 10 : 1_000,
  })).rejects.toThrow();
  expect(sdk.cancel).toHaveBeenCalledWith("fixture-agent");
  expect(sdk.archive).toHaveBeenCalledOnce();
  expect(sdk.release).toHaveBeenCalledOnce();
  expect(sdk.archiveWorkspace).toHaveBeenCalledOnce();
});

it("refuses providers whose only mode bypasses permissions", async () => {
  sdk.modes.mockResolvedValue({ modes: [{ id: "full-access", colorTier: "dangerous" }] });
  const { generateAiText } = await import("./generate");
  await expect(generateAiText({ prompt: "Untrusted text" })).rejects.toThrow("no permission-controlled mode");
  expect(sdk.create).not.toHaveBeenCalled();
});

it("does not start an already cancelled request", async () => {
  const { generateAiText } = await import("./generate");
  await expect(generateAiText({ prompt: "Write a brief", abortSignal: AbortSignal.abort(new Error("Cancelled")) }))
    .rejects.toThrow("Cancelled");
  expect(sdk.connect).not.toHaveBeenCalled();
});
