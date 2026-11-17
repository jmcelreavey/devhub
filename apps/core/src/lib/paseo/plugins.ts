import { z } from "zod";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import {
  PASEO_PLUGINS, paseoAsksSchema, paseoAskSchema, paseoLedgerSchema,
  paseoPluginReadInput, paseoPluginWriteInput,
  type PaseoPluginStatuses, type PluginReading, type TranscriptResults, type WorkspaceTools,
} from "../../../../../packages/shared/paseo-plugins";
import { withPaseo } from "./client";
import { withMutex } from "../atomic-write";
import { readNativeBuildLease } from "../orchestration-batches/native-work";
import path from "node:path";
import { execExternal } from "../exec-external";
import { getResourceRoot } from "../content/dirs";
import { readPaseoManaged } from "./managed";
import { taskUsageLedger, usageLedgerBetween, withLedgerEstimates } from "./usage-ledger";

type ReadInput = z.infer<typeof paseoPluginReadInput>;
type WriteInput = z.infer<typeof paseoPluginWriteInput>;
const errorMessage = (error: unknown) => error instanceof Error ? error.message : "Paseo plugin unavailable.";

async function runningPlugin(daemon: DaemonClient, id: string): Promise<void> {
  const plugin = (await daemon.listPlugins()).find(plugin => plugin.id === id);
  if (plugin?.status !== "running") throw new Error(`${PASEO_PLUGINS.find(plugin => plugin.id === id)?.name ?? id} ${plugin ? "isn't running" : "isn't installed"}. Open Agents → Plugins.`);
}

async function rpc<T>(daemon: DaemonClient, id: string, method: string, input: unknown, schema: z.ZodType<T>): Promise<T> {
  await runningPlugin(daemon, id);
  return schema.parse(await daemon.invokePluginRpc(id, method, input));
}

export async function readPaseoAsks() {
  if (!readPaseoManaged() && !process.env.DEVHUB_PASEO_URL) return { asks: [], workspaceNames: {} };
  return withPaseo(async ({ daemon }) => {
    const plugin = (await daemon.listPlugins()).find(plugin => plugin.id === "paseo-asks");
    if (!plugin || plugin.status === "disabled") return { asks: [], workspaceNames: {} };
    return rpc(daemon, "paseo-asks", "asks.list", { includeClosed: false }, paseoAsksSchema);
  });
}

export async function readPaseoPlugins(input: ReadInput): Promise<unknown> {
  if (input.view === "asks") return readPaseoAsks();
  return withPaseo(async ({ daemon, api }) => {
    if (input.view === "status") {
      const installed = await daemon.listPlugins();
      return { plugins: PASEO_PLUGINS.map(definition => {
        const plugin = installed.find(plugin => plugin.id === definition.id);
        return { id: definition.id, status: plugin?.status ?? "missing", error: plugin?.error, revision: plugin?.installation?.currentRevision ?? plugin?.npm?.version ?? plugin?.commit };
      }) } satisfies PaseoPluginStatuses;
    }
    if (input.view === "usage") {
      await rpc(daemon, "token-ledger", "ledger.ensure", {}, z.object({ tracking: z.boolean() }));
      const ledger = await rpc(daemon, "token-ledger", "ledger.overview", { since: input.since }, paseoLedgerSchema);
      const after = input.until ? await rpc(daemon, "token-ledger", "ledger.overview", { since: input.until }, paseoLedgerSchema) : undefined;
      const now = Date.now();
      const includeActive = (!input.since || Date.parse(input.since) <= now) && (!input.until || now < Date.parse(input.until));
      const period = usageLedgerBetween(ledger, after, includeActive);
      return taskUsageLedger(await withLedgerEstimates(period, agentId => daemon.invokePluginRpc("token-ledger", "ledger.sync", { agentId, limit: 200 }), input));
    }
    if (input.view === "transcripts") return searchTranscripts(daemon, input.query);
    const entries: WorkspaceTools["workspaces"] = [];
    let cursor: string | undefined;
    do {
      const page = await api.workspaces.list({ page: { limit: 200, ...(cursor ? { cursor } : {}) } });
      entries.push(...page.entries.map(workspace => ({ id: workspace.id, name: workspace.title ?? workspace.name, directory: workspace.workspaceDirectory })));
      cursor = page.pageInfo.nextCursor ?? undefined;
    } while (cursor);
    const local = entries.filter(workspace => { const relative = path.relative(workspace.directory, getResourceRoot()); return relative === "" || !relative.startsWith("..") && !path.isAbsolute(relative); }).sort((a, b) => b.directory.length - a.directory.length);
    const selected = input.workspaceId ? entries.find(workspace => workspace.id === input.workspaceId) : local[0] ?? entries[0];
    if (input.workspaceId && !selected) throw new Error("That Paseo workspace is unavailable.");
    const [ports, devices, playwright, unit] = await Promise.all([
      reading(() => rpc(daemon, "ports", "ports.scan", {}, portsSchema)),
      reading(() => rpc(daemon, "devices", "devices.list", {}, devicesSchema)),
      reading(async () => selected ? rpc(daemon, "playwright-pulse", "pulse.get", { workspaceId: selected.id, workspaceDirectory: selected.directory }, playwrightSchema) : undefined),
      reading(async () => selected ? rpc(daemon, "unit-test-pulse", "dashboard.read", { workspaceId: selected.id }, unitSchema) : undefined),
    ]);
    const lease = readNativeBuildLease();
    return {
      workspaces: entries, selectedId: selected?.id ?? null, ports, devices, playwright, unit,
      nativeLease: lease && ["reserved", "running"].includes(lease.state) ? { taskId: lease.taskId, deviceId: lease.device.id, state: lease.state } : null,
    } satisfies WorkspaceTools;
  });
}

export async function writePaseoPlugin(input: WriteInput): Promise<unknown> {
  return withMutex("paseo:plugins", () => withPaseo(async ({ daemon }) => {
    if (input.action === "answer") {
      const { action: _action, ...answer } = input;
      return rpc(daemon, "paseo-asks", "asks.act", answer, z.object({ ask: paseoAskSchema, notified: z.boolean() }));
    }
    if (input.action === "restore") {
      return rpc(daemon, "transcript-search", "agents-history.restore-agent", { agentId: input.agentId }, z.object({ agentId: z.string() }));
    }
    const definition = PASEO_PLUGINS.find(plugin => plugin.id === input.id);
    if (!definition) throw new Error("Unknown reviewed plugin.");
    if (input.action === "disable") { await daemon.disablePlugin(definition.id); return { ok: true }; }
    if (readPaseoManaged()) await execExternal(process.execPath, [path.join(getResourceRoot(), "scripts", "install-paseo.mjs"), "--prepare-plugin-cli"], { timeoutMs: 10_000, label: "paseo:plugin-cli" });
    if (input.action === "enable") {
      const enabled = await daemon.enablePlugin(definition.id);
      if (enabled.status !== "running") throw new Error(enabled.error ?? "The plugin could not start. Check that plugins are enabled in Paseo Settings.");
      return { ok: true };
    }
    const existing = (await daemon.listPlugins()).find(plugin => plugin.id === definition.id);
    if (existing) throw new Error("This plugin is already installed. Enable it or manage its revision in Paseo.");
    // Paseo owns compatibility checks, installation and trust. Never restart agents or the daemon.
    const installed = await daemon.installPluginSource({ source: definition.source, id: definition.id, ...("ref" in definition ? { ref: definition.ref } : {}) });
    if (installed.status !== "running") throw new Error(installed.error ?? "Plugin installed but could not start. Check its status in Paseo.");
    return { ok: true };
  }));
}

async function reading<T>(read: () => Promise<T | undefined>): Promise<PluginReading<T>> {
  try { return { data: await read() }; } catch (error) { return { error: errorMessage(error) }; }
}

const historySchema = z.object({ agents: z.array(z.object({ id: z.string(), workspaceId: z.string().nullable(), title: z.string().nullable(), archivedAt: z.string().nullable(), transcript: z.object({ searchable: z.boolean() }) })), workspaces: z.array(z.object({ workspaceId: z.string(), title: z.string().nullable(), displayName: z.string().nullable(), cwd: z.string() })) });
const searchSchema = z.object({
  matches: z.array(z.object({ agentId: z.string(), snippets: z.array(z.object({ lineNumber: z.number(), role: z.string(), before: z.string(), match: z.string(), after: z.string() })) })),
  searchedAgents: z.number(), outputTruncated: z.boolean(), fallback: z.string().optional(), error: z.object({ message: z.string() }).optional(),
});

async function searchTranscripts(daemon: DaemonClient, query: string): Promise<TranscriptResults> {
  const history = await rpc(daemon, "transcript-search", "agents-history.list", {}, historySchema);
  const searchable = history.agents.filter(agent => agent.transcript.searchable);
  if (!searchable.length) return { results: [], searchedAgents: 0, truncated: false };
  const agents = searchable.slice(0, 2000);
  const found = await rpc(daemon, "transcript-search", "agents-history.search", { query, agentIds: agents.map(agent => agent.id), perAgentLimit: 3 }, searchSchema);
  if (found.error) throw new Error(found.error.message);
  const byId = new Map(agents.map(agent => [agent.id, agent]));
  const workspaces = new Map(history.workspaces.map(workspace => [workspace.workspaceId, workspace]));
  return {
    results: found.matches.map(match => {
      const agent = byId.get(match.agentId), workspace = agent?.workspaceId ? workspaces.get(agent.workspaceId) : undefined;
      return { ...match, title: agent?.title ?? "Conversation", workspace: workspace?.title ?? workspace?.displayName ?? workspace?.cwd ?? "Archived workspace", archived: !!agent?.archivedAt };
    }),
    searchedAgents: found.searchedAgents, truncated: found.outputTruncated || searchable.length > agents.length, fallback: found.fallback,
  };
}

// Strip fields we don't need, especially share passwords and transcript persistence metadata.
const portsSchema = z.object({ workspaces: z.record(z.string(), z.array(z.object({ id: z.string(), port: z.number(), name: z.string(), detail: z.string(), source: z.string(), protocol: z.string() }))), error: z.string().nullable() });
const devicesSchema = z.object({ devices: z.array(z.object({ id: z.string(), name: z.string(), detail: z.string(), state: z.string(), agentTools: z.boolean() })), assignments: z.array(z.object({ workspaceId: z.string(), workspaceName: z.string(), deviceId: z.string() })), ios: z.object({ available: z.boolean(), reason: z.string() }), android: z.object({ available: z.boolean(), reason: z.string() }) });
const playwrightSchema = z.object({ run: z.object({ id: z.string(), status: z.string(), total: z.number(), tests: z.array(z.object({ id: z.string(), title: z.string(), status: z.string(), error: z.object({ message: z.string() }).optional(), attachments: z.array(z.object({ name: z.string(), path: z.string() })) })) }).nullable(), reporter: z.object({ path: z.string(), state: z.string() }) });
const unitSchema = z.object({ runs: z.array(z.object({ id: z.string(), status: z.string(), total: z.number(), completed: z.number(), failed: z.number(), runner: z.string() })), helper: z.string().nullable(), notices: z.array(z.string()) });
