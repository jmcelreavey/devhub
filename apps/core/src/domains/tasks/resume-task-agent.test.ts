import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ dispatch: vi.fn(), handoff: vi.fn(), raw: vi.fn() }));
vi.mock("../../lib/agent-runs/dispatch", () => ({ dispatchAgentRun: mocks.dispatch, AgentDispatchError: class extends Error {} }));
vi.mock("../../lib/agent-runs/store", () => ({ readAgentRun: mocks.raw, toAgentRunSummary: (run: unknown) => run }));
vi.mock("../../lib/agent-runs/run-files", () => ({ readRunEvents: () => ({ events: [] }) }));
vi.mock("../../lib/paseo/providers", () => ({ listPaseoProviders: async () => [{ id: "codex", ready: true }], defaultPaseoProvider: () => "codex" }));
vi.mock("../../lib/repos/resolution", () => ({ resolveLocalGithubRepos: async () => [] }));
vi.mock("./reconcile-task-agent-sidecar", () => ({ reconcileTaskAgentRunSidecar: async () => undefined }));
vi.mock("./storage", () => ({ ensureTasksMigrated: async () => undefined, getTasks: () => [{ id: "task", text: "Task", startDate: "2026-10-18", links: [{ kind: "pr", href: "https://github.com/acme/app/pull/42" }] }] }));
vi.mock("./task-agent-runs", () => ({ getTaskAgentHandoff: mocks.handoff, isActiveTaskAgentRunStatus: () => false }));
vi.mock("./task-pr-watch", () => ({ handleTaskPrAttention: vi.fn() }));
import { resumeTaskAgent } from "./resume-task-agent";
beforeEach(() => {
  vi.clearAllMocks();
  mocks.raw.mockReturnValue({ spec: { id: "old", provider: "codex", runtime: "legacy-cli", cwd: "/repo", prompt: "Review only. Do not implement.", model: "review-model" }, status: {}, dir: "/runs/old" });
  mocks.handoff.mockReturnValue({ latestRun: { runId: "old", role: "review", status: "failed", provider: "codex" }, handoff: "Previous context" });
  mocks.dispatch.mockResolvedValue({ spec: { id: "new" } });
});
it("recovers the exact failed review with its instructions, role, model and guidance", async () => {
  await resumeTaskAgent({ taskId: "task", date: "2026-10-18", origin: "http://fixture", retryRunId: "old", guidance: "Retry the check" });
  expect(mocks.dispatch.mock.calls[0][0].prompt).toContain("set_status_update");
  expect(mocks.dispatch).toHaveBeenCalledWith(expect.objectContaining({ prompt: expect.stringContaining("Review only. Do not implement.\n\nUser guidance for this retry:\nRetry the check"), model: "review-model", activity: expect.objectContaining({ action: "review" }) }));
});
it("preserves existing default resume behaviour without the new recovery options", async () => {
  await resumeTaskAgent({ taskId: "task", date: "2026-10-18", origin: "http://fixture" });
  expect(mocks.dispatch).toHaveBeenCalledWith(expect.objectContaining({ prompt: expect.stringContaining("RESUME an in-progress DevHub task"), activity: expect.objectContaining({ action: "resume" }), model: undefined }));
});
it("refuses recovery if the failed run was replaced", async () => {
  await expect(resumeTaskAgent({ taskId: "task", date: "2026-10-18", origin: "http://fixture", retryRunId: "stale" })).rejects.toMatchObject({ status: 409 });
  expect(mocks.dispatch).not.toHaveBeenCalled();
});
it("dispatches linked PR feedback resolution even when the prior run has no PR URL", async () => {
  mocks.handoff.mockReturnValue({ latestRun: { runId: "old", role: "implement", status: "done", provider: "codex", attention: { kind: "changes-requested", summary: "Rename the flag" } }, handoff: "Previous context" });
  await resumeTaskAgent({ taskId: "task", date: "2026-10-18", origin: "http://fixture", resolvePrUrl: "https://github.com/acme/app/pull/42" });
  const request = mocks.dispatch.mock.calls[0][0];
  expect(request.prompt).toContain("Use the devhub-resolve-pr-feedback skill");
  expect(request.prompt).toContain("authorised commits and pushes");
  expect(request.prompt).toContain("Ask before posting any reply");
  expect(request.prompt).not.toContain("ask before pushing");
  expect(request.activity.action).toBe("resolve-pr-feedback");
});
it("starts PR feedback resolution in a fresh conversation after a completed QA run", async () => {
  const worktree = { path: "/repo", repoRoot: "/source", branch: "fix/feedback" };
  mocks.raw.mockReturnValue({ spec: { id: "old", provider: "codex", runtime: "paseo", cwd: "/repo", worktree, prompt: "Previous QA instructions", model: "qa-model", activity: { action: "qa" } }, status: { sessionId: "qa-conversation" }, dir: "/runs/old" });
  mocks.handoff.mockReturnValue({ latestRun: { runId: "old", role: "implement", status: "done", provider: "codex", sessionId: "qa-conversation" }, handoff: "Previous context" });

  await resumeTaskAgent({ taskId: "task", date: "2026-10-18", origin: "http://fixture", resolvePrUrl: "https://github.com/acme/app/pull/42" });

  const request = mocks.dispatch.mock.calls[0][0];
  expect(request).not.toHaveProperty("resumeSessionId");
  expect(request).toMatchObject({ cwd: "/repo", inherit: { worktree }, activity: { action: "resolve-pr-feedback" } });
  expect(request.prompt).toContain("Use the devhub-resolve-pr-feedback skill");
});
it("resolves a linked PR's merge conflicts in a fresh chat with permission to finish the merge", async () => {
  const worktree = { path: "/repo", repoRoot: "/source", branch: "fix/conflicts" };
  mocks.raw.mockReturnValue({ spec: { id: "old", provider: "codex", runtime: "paseo", cwd: "/repo", worktree, prompt: "Previous QA instructions" }, status: { sessionId: "qa-conversation" }, dir: "/runs/old" });
  mocks.handoff.mockReturnValue({ latestRun: { runId: "old", status: "done", provider: "codex", sessionId: "qa-conversation" }, handoff: "Previous context" });

  await resumeTaskAgent({ taskId: "task", date: "2026-10-18", origin: "http://fixture", resolvePrUrl: "https://github.com/acme/app/pull/42", resolveMergeConflicts: true });

  const request = mocks.dispatch.mock.calls[0][0];
  expect(request).not.toHaveProperty("resumeSessionId");
  expect(request).toMatchObject({ cwd: "/repo", inherit: { worktree }, activity: { action: "resolve-pr-conflicts" } });
  expect(request.prompt).toContain("pushes to this PR's existing branch, and merging this PR");
  expect(request.prompt).toContain("Never bypass protections");
  expect(request.prompt).toContain("Ask before posting any reply");
  expect(request.prompt).not.toContain("Do not merge");
});
it("retries a failed PR feedback run without reopening its blocked conversation", async () => {
  mocks.raw.mockReturnValue({ spec: { id: "old", provider: "codex", runtime: "paseo", cwd: "/repo", prompt: "Resolve the linked PR feedback.", model: "resolve-model", activity: { action: "resolve-pr-feedback" } }, status: { sessionId: "blocked-conversation" }, dir: "/runs/old" });
  mocks.handoff.mockReturnValue({ latestRun: { runId: "old", role: "implement", status: "failed", provider: "codex", sessionId: "blocked-conversation" }, handoff: "Previous context" });

  await resumeTaskAgent({ taskId: "task", date: "2026-10-18", origin: "http://fixture", retryRunId: "old" });

  const request = mocks.dispatch.mock.calls[0][0];
  expect(request).not.toHaveProperty("resumeSessionId");
  expect(request.activity.action).toBe("resolve-pr-feedback");
  expect(request.title).toContain("Resolve PR");
  expect(request.prompt).toContain("Resolve the linked PR feedback.");
});
it("fixes a linked PR pipeline in a fresh chat without authorising a merge or replies", async () => {
  mocks.raw.mockReturnValue({ spec: { id: "old", provider: "codex", runtime: "paseo", cwd: "/repo", prompt: "Previous QA instructions" }, status: { sessionId: "qa-conversation" }, dir: "/runs/old" });
  mocks.handoff.mockReturnValue({ latestRun: { runId: "old", status: "done", provider: "codex", sessionId: "qa-conversation" }, handoff: "Previous context" });

  await resumeTaskAgent({ taskId: "task", date: "2026-10-18", origin: "http://fixture", resolvePrUrl: "https://github.com/acme/app/pull/42", fixPipeline: true });

  const request = mocks.dispatch.mock.calls[0][0];
  expect(request).not.toHaveProperty("resumeSessionId");
  expect(request.activity.action).toBe("fix-pr-pipeline");
  expect(request.prompt).toContain("Use the devhub-fix-pipeline skill");
  expect(request.prompt).toContain("authorised commits and pushes");
  expect(request.prompt).toContain("Ask before posting any reply");
  expect(request.prompt).toContain("Do not merge");
});
it("refuses an unlinked or different PR before dispatching an agent", async () => {
  await expect(resumeTaskAgent({ taskId: "task", date: "2026-10-18", origin: "http://fixture", resolvePrUrl: "https://example.com/acme/app/pull/42" })).rejects.toMatchObject({ status: 400 });
  await expect(resumeTaskAgent({ taskId: "task", date: "2026-10-18", origin: "http://fixture", resolvePrUrl: "https://github.com/acme/app/pull/43" })).rejects.toMatchObject({ status: 400 });
  mocks.handoff.mockReturnValue({ latestRun: { runId: "old", role: "implement", status: "done", provider: "codex", prUrl: "https://github.com/acme/app/pull/43" }, handoff: "Previous context" });
  await expect(resumeTaskAgent({ taskId: "task", date: "2026-10-18", origin: "http://fixture", resolvePrUrl: "https://github.com/acme/app/pull/42" })).rejects.toMatchObject({ status: 409 });
  expect(mocks.dispatch).not.toHaveBeenCalled();
});
it("requires a linked PR before dispatching a pipeline fix", async () => {
  await expect(resumeTaskAgent({ taskId: "task", date: "2026-10-18", origin: "http://fixture", fixPipeline: true })).rejects.toMatchObject({ status: 400 });
  await expect(resumeTaskAgent({ taskId: "task", date: "2026-10-18", origin: "http://fixture", resolvePrUrl: "https://github.com/acme/app/pull/43", fixPipeline: true })).rejects.toMatchObject({ status: 400 });
  expect(mocks.dispatch).not.toHaveBeenCalled();
});
