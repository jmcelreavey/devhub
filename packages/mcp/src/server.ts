/**
 * Builds the DevHub MCP server: every tool group, skill prompts, call history,
 * and toolset selection. Shared by the stdio entry (mcp.ts) and the HTTP entry
 * (http.ts) so both transports expose exactly the same thing.
 */
import { McpServer, type RegisteredTool } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Context } from "./context.ts";
import {
  createFileRecorder,
  historyEnabled,
  instrumentToolHistory,
  mcpHistoryDir,
  pruneMcpHistory,
} from "./history.ts";
import { instrumentToolAnnotations } from "./annotations.ts";
import { instrumentOutputCap } from "./output-cap.ts";
import { selectToolsets, type ToolsetEnvironment, type ToolsetSelection } from "./toolsets.ts";
import { loadPluginToolsets, pluginMcpApi, type PluginToolset, type PluginToolServer } from "./plugin-toolsets.ts";
import { registerNotesTools } from "./tools/notes.ts";
import { registerDocsTools } from "./tools/docs.ts";
import { registerTasksTools } from "./tools/tasks.ts";
import { registerTaskNoteTools } from "./tools/task-note.ts";
import { registerStoryboardTools } from "./tools/storyboard.ts";
import { registerPlanTools } from "./tools/plans.ts";
import { registerDiagramsTools } from "./tools/diagrams.ts";
import { registerDxAuditTools } from "./tools/dx-audit.ts";
import { registerShipTools } from "./tools/ship.ts";
import { registerStatusTools } from "./tools/status.ts";
import { registerCalendarTools } from "./tools/calendar.ts";
import { registerWorkTools } from "./tools/work.ts";
import { registerBrowserTools } from "./tools/browser.ts";
import { registerIntegrationTools } from "./tools/integrations.ts";
import { registerEditorTools } from "./tools/editor.ts";
import { registerPluginActionTools } from "./tools/plugin-actions.ts";
import { registerWorkflowTools } from "./tools/workflows.ts";
import { registerAssetsTools } from "./tools/assets.ts";
import { registerSearchTools } from "./tools/search.ts";
import { registerScriptsTools } from "./tools/scripts.ts";
import { registerConventionsTools } from "./tools/conventions.ts";
import { registerReposTools } from "./tools/repos.ts";
import { registerCapabilityTools } from "./tools/capability.ts";
import { registerSessionTools } from "./tools/sessions.ts";
import { registerRecallTools } from "./tools/recall.ts";
import { registerShareTools } from "./tools/share.ts";
import { registerWorkspaceTools } from "./tools/workspace.ts";
import { registerVoiceTools } from "./tools/voice.ts";
import { registerOwnershipTools } from "./tools/ownership.ts";
import { registerTerminalTools } from "./tools/terminal.ts";
import { registerDbTools } from "./tools/db.ts";
import { registerAgentTools } from "./tools/agents.ts";
import { registerJobsTools } from "./tools/jobs.ts";
import { registerResourceTools } from "./tools/resources.ts";
import { registerHistoryTools } from "./tools/history.ts";
import { registerRaceVerdictPrompt, registerSkillPrompts } from "./tools/prompts.ts";
import { registerEventTools } from "./tools/events.ts";
import { registerUiTools } from "./tools/ui.ts";

/**
 * Sent to clients at initialize; harnesses such as Claude Code put this in the
 * model's context. Only rules that should override a harness's own habits
 * belong here — tool descriptions carry the rest.
 */
export const SERVER_INSTRUCTIONS = [
  "DevHub is the user's local developer hub: notes, tasks, repos, PRs, agent runs, a terminal dock and scheduled jobs.",
  "- Scheduling: when the user wants something to happen later or on a recurring schedule and it involves DevHub (a DevHub script, or an agent prompt in one of their repos), create a DevHub scheduled job with jobs_create instead of your own cron, loop or scheduled-task tools.",
  "- Prefer DevHub when it covers the job, instead of shell, gh, curl or your own files: tasks and task notes (tasks_*, task_note_*), notes and docs (notes_*, docs_*, search, recall), Jira (jira_*), pull requests (prs_*, repo_pr_radar), repos and worktrees (repos_*), agent runs (agent_*). If its tools are deferred, search for them by those names first.",
  "- Run commands, tests, builds and git directly in your own shell; don't propose them for approval. Use the DevHub terminal dock (terminal_propose_run) only to start a long-running dev server or upstart the user should see.",
  "- When the user says \"this\", \"here\", or \"these notes\", call ui_context_get to read the current DevHub view, selection and visible text before answering. Use ui_screenshot only when a visual look at the window is needed.",
  "- Dashboard-backed tools need the DevHub dashboard running. If one says it is unreachable, tell the user once and carry on with your normal tools; don't retry in a loop.",
].join("\n");

/** Toolset name → registrar. Selectable with DEVHUB_MCP_TOOLSETS (see toolsets.ts). */
type CoreRegistrar = (server: McpServer, ctx: Context, names: readonly string[], env: ToolsetEnvironment) => void;

const TOOLSETS: Record<string, CoreRegistrar> = {
  // Filesystem-backed (work headless, no dashboard required).
  notes: registerNotesTools,
  docs: registerDocsTools,
  tasks: (server, ctx) => { registerTasksTools(server, ctx); registerTaskNoteTools(server, ctx); registerWorkflowTools(server, ctx); },
  diagrams: registerDiagramsTools,
  "dx-audit": registerDxAuditTools,
  ship: registerShipTools,
  history: registerHistoryTools,
  prompts: (server, ctx) => {
    registerSkillPrompts(server, ctx);
    // A workflow prompt, not a skill — lives in the same slash-command surface.
    registerRaceVerdictPrompt(server);
  },

  // Dashboard-backed (proxy localhost:1337; need the dashboard running).
  resources: registerResourceTools,
  status: registerStatusTools,
  jobs: registerJobsTools,
  calendar: registerCalendarTools,
  work: (server, ctx) => { registerWorkTools(server, ctx); registerBrowserTools(server, ctx); },
  integrations: registerIntegrationTools,
  editor: registerEditorTools,
  plugins: registerPluginActionTools,
  plans: registerPlanTools,
  assets: registerAssetsTools,
  search: registerSearchTools,
  scripts: registerScriptsTools,
  // Conventions ride along with repos: Cursor's agents get an allow-listed set of toolsets,
  // and a toolset of their own would silently drop repo_conventions from auto-reviews.
  repos: (server, ctx) => {
    registerReposTools(server, ctx);
    registerConventionsTools(server, ctx);
  },
  ownership: registerOwnershipTools,
  storyboard: registerStoryboardTools,
  capability: registerCapabilityTools,
  sessions: registerSessionTools,
  recall: registerRecallTools,
  share: registerShareTools,
  // My-voice training rides along with the skill reads. Cursor's agents get an allow-listed
  // set of toolsets that leaves `workspace` out, which is right: they are near their tool budget.
  workspace: (server, ctx) => {
    registerWorkspaceTools(server, ctx);
    registerVoiceTools(server, ctx);
  },
  terminal: registerTerminalTools,
  db: registerDbTools,
  agents: registerAgentTools,
  events: registerEventTools,
  ui: registerUiTools,
};

export const TOOLSET_NAMES: readonly string[] = Object.keys(TOOLSETS);

const coreToolNamesCache = new WeakMap<Context, ReadonlySet<string>>();

export function coreToolNames(ctx: Context): ReadonlySet<string> {
  const cached = coreToolNamesCache.get(ctx);
  if (cached) return cached;
  const names = new Set<string>();
  const server = new McpServer({ name: "devhub-core-tool-names", version: "1" });
  server.registerTool = ((name: string) => {
    names.add(name);
    return {};
  }) as unknown as typeof server.registerTool;
  for (const [name, registrar] of Object.entries(TOOLSETS)) {
    if (name !== "prompts") registrar(server, ctx, TOOLSET_NAMES, {});
  }
  coreToolNamesCache.set(ctx, names);
  return names;
}

export async function loadConfiguredPluginToolsets(ctx: Context, env: NodeJS.ProcessEnv = process.env): Promise<PluginToolset[]> {
  try {
    return await loadPluginToolsets({ env, reservedToolsets: TOOLSET_NAMES, reservedTools: () => coreToolNames(ctx) });
  } catch (error) {
    console.error(`DevHub MCP plugin toolsets unavailable: ${error instanceof Error ? error.message : String(error)}`);
    return [];
  }
}

/** Sent to clients at initialize; keep in one place so status_mcp can self-report it. */
export const SERVER_VERSION = "4.0.0";

/** Once per process (not per HTTP session): report bad toolset names, prune old history. */
export function startupHousekeeping(env: NodeJS.ProcessEnv = process.env, names: readonly string[] = TOOLSET_NAMES): void {
  const { unknown } = selectToolsets(env.DEVHUB_MCP_TOOLSETS, names);
  if (unknown.length > 0) {
    console.error(
      `DEVHUB_MCP_TOOLSETS: ignoring unknown toolset(s) ${unknown.join(", ")}. Known: ${names.join(", ")}`,
    );
  }
  if (historyEnabled(env)) {
    const keepDays = Number.parseInt(env.DEVHUB_MCP_HISTORY_DAYS ?? "", 10);
    pruneMcpHistory(mcpHistoryDir(env), Number.isFinite(keepDays) ? keepDays : 30);
  }
}

export function createDevhubMcpServer(
  ctx: Context,
  env: NodeJS.ProcessEnv = process.env,
  pluginToolsets: readonly PluginToolset[] = [],
): { server: McpServer; toolsets: ToolsetSelection; availableToolsets: readonly string[] } {
  const activePlugins = pluginToolsets.filter((plugin) => plugin.isEnabled());
  const pluginByName = new Map<string, PluginToolset>();
  const usedTools = new Set([...(activePlugins.length ? coreToolNames(ctx) : []), "constructor", "prototype"]);
  for (const plugin of activePlugins) {
    if (Object.hasOwn(TOOLSETS, plugin.name) || pluginByName.has(plugin.name) || plugin.name === "constructor" || plugin.name === "prototype") {
      throw new Error(`MCP toolset collision: ${plugin.name}`);
    }
    if (plugin.extends && !Object.hasOwn(TOOLSETS, plugin.extends)) throw new Error(`Unknown MCP core toolset: ${plugin.extends}`);
    pluginByName.set(plugin.name, plugin);
    for (const tool of plugin.tools) {
      if (usedTools.has(tool)) throw new Error(`MCP tool collision: ${tool}`);
      usedTools.add(tool);
    }
  }
  const availableToolsets = [...TOOLSET_NAMES, ...activePlugins.filter((plugin) => !plugin.extends).map((plugin) => plugin.name)];
  const server = new McpServer({ name: "devhub", version: SERVER_VERSION }, { instructions: SERVER_INSTRUCTIONS });

  // Annotate before registering: every tool gets readOnly/destructive/idempotent/
  // openWorld hints (src/annotations.ts) unless a registrar set its own.
  instrumentToolAnnotations(server);

  // Before history, so history wraps the raw handler and still records the
  // uncapped size — that is how oversized tools get found and fixed.
  instrumentOutputCap(server);

  // Instrument before registering, so every tool lands in the day's history file.
  let registeringToolset: string | null = null;
  if (historyEnabled(env)) {
    instrumentToolHistory(server, {
      recorder: createFileRecorder(mcpHistoryDir(env)),
      currentToolset: () => registeringToolset,
    });
  }

  const toolsets = selectToolsets(env.DEVHUB_MCP_TOOLSETS, availableToolsets);

  // Tag each tool with the toolset it was registered under (`_meta`, additive), so a client
  // such as the Slack router can group the tool list without guessing from names.
  const registerWithToolset = server.registerTool.bind(server) as (name: string, config: Record<string, unknown>, cb: unknown) => RegisteredTool;
  server.registerTool = ((name: string, config: { _meta?: Record<string, unknown> }, cb: unknown) => {
    return registerWithToolset(name, registeringToolset ? { ...config, _meta: { ...config._meta, "devhub/toolset": registeringToolset } } : config, cb);
  }) as typeof server.registerTool;

  const failedToolsets = new Set<string>();
  const failedPlugins = new Set<string>();
  const registeredByPlugin = new Map<string, RegisteredTool[]>();
  const registerPlugin = (plugin: PluginToolset): void => {
    if (failedPlugins.has(plugin.plugin)) return;
    const registeredNames = new Set<string>();
    const registeredTools: RegisteredTool[] = [];
    let registrationOpen = true;
    const register = server.registerTool as unknown as (name: string, config: Record<string, unknown>, cb: unknown) => RegisteredTool;
    const facade: PluginToolServer = Object.freeze({
      registerTool: ((name: string, config: Record<string, unknown>, callback: unknown) => {
        if (!registrationOpen || !plugin.isEnabled()) throw new Error(`MCP plugin registration is closed: ${plugin.plugin}`);
        if (!plugin.tools.includes(name) || registeredNames.has(name)) throw new Error(`Unexpected MCP tool from ${plugin.plugin}: ${name}`);
        if (typeof callback !== "function") throw new Error(`Invalid MCP tool handler from ${plugin.plugin}: ${name}`);
        const handler = callback as (...args: unknown[]) => unknown;
        const guardedHandler = (...args: unknown[]) => plugin.isEnabled()
          ? handler(...args)
          : { isError: true, content: [{ type: "text", text: `Plugin ${plugin.plugin} is no longer enabled and trusted.` }] };
        const registered = register(name, config, guardedHandler);
        registeredNames.add(name);
        registeredTools.push(registered);
        return Object.freeze({ ...registered, update: () => { throw new Error("MCP plugin tool updates are not supported"); } });
      }) as PluginToolServer["registerTool"],
    });
    try {
      if (!plugin.register) throw new Error(`MCP toolset not loaded for this selection: ${plugin.name}`);
      const result: unknown = plugin.register(facade, ctx, pluginMcpApi);
      if (result && typeof (result as { then?: unknown }).then === "function") {
        void Promise.resolve(result).catch((error: unknown) => console.error(`DevHub MCP plugin ${plugin.plugin}: ${error instanceof Error ? error.message : String(error)}`));
        throw new Error(`MCP toolset must register synchronously: ${plugin.name}`);
      }
      if (registeredNames.size !== plugin.tools.length || !plugin.isEnabled()) {
        throw new Error(`MCP toolset did not register its declared tools: ${plugin.name}`);
      }
      registeredByPlugin.set(plugin.plugin, [...(registeredByPlugin.get(plugin.plugin) ?? []), ...registeredTools]);
    } catch (error) {
      for (const tool of [...(registeredByPlugin.get(plugin.plugin) ?? []), ...registeredTools]) tool.remove();
      registeredByPlugin.delete(plugin.plugin);
      failedPlugins.add(plugin.plugin);
      for (const toolset of activePlugins.filter((item) => item.plugin === plugin.plugin)) failedToolsets.add(toolset.name);
      console.error(`DevHub MCP plugin registration failed (${plugin.plugin}/${plugin.name}): ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      registrationOpen = false;
    }
  };

  const selectorEnv: ToolsetEnvironment = { DEVHUB_MCP_TOOLSETS: env.DEVHUB_MCP_TOOLSETS };
  for (const name of toolsets.names) {
    registeringToolset = name;
    const plugin = pluginByName.get(name);
    if (!plugin) {
      TOOLSETS[name]?.(server, ctx, availableToolsets, selectorEnv);
      for (const extension of activePlugins.filter((item) => item.extends === name)) registerPlugin(extension);
      continue;
    }
    registerPlugin(plugin);
  }
  registeringToolset = null;
  for (const name of failedToolsets) {
    const availableIndex = availableToolsets.indexOf(name);
    if (availableIndex !== -1) availableToolsets.splice(availableIndex, 1);
    const selectedIndex = toolsets.names.indexOf(name);
    if (selectedIndex !== -1) toolsets.names.splice(selectedIndex, 1);
  }
  return { server, toolsets, availableToolsets };
}

export async function createConfiguredDevhubMcpServer(ctx: Context, env: NodeJS.ProcessEnv = process.env) {
  const plugins = await loadConfiguredPluginToolsets(ctx, env);
  return createDevhubMcpServer(ctx, env, plugins);
}
