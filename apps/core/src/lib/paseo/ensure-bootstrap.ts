import path from "node:path";
import { pathToFileURL } from "node:url";
import { getResourceRoot } from "../desktop/runtime-paths";
import { readPaseoManaged } from "./managed";

type BootstrapModule = { ensureDevHubBootstrap: (root: string) => boolean };

export interface EnsurePaseoBootstrapDeps {
  readManaged?: typeof readPaseoManaged;
  resourceRoot?: typeof getResourceRoot;
  loadBootstrap?: (resourceRoot: string) => Promise<BootstrapModule>;
  log?: (message: string) => void;
  warn?: (message: string) => void;
}

export type PaseoBootstrapEnsureResult = "patched" | "current" | "skipped";

async function loadBootstrap(resourceRoot: string): Promise<BootstrapModule> {
  return import(pathToFileURL(path.join(resourceRoot, "scripts/paseo-web-bootstrap.mjs")).href) as Promise<BootstrapModule>;
}

/** Patch the live Paseo web UI when the packaged bootstrap has moved on. Does not restart the daemon. */
export async function ensureManagedPaseoBootstrap(deps: EnsurePaseoBootstrapDeps = {}): Promise<PaseoBootstrapEnsureResult> {
  const readManaged = deps.readManaged ?? readPaseoManaged;
  const resourceRoot = deps.resourceRoot ?? getResourceRoot;
  const load = deps.loadBootstrap ?? loadBootstrap;
  const log = deps.log ?? console.info;
  const warn = deps.warn ?? console.warn;
  const managed = (() => { try { return readManaged(); } catch { return null; } })();
  if (!managed?.root) return "skipped";
  try {
    const { ensureDevHubBootstrap } = await load(resourceRoot());
    const patched = ensureDevHubBootstrap(managed.root);
    if (patched) log("[paseo] applied an updated DevHub web-ui bootstrap");
    return patched ? "patched" : "current";
  } catch (error) {
    warn(`[paseo] could not update the web-ui bootstrap: ${error instanceof Error ? error.message : String(error)}`);
    return "skipped";
  }
}

export function startPaseoBootstrapEnsure(): void {
  void ensureManagedPaseoBootstrap();
}
