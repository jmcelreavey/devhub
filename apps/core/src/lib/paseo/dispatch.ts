import type { PaseoWorkspaceHandle } from "@getpaseo/client";
import type { AgentRun } from "../agent-runs/store";
import { restorePaseoWorkspaceIfArchived, withPaseo, type PaseoSession } from "./client";
import type { PaseoLaunch } from "./launch";
import { observedBatchRuntime } from "./runtime";
import { openPaseoWorktree } from "./workspaces";

export interface PaseoStart {
  agentId: string;
  /** clientMessageId on the submitted user message — how reconcile finds this run's turn. */
  messageId: string;
  /** Workspace DevHub pinned for this run; reconcile releases it when the task moves on. */
  pinnedWorkspaceId?: string;
}

/** Plan and implement chats are the live part of a task, so they get a pinned workspace of their own. */
function isPinnedTaskRun(run: AgentRun): boolean {
  const activity = run.spec.activity;
  return Boolean(activity?.taskId) && (activity?.action === "plan" || activity?.action === "implement");
}

/** Best effort: the prompt already went out, so a failed pin must not fail the run. A user's own pin is left alone. */
async function pinWorkspace(daemon: PaseoSession["daemon"], workspace: PaseoWorkspaceHandle): Promise<string | undefined> {
  if (workspace.current()?.pinnedAt) return undefined;
  try {
    await daemon.setWorkspacePinned(workspace.id, true);
    return workspace.id;
  } catch (error) {
    console.warn("[agents] could not pin the task workspace", error);
    return undefined;
  }
}

function logPaseoTiming(step: string, started: number): void {
  console.info(`[agent-dispatch] ${step} ${Math.round(performance.now() - started)}ms`);
}

/** Creates the agent with its first prompt in one request, or sends a follow-up to an existing one. */
export async function startPaseoAgent(input: { run: AgentRun; launch: PaseoLaunch; prompt: string; resumeAgentId?: string; /** Sent instead of `prompt` when the chat to resume is gone. */ freshPrompt?: string; session?: PaseoSession; onSubmission: (messageId: string) => void; strictRuntime?: { provider: string; model: string; effort: string }; onCreated?: (id: string) => void; onRuntime?: (runtime: { provider: string; model: string; effort: string; verifiedAt: string }) => void }): Promise<PaseoStart> {
  const { run, launch, prompt } = input;
  const messageId = `devhub-${run.spec.id}`;
  const go = async ({ api, daemon }: PaseoSession): Promise<PaseoStart> => {
    const verifyRuntime = async (agentId: string) => {
      if (!input.strictRuntime) return;
      input.onCreated?.(agentId);
      let fetched = await daemon.fetchAgent(agentId);
      const deadline = Date.now() + 15_000;
      while (fetched?.agent.status === "initializing" && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 150));
        fetched = await daemon.fetchAgent(agentId);
      }
      if (!fetched) throw new Error("Actual runtime metadata is unavailable. No task prompt was submitted.");
      const runtime = observedBatchRuntime(fetched.agent);
      input.onRuntime?.(runtime);
      if (runtime.provider !== input.strictRuntime.provider || runtime.model !== input.strictRuntime.model || runtime.effort !== input.strictRuntime.effort) {
        await daemon.cancelAgent(agentId);
        throw new Error(`Runtime model mismatch: requested ${input.strictRuntime.provider}/${input.strictRuntime.model}/${input.strictRuntime.effort}; observed ${runtime.provider}/${runtime.model}/${runtime.effort}. No task prompt was submitted.`);
      }
    };
    let resumedFresh = false;
    if (input.resumeAgentId) {
      const existing = await daemon.fetchAgent(input.resumeAgentId);
      if (existing && !existing.agent.archivedAt && (existing.agent.status === "running" || existing.agent.status === "initializing" || existing.agent.pendingPermissions.length)) {
        throw new Error("The Paseo chat is busy. Wait for its current turn before continuing.");
      }
      let unavailable = existing?.agent.workspaceId
        ? await restorePaseoWorkspaceIfArchived(daemon, existing.agent.workspaceId)
        : existing ? "The Paseo chat has no workspace." : "The Paseo agent no longer exists.";
      if (!unavailable && existing) {
        const current = existing.agent.archivedAt ? (await daemon.fetchAgent(existing.agent.id))?.agent : existing.agent;
        if (current?.archivedAt) unavailable = "The archived Paseo chat could not be restored in its workspace.";
        else if (!current) unavailable = "The Paseo agent no longer exists.";
        else {
          if (current.status === "running" || current.status === "initializing" || current.pendingPermissions.length) {
            throw new Error("The Paseo chat is busy. Wait for its current turn before continuing.");
          }
          const modelId = launch.config.provider.slice(launch.provider.length + 1);
          const modelStarted = performance.now();
          await daemon.applyAgentConfig(current.id, {
            ...(modelId !== "default" ? { modelId } : {}),
            modeId: launch.config.modeId,
            thinkingOptionId: launch.config.thinkingOptionId,
            featureValues: launch.config.featureValues,
          });
          logPaseoTiming("model", modelStarted);
          await verifyRuntime(current.id);
          input.onSubmission(messageId);
          await api.agents.ref(current.id).send(prompt, { messageId });
          return { agentId: current.id, messageId };
        }
      }
      // A missing chat is normal (deleted, Paseo reset, started on another
      // machine): carry on in a new one with the saved context.
      console.info(`[agent-dispatch] ${unavailable ?? "The Paseo chat could not be resumed."} Starting a new chat with the saved context.`);
      resumedFresh = true;
    }
    // DevHub owns these isolated checkouts. Shared checkouts and user titles stay stable.
    const pinTask = isPinnedTaskRun(run);
    const taskRun = Boolean(run.spec.activity?.taskId);
    const workspaceStarted = performance.now();
    const workspace = run.spec.worktree
      ? await openPaseoWorktree({ api, daemon }, { cwd: run.spec.cwd, repoRoot: run.spec.worktree.repoRoot, title: run.spec.title })
      // Each task chat needs a workspace for a durable Paseo link; plan and implement also pin it.
      : taskRun ? await api.workspaces.create({ title: run.spec.title, source: { kind: "directory", path: run.spec.cwd } })
      : undefined;
    logPaseoTiming("workspace", workspaceStarted);
    if (workspace && !workspace.current()?.title) await workspace.setTitle(run.spec.title);
    input.onSubmission(messageId);
    const options = {
      cwd: run.spec.cwd,
      title: run.spec.title,
      config: launch.config,
      ...(input.strictRuntime ? {} : { prompt: resumedFresh && input.freshPrompt ? input.freshPrompt : prompt }),
      env: launch.env,
      autoArchive: false,
      clientMessageId: messageId,
      labels: { devhubRunId: run.spec.id, ...(run.spec.activity?.action ? { devhubAction: run.spec.activity.action } : {}) },
    };
    const modelStarted = performance.now();
    const agent = workspace ? await workspace.agents.create(options) : await api.agents.create(options);
    if (input.strictRuntime) {
      await verifyRuntime(agent.id);
      await api.agents.ref(agent.id).send(prompt, { messageId });
    }
    logPaseoTiming("model", modelStarted);
    const pinStarted = performance.now();
    const pinnedWorkspaceId = workspace && pinTask ? await pinWorkspace(daemon, workspace) : undefined;
    if (workspace && pinTask) logPaseoTiming("pin", pinStarted);
    return { agentId: agent.id, messageId, ...(pinnedWorkspaceId ? { pinnedWorkspaceId } : {}) };
  };
  if (input.session) return go(input.session);
  return withPaseo(go);
}
