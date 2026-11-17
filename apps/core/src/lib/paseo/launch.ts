import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getCheckoutRoot, getResourceRoot } from "../content/dirs";
import { readSharedMcpServer, substituteRepoRoot, type Json, type SharedMcpServer } from "../sync/mcp";
import { applyCursorAcpServerOverlay } from "../mcp/cursor-acp-surface";
import type { PaseoAgentConfig } from "@getpaseo/client";
import { applyEffort } from "../../../../../packages/shared/ui-lib/ai/effort";
import { runtimeMcpServers } from "../plugins/runtime-mcp";

type McpServers = NonNullable<PaseoAgentConfig["mcpServers"]>;

/**
 * Full-auto mode per Paseo provider. Cursor's ACP catalog is agent/plan/ask —
 * "agent" still raises permission prompts, so it also needs auto-confirm.
 */
const YOLO_MODE: Record<string, string> = {
  claude: "bypassPermissions",
  codex: "full-access",
  opencode: "build",
  cursor: "agent",
  gemini: "yolo",
  copilot: "allow-all",
};

type Env = NodeJS.ProcessEnv | Record<string, string | undefined>;

/**
 * DevHub tool groups a task run gets. The full catalogue is about 51k tokens of tool definitions, loaded into every
 * chat and re-read every turn; this set is about 31k and covers what the task skills and Auto prompts call (agents
 * stays for the manual review gate's agent_wait and the dock's agent_interactive_* reports). Left out: the board
 * itself and personal tools such as calendar, diagrams, sharing, jobs and plugin toolsets.
 */
export const TASK_RUN_DEVHUB_TOOLSETS = "tasks,notes,plans,repos,terminal,status,recall,docs,db,workspace,search,events,scripts,work,ui,agents";

/** DEVHUB_AGENT_CLI, with the older `chatgpt` alias mapped onto Paseo's `codex`. */
export function resolveBackgroundCli(env: Env = process.env): string {
  const raw = (env.DEVHUB_AGENT_CLI?.trim() || "cursor").toLowerCase();
  return raw === "chatgpt" ? "codex" : raw;
}

/** Cursor CLI and Paseo use the same live model ids. */
export function mapCursorCliModel(cliModel: string | undefined): string | undefined {
  return cliModel?.trim() || undefined;
}

/** OpenCode's own default, as the Setup page promises: `model` in opencode.json. */
function opencodeConfigModel(env: Env): string | undefined {
  const configHome = env.XDG_CONFIG_HOME?.trim() || path.join(os.homedir(), ".config");
  try {
    const model = JSON.parse(fs.readFileSync(path.join(configHome, "opencode", "opencode.json"), "utf8"))?.model;
    return typeof model === "string" && model.trim() ? model.trim() : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Model when the caller didn't pick one. Paseo's own fallback picks from its
 * catalog, which can name a model the user's OpenCode setup doesn't have.
 */
export function defaultModelFor(provider: string, env: Env = process.env): string | undefined {
  if (provider === "cursor") return mapCursorCliModel(env.DEVHUB_AGENT_CURSOR_MODEL);
  if (provider === "opencode") return env.DEVHUB_AGENT_OPENCODE_MODEL?.trim() || opencodeConfigModel(env);
  return undefined;
}

export const AUTOCONFIRM_PROVIDERS: ReadonlySet<string> = new Set(["cursor", "copilot"]);

export interface PaseoLaunch {
  provider: string;
  model?: string;
  config: PaseoAgentConfig;
  env: Record<string, string>;
  autoconfirmPermissions: boolean;
}

/**
 * Cursor's parameterized ids (`grok-4.6[effort=high,fast=true]`) carry thinking
 * and fast mode inline; Paseo takes them as separate fields.
 */
export function splitParameterizedModel(model: string): { model: string; thinking?: string; fast?: boolean } {
  const match = /^([^[\]]+)\[([^\]]*)\]$/.exec(model.trim());
  if (!match) return { model: model.trim() };
  const params = new Map(match[2].split(",").map((pair) => pair.split("=").map((part) => part.trim()) as [string, string]));
  const thinking = params.get("effort") ?? params.get("reasoning_effort");
  const fast = params.get("fast");
  return { model: match[1].trim(), ...(thinking ? { thinking } : {}), ...(fast ? { fast: fast === "true" } : {}) };
}

function toPaseoMcp(server: SharedMcpServer): McpServers[string] | null {
  if (server.url) {
    return { type: server.type === "sse" ? "sse" : "http", url: server.url, ...(server.headers ? { headers: server.headers } : {}) };
  }
  if (!server.command) return null;
  return { type: "stdio", command: server.command, ...(server.args ? { args: server.args } : {}), ...(server.env ? { env: server.env } : {}) };
}

/**
 * Only the servers DevHub guarantees. Harnesses already load the user's own
 * MCP config (Claude reads user settings), so re-injecting everything would
 * duplicate servers and push Cursor past its tool cap.
 */
export function paseoMcpServers(names: readonly string[], repoRoot = getCheckoutRoot() ?? getResourceRoot(), includeRuntime = false): McpServers {
  const out: McpServers = includeRuntime ? runtimeMcpServers() : {};
  for (const name of names) {
    const raw = readSharedMcpServer(repoRoot, name);
    if (!raw || raw.enabled === false) continue;
    const server = toPaseoMcp(substituteRepoRoot(raw as unknown as Json, repoRoot) as SharedMcpServer);
    if (server) out[name] = server;
  }
  return out;
}

export function resolvePaseoLaunch(input: { provider: string; model?: string; effort?: string; thinkingOptions?: readonly { id: string; label?: string }[] | null; availableModels?: readonly string[] | null; mcpNames: readonly string[]; depth: number; env?: Env; runtimePlugins?: boolean; batchId?: string; planScope?: { taskId: string; date: string }; /** A task's own run: DevHub tools are scoped to TASK_RUN_DEVHUB_TOOLSETS. */ taskRun?: boolean }): PaseoLaunch {
  const env = input.env ?? process.env;
  const requested = input.provider.trim().toLowerCase();
  const provider = requested === "chatgpt" ? "codex" : requested;
  if (!/^[a-z][a-z0-9-]*$/.test(provider)) throw new Error(`"${input.provider}" is not a Paseo provider id.`);
  // Blank effort sends nothing, so an id that already carries effort= keeps it.
  const applied = applyEffort({
    provider,
    model: input.model,
    effort: input.effort,
    thinkingOptions: input.thinkingOptions,
    availableModels: input.availableModels,
  });
  const model = applied.model?.trim() || defaultModelFor(provider, env);
  // Paseo requires provider/model; "default" asks the provider for its own default.
  const split = model ? splitParameterizedModel(model) : undefined;
  const thinking = applied.thinkingOptionId || split?.thinking;
  // The DevHub MCP refuses nested dispatch past DEVHUB_AGENT_MAX_DEPTH; it reads this from its env.
  const plan = input.planScope;
  const scopeTools = Boolean(input.taskRun) && !plan;
  const depthEnv = { DEVHUB_AGENT_DEPTH: String(input.depth + 1), ...(input.batchId ? { DEVHUB_BATCH_ID: input.batchId } : {}), ...(plan ? { DEVHUB_PLAN_TASK_ID: plan.taskId, DEVHUB_PLAN_TASK_DATE: plan.date } : {}), ...(scopeTools ? { DEVHUB_MCP_TOOLSETS: TASK_RUN_DEVHUB_TOOLSETS } : {}) };
  const mcpServers = Object.fromEntries(Object.entries(paseoMcpServers(plan ? ["devhub"] : input.mcpNames, undefined, !plan && input.runtimePlugins)).map(([name, server]) => {
    if (server.type !== "stdio") return [name, server];
    // Cursor drops tools past ~190; it gets the same slimmed DevHub catalog as its synced mcp.json.
    const shaped = provider === "cursor" ? applyCursorAcpServerOverlay(name, server as unknown as Json) as typeof server : server;
    const planRoot = plan && name === "devhub" && /[\\/]bin[\\/]devhub-mcp\.mjs$/.test(shaped.command) ? path.dirname(path.dirname(shaped.command)) : undefined;
    const tsx = planRoot ? path.join(planRoot, "../..", "node_modules", "tsx", "dist", "cli.mjs") : undefined;
    const command = planRoot ? process.execPath : shaped.command;
    const args = planRoot && tsx ? [tsx, path.join(planRoot, "src", "plan-mcp.ts")] : plan && name === "devhub" ? shaped.args?.map((arg) => arg.replace(/([/\\])mcp\.ts$/, "$1plan-mcp.ts")) : shaped.args;
    const peerFile = plan && name === "devhub" ? args?.find((arg) => /[\\/]plan-mcp\.ts$/.test(arg)) : undefined;
    if (plan && name === "devhub" && (!peerFile || !fs.existsSync(peerFile) || (tsx && !fs.existsSync(tsx)))) throw new Error("Plan runs need the local task-scoped DevHub MCP peer. Update DevHub's repo checkout and try again.");
    return [name, { ...shaped, command, ...(args ? { args } : {}), env: { ...shaped.env, ...depthEnv } }];
  }));
  if (plan && mcpServers.devhub?.type !== "stdio") throw new Error("Plan runs need the local task-scoped DevHub MCP peer.");
  const modeId = plan ? ({ claude: "plan", codex: "auto", opencode: "plan", cursor: "plan" } as Record<string, string>)[provider] : YOLO_MODE[provider];
  const config: PaseoAgentConfig = {
    provider: `${provider}/${split?.model || "default"}`,
    ...(modeId ? { modeId } : {}),
    ...(plan ? { toolPolicy: { preapproved: ["task_plan_context", "task_plan_update"].map((tool) => ({ kind: "mcp" as const, server: "devhub", tool })) } } : {}),
    ...(plan && provider === "codex" ? { options: { sandbox_mode: "read-only", approval_policy: "never" } } : {}),
    ...(plan && provider === "claude" ? { options: { disallowedTools: ["Edit", "Write", "NotebookEdit", "ExitPlanMode"], extraArgs: { "strict-mcp-config": null } } } : {}),
    ...(thinking ? { thinkingOptionId: thinking } : {}),
    featureValues: {
      ...(!plan && AUTOCONFIRM_PROVIDERS.has(provider) ? { auto_accept: true } : {}),
      ...(split?.fast !== undefined ? { fast: split.fast } : {}),
    },
    ...(Object.keys(mcpServers).length ? { mcpServers } : {}),
  };
  // Also on the agent itself, so user-level DevHub MCP entries the harness loads inherit it.
  return { provider, model, config, env: depthEnv, autoconfirmPermissions: !plan && AUTOCONFIRM_PROVIDERS.has(provider) };
}
