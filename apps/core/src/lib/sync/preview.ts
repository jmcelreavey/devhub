import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { formatAgentForTool } from "../agent/sync-format";
import { buildMergedSkillCatalog } from "../skills/catalog";
import { managedTargetPaths, pluginOriginSyncable } from "../plugins/origin-guard";
import { resolveAgentSources } from "./agents";
import { DEFAULT_SYNC_EXCLUDE_SKILLS, agentDirEntries, skillSyncToolEntries, skillTreesEqualForSync } from "./skills";
import type { SyncPreviewKind, SyncPreviewResult, SyncPreviewTarget, SyncPreviewWrite } from "./preview-types";

export interface BuildSyncPreviewOptions {
  kind: SyncPreviewKind;
  repoRoot: string;
  exclude?: string[];
  prune?: boolean;
}

function previewSkillTarget(params: {
  catalog: ReturnType<typeof buildMergedSkillCatalog>;
  targetRoot: string;
  keepNames: string[];
  excludedNames: string[];
  tool: string;
  prune: boolean;
  protectedPaths: Set<string>;
}): SyncPreviewTarget {
  const writes: SyncPreviewWrite[] = [];
  let unchanged = 0;

  for (const entry of params.catalog) {
    const dst = path.join(params.targetRoot, entry.name);
    if (params.protectedPaths.has(path.resolve(dst))) continue;
    if (!fs.existsSync(dst)) {
      writes.push({ name: entry.name, reason: "missing" });
    } else if (!skillTreesEqualForSync(entry, dst)) {
      writes.push({ name: entry.name, reason: "changed" });
    } else {
      unchanged++;
    }
  }

  const prunes: string[] = [];
  if (params.prune && fs.existsSync(params.targetRoot)) {
    for (const entry of fs.readdirSync(params.targetRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      const name = entry.name;
      if (params.keepNames.includes(name)) continue;
      if (params.excludedNames.includes(name)) continue;
      if (params.protectedPaths.has(path.resolve(params.targetRoot, name))) continue;
      prunes.push(name);
    }
  }

  return {
    tool: params.tool,
    path: params.targetRoot,
    writes,
    prunes: prunes.sort(),
    unchanged,
  };
}

function previewAgentTarget(params: {
  sources: ReturnType<typeof resolveAgentSources>;
  targetRoot: string;
  sourceNames: string[];
  keepNames: string[];
  excludedNames: string[];
  tool: string;
  prune: boolean;
  protectedPaths: Set<string>;
}): SyncPreviewTarget {
  const writes: SyncPreviewWrite[] = [];
  let unchanged = 0;

  for (const name of params.sourceNames) {
    const src = params.sources.get(name)!.file;
    const dst = path.join(params.targetRoot, `${name}.md`);
    if (params.protectedPaths.has(path.resolve(dst))) continue;
    const formatted = formatAgentForTool(fs.readFileSync(src, "utf-8"), params.tool);
    if (!fs.existsSync(dst)) {
      writes.push({ name, reason: "missing" });
    } else if (fs.readFileSync(dst, "utf-8") !== formatted) {
      writes.push({ name, reason: "changed" });
    } else {
      unchanged++;
    }
  }

  const prunes: string[] = [];
  if (params.prune && fs.existsSync(params.targetRoot)) {
    for (const entry of fs.readdirSync(params.targetRoot, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
      const name = entry.name.slice(0, -".md".length);
      if (params.keepNames.includes(name)) continue;
      if (params.excludedNames.includes(name)) continue;
      if (params.protectedPaths.has(path.resolve(params.targetRoot, entry.name))) continue;
      prunes.push(name);
    }
  }

  return {
    tool: params.tool,
    path: params.targetRoot,
    writes,
    prunes: prunes.sort(),
    unchanged,
  };
}

export function buildSyncPreview(opts: BuildSyncPreviewOptions): SyncPreviewResult {
  const excluded = new Set((opts.exclude ?? []).map((name) => name.trim()).filter(Boolean));
  const prune = opts.prune === true;
  const home = os.homedir();
  const protectedPaths = managedTargetPaths();

  if (opts.kind === "skill") {
    const fullCatalog = buildMergedSkillCatalog(opts.repoRoot);
    const defaults = new Set<string>(DEFAULT_SYNC_EXCLUDE_SKILLS);
    const included = fullCatalog.filter((e) => !excluded.has(e.name) && !defaults.has(e.name));
    const catalog = included.filter((e) => pluginOriginSyncable(e.origin));
    const keepNames = included.map((e) => e.name);
    const targets = skillSyncToolEntries(home).map(([tool, targetPath]) => ({ tool, path: targetPath }));

    return {
      kind: opts.kind,
      sourceCount: catalog.length,
      excluded: [...excluded].sort(),
      prune,
      managed: included.filter((e) => !pluginOriginSyncable(e.origin)).map((e) => e.name),
      targets: targets.map((target) =>
        previewSkillTarget({
          catalog,
          targetRoot: target.path,
          keepNames,
          excludedNames: [...excluded, ...defaults],
          tool: target.tool,
          prune,
          protectedPaths,
        }),
      ),
    };
  }

  const sources = resolveAgentSources(opts.repoRoot, home);
  const allNames = [...sources.keys()].sort();
  const included = allNames.filter((name) => !excluded.has(name));
  const sourceNames = included.filter((name) => pluginOriginSyncable(sources.get(name)!.origin));
  const targets = agentDirEntries(home);

  return {
    kind: opts.kind,
    sourceCount: sourceNames.length,
    excluded: [...excluded].sort(),
    prune,
    managed: included.filter((name) => !pluginOriginSyncable(sources.get(name)!.origin)),
    targets: targets.map((target) =>
      previewAgentTarget({
        sources,
        targetRoot: target.path,
        sourceNames,
        keepNames: included,
        excludedNames: [...excluded],
        tool: target.tool,
        prune,
        protectedPaths,
      }),
    ),
  };
}
