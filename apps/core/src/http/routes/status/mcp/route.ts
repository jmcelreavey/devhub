import { httpAction } from "../../../../lib/actions/http";
import { statusMcp } from "../../../../../../../packages/shared/actions/status";
import fs from "node:fs";
import os from "node:os";
import { execExternal } from "../../../../lib/exec-external";
import { redactArgs } from "../../../../lib/exec-registry";
import { getResourceRoot } from "../../../../lib/desktop/runtime-paths";
import { scanLocalMcpImportCandidates } from "../../../../lib/collect/mcp";
import { listPersonalMcpServerNames } from "../../../../lib/mcp/personal";
import { pluginContext } from "../../../../lib/plugins/context";
import { runtimeCatalog } from "../../../../lib/plugins/runtime-catalog";
import { resolveBinary } from "../../../../lib/agent-runs/providers";
import {
  listSharedMcpServerNames,
  pluginMcpServers,
  readCatalogMcpServer,
  substituteRepoRoot,
} from "../../../../lib/sync/mcp";


interface McpRuntimeEntry {
  name: string;
  command: string;
  /** The fingerprint we matched against process command lines. */
  fingerprint: string;
  binaryExists: boolean;
  runningCount: number;
  pids: number[];
  source: string;
  transport: "stdio" | "http";
  state: "on-demand" | "configured" | "running" | "idle" | "unknown" | "missing" | "disabled";
  clients: string[];
}

interface PsRow {
  pid: number;
  ppid: number;
  command: string;
}

/** Parse one line from `ps -axo pid=,ppid=,command=`. */
function parsePsLine(line: string): PsRow | null {
  const trimmed = line.trim();
  const first = trimmed.indexOf(" ");
  if (first === -1) return null;
  const pid = Number.parseInt(trimmed.slice(0, first), 10);
  const afterPid = trimmed.slice(first + 1).trimStart();
  const second = afterPid.indexOf(" ");
  if (second === -1) return null;
  const ppid = Number.parseInt(afterPid.slice(0, second), 10);
  const command = afterPid.slice(second + 1).trimStart();
  if (!Number.isFinite(pid) || !Number.isFinite(ppid)) return null;
  return { pid, ppid, command };
}

/**
 * `ps` can list several PIDs per logical stdio server (e.g. tsx wrapper + child
 * node both include the same script path in argv). Drop rows whose parent is
 * also a match so runningCount reflects sessions, not every process in the tree.
 */
function dedupeMatchingPids(rows: PsRow[]): number[] {
  const matchPids = new Set(rows.map((r) => r.pid));
  return rows.filter((r) => !matchPids.has(r.ppid)).map((r) => r.pid);
}

/**
 * Whether a server's launch command resolves. A path (absolute/relative) must
 * exist on disk; a bare command name (npx, node, docker, uvx, bunx, …) only has
 * to be resolvable on PATH — those aren't "missing binaries".
 */
function commandResolves(command: string): boolean {
  if (command.includes("/") || command.includes("\\")) return fs.existsSync(command);
  return resolveBinary([command]) !== null;
}

/** Best identifying string for a server: first arg (script path) if any, else command. */
function chooseFingerprint(command: string, args: string[] | undefined): string {
  if (args && args.length > 0) {
    // Pick the longest token containing a path separator — that's the script
    // path. Falls back to first arg, then the command itself.
    const candidate = [...args].sort((a, b) => b.length - a.length).find((a) => a.includes("/"));
    if (candidate) return candidate;
    if (args[0].length > 5 && !args[0].startsWith("-")) return args[0];
  }
  return command;
}

/**
 * Scans running processes for stdio MCP servers configured under
 * `mcp/shared/`. Match by argv substring against each server's fingerprint
 * (script path or command). No per-agent breakdown — one row per server.
 */
export const GET = httpAction(statusMcp, { input: () => ({}), context: () => ({ read: readMcp }), response: (data) => Response.json(data) });

async function readMcp() {
  const repoRoot = getResourceRoot();
  const home = os.homedir();
  const plugins = pluginMcpServers(home);
  const local = new Map(scanLocalMcpImportCandidates(repoRoot).map(item => [item.name, item]));
  const names = [...new Set([...listSharedMcpServerNames(repoRoot), ...plugins.keys(), ...listPersonalMcpServerNames(home), ...local.keys()])].sort();

  const psRows: PsRow[] = [];
  let processesAvailable = true;
  try {
    const { stdout } = await execExternal("ps", ["-axo", "pid=,ppid=,command="], { timeoutMs: 3_000, label: "mcp:processes" });
    for (const line of stdout.split("\n")) {
      const row = parsePsLine(line);
      if (row) psRows.push(row);
    }
  } catch {
    processesAvailable = false;
  }

  const entries: McpRuntimeEntry[] = [{
    name: "devhub (dashboard)", command: "/api/mcp", fingerprint: "", binaryExists: true,
    runningCount: 0, pids: [], source: "DevHub", transport: "http", state: "on-demand", clients: [],
  }];
  for (const plugin of runtimeCatalog(pluginContext())) {
    for (const server of plugin.runtime.mcp) {
      entries.push({ name: `${plugin.name} / ${server.name}`, command: `/api/plugins/runtime/${plugin.name}/mcp/${server.name}`,
        fingerprint: "", binaryExists: true, runningCount: 0, pids: [], source: `Plugin: ${plugin.name}`,
        transport: "http", state: "on-demand", clients: ["DevHub agents"],
      });
    }
  }
  const binaries = new Map<string, boolean>();
  for (const name of names) {
    const catalog = readCatalogMcpServer(repoRoot, home, name, plugins);
    const discovered = local.get(name);
    const server = catalog?.server ?? discovered?.sources.find(item => item.canonical)?.canonical;
    if (!server) continue;
    const source = catalog?.source === "plugin" ? plugins.get(name)?.origin ?? "Plugin" : catalog?.source ?? "Local tool config";
    const clients = [...new Set(discovered?.sources.map(item => item.tool) ?? [])];
    if (server.url) {
      let endpoint: string;
      try { const url = new URL(server.url); endpoint = `${url.origin}${url.pathname}`; } catch { endpoint = "Invalid endpoint"; }
      entries.push({ name, command: endpoint, fingerprint: "", binaryExists: true, runningCount: 0, pids: [],
        source, clients, transport: "http", state: server.enabled === false ? "disabled" : "configured" });
      continue;
    }
    if (!server.command) continue;
    const command = substituteRepoRoot(server.command, repoRoot) as string;
    const args = (substituteRepoRoot(server.args ?? [], repoRoot) as string[]).filter(
      (x): x is string => typeof x === "string",
    );
    const fingerprint = chooseFingerprint(command, args);
    const clientManaged = !catalog && /^\.{1,2}[/\\]/.test(command);

    const matching = psRows.filter(
      (row) => !clientManaged && row.command.includes(fingerprint) && row.pid !== process.pid,
    );
    const pids = dedupeMatchingPids(matching);
    let binaryExists = binaries.get(command);
    if (binaryExists === undefined) {
      binaryExists = clientManaged || commandResolves(command);
      binaries.set(command, binaryExists);
    }
    entries.push({
      name,
      command,
      fingerprint: (() => { const safe = chooseFingerprint(command, redactArgs(args)); try { const url = new URL(safe); return url.origin + url.pathname; } catch { return safe; } })(),
      binaryExists,
      runningCount: pids.length,
      pids,
      source, clients, transport: "stdio",
      state: server.enabled === false ? "disabled" : clientManaged ? "configured" : !binaryExists ? "missing" : !processesAvailable ? "unknown" : pids.length ? "running" : "idle",
    });
  }

  return { servers: entries };
}
