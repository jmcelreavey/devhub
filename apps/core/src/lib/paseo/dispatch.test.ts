import { describe, expect, it, vi } from "vitest";
import type { AgentRun } from "../agent-runs/store";
import type { PaseoSession } from "./client";
import { startPaseoAgent } from "./dispatch";
import type { PaseoLaunch } from "./launch";

function fixture(archived = false) {
  const agent = {
    id: "existing-agent", status: "closed", archivedAt: archived ? "2026-11-12T16:30:00Z" : null,
    workspaceId: "existing-workspace",
    pendingPermissions: [], persistence: { provider: "codex", sessionId: "saved-thread" },
  };
  const daemon = {
    fetchAgent: vi.fn(async () => ({ agent })),
    inspectWorkspaceRecovery: vi.fn(async () => archived
      ? { kind: "recoverable", workspaceId: agent.workspaceId, workspaceName: "Task", action: "restore", branch: null }
      : { kind: "unavailable", workspaceId: agent.workspaceId, reason: "workspace_not_archived", message: "Already active" }),
    restoreWorkspace: vi.fn(async () => { agent.archivedAt = null; }),
    applyAgentConfig: vi.fn(async () => { if (agent.archivedAt) throw new Error(`Agent is archived: ${agent.id}`); }),
    cancelAgent: vi.fn(async () => {}),
  };
  const send = vi.fn(async () => {});
  const create = vi.fn(async () => ({ id: "new-agent" }));
  const workspace = { id: "new-workspace", current: () => ({ title: "Task" }), agents: { create }, setTitle: vi.fn() };
  const api = { agents: { ref: vi.fn(() => ({ send })), create: vi.fn() }, workspaces: { create: vi.fn(async () => workspace) } };
  const session = { daemon, api } as unknown as PaseoSession;
  const input = {
    run: { spec: { id: "run-resume", cwd: "/repo", title: "Task", activity: { taskId: "task", action: "resume" } } } as AgentRun,
    launch: { provider: "codex", config: { provider: "codex/default" }, env: {}, autoconfirmPermissions: true } satisfies PaseoLaunch,
    prompt: "Continue the task", resumeAgentId: agent.id, session, onSubmission: vi.fn(),
  };
  return { agent, daemon, send, create, workspace, api, input };
}

describe("task follow-up", () => {
  it("records the verified runtime before submitting a resumed batch turn", async () => {
    const f = fixture();
    Object.assign(f.agent, { provider: "codex", model: "gpt-6.1-terra", effectiveThinkingOptionId: "max" });
    const onRuntime = vi.fn();
    await startPaseoAgent({ ...f.input, strictRuntime: { provider: "codex", model: "gpt-6.1-terra", effort: "max" }, onRuntime });
    expect(onRuntime).toHaveBeenCalledWith(expect.objectContaining({ provider: "codex", model: "gpt-6.1-terra", effort: "max" }));
    expect(onRuntime.mock.invocationCallOrder[0]).toBeLessThan(f.send.mock.invocationCallOrder[0]);
  });

  it("refuses to submit a resumed batch turn when the actual runtime differs", async () => {
    const f = fixture();
    Object.assign(f.agent, { provider: "codex", model: "different-model", effectiveThinkingOptionId: "high" });
    await expect(startPaseoAgent({ ...f.input, strictRuntime: { provider: "codex", model: "gpt-6.1-terra", effort: "max" } })).rejects.toThrow("Runtime model mismatch");
    expect(f.send).not.toHaveBeenCalled();
    expect(f.daemon.cancelAgent).toHaveBeenCalledWith(f.agent.id);
  });

  it.each([true, false])("reopens the workspace and continues the same chat when archived=%s", async (archived) => {
    const f = fixture(archived);
    await expect(startPaseoAgent(f.input)).resolves.toEqual({ agentId: "existing-agent", messageId: "devhub-run-resume" });
    expect(f.daemon.restoreWorkspace).toHaveBeenCalledTimes(archived ? 1 : 0);
    expect(f.daemon.applyAgentConfig).toHaveBeenCalledExactlyOnceWith("existing-agent", expect.any(Object));
    expect(f.api.agents.ref).toHaveBeenCalledWith("existing-agent");
    expect(f.send).toHaveBeenCalledExactlyOnceWith("Continue the task", { messageId: "devhub-run-resume" });
    expect(f.create).not.toHaveBeenCalled();
  });

  it("starts a new task chat when the archived workspace's project is gone", async () => {
    const f = fixture(true);
    f.daemon.inspectWorkspaceRecovery.mockResolvedValue({ kind: "unavailable", workspaceId: f.agent.workspaceId, reason: "project_not_found", message: "The project no longer exists." });
    await expect(startPaseoAgent(f.input)).resolves.toEqual({ agentId: "new-agent", messageId: "devhub-run-resume" });
    expect(f.daemon.restoreWorkspace).not.toHaveBeenCalled();
    expect(f.send).not.toHaveBeenCalled();
    expect(f.api.workspaces.create).toHaveBeenCalledOnce();
    expect(f.create).toHaveBeenCalledWith(expect.objectContaining({ autoArchive: false, prompt: "Continue the task" }));
  });

  it("still refuses a busy conversation", async () => {
    const f = fixture(false);
    f.agent.status = "running";
    await expect(startPaseoAgent(f.input)).rejects.toThrow("busy");
    expect(f.daemon.inspectWorkspaceRecovery).not.toHaveBeenCalled();
    expect(f.send).not.toHaveBeenCalled();
  });

  it("creates an openable workspace for a new PR feedback chat without archiving it", async () => {
    const f = fixture();
    const run = { spec: { id: "resolve-run", cwd: "/repo", title: "Resolve PR", activity: { taskId: "task", action: "resolve-pr-feedback" } } } as AgentRun;
    await expect(startPaseoAgent({ ...f.input, run, resumeAgentId: undefined })).resolves.toEqual({ agentId: "new-agent", messageId: "devhub-resolve-run" });
    expect(f.api.workspaces.create).toHaveBeenCalledWith({ title: "Resolve PR", source: { kind: "directory", path: "/repo" } });
    expect(f.create).toHaveBeenCalledWith(expect.objectContaining({ autoArchive: false, prompt: "Continue the task" }));
  });

  it("starts a new chat with the saved context when a plain follow-up's chat is gone", async () => {
    // Sessions live on the machine that ran them; continuing from another one must not fail.
    const f = fixture();
    f.daemon.fetchAgent.mockResolvedValue(null as never);
    const run = { spec: { id: "followup-run", cwd: "/repo", title: "↳ Ask" } } as AgentRun;
    const created = { id: "fresh-agent" };
    f.api.agents.create.mockResolvedValue(created as never);
    await expect(startPaseoAgent({ ...f.input, run, freshPrompt: "Earlier context, then: Continue" }))
      .resolves.toEqual({ agentId: "fresh-agent", messageId: "devhub-followup-run" });
    expect(f.send).not.toHaveBeenCalled();
    expect(f.api.agents.create).toHaveBeenCalledWith(expect.objectContaining({ prompt: "Earlier context, then: Continue" }));
  });
});
