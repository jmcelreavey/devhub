import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { profileStateDir } from "../../../../../packages/shared/storage/profile-state";
import { aiToolsSkillCatalogName, aiToolsSkillsDir } from "../ai/tools-skills";
import { getPackagedUserEnvFilePath, patchDashboardEnvLocalFile, patchEnvFileKeys } from "../dashboard-env-local";
import { getResourceRoot } from "../desktop/runtime-paths";
import { managedTargetPaths } from "../plugins/origin-guard";
import { withPluginPathsLock } from "../plugins/lock";
import { resolvePluginPaths } from "../plugins/paths";
import { skillSyncToolEntries, skillTreesEqualForSync } from "../../local/skill-copy";
import { buildMergedSkillCatalog, type SkillCatalogEntry } from "./catalog";
import { listSkillDirNames } from "./shared";
import { writeAtomicNow } from "../atomic-write";

/** Park only untouched upstream copies; edited files and plugin receipts keep ownership. */
export async function setUpstreamSkillsEnabled(enabled: boolean) {
  return withPluginPathsLock(resolvePluginPaths(), async () => {
    const archived: Array<{ original: string; backup: string }> = [];
    const preserved: string[] = [];
    const archive = path.join(profileStateDir(), "archives", "ai-tools", `${Date.now()}-${randomUUID()}`);
    if (!enabled) {
      const claimed = new Set(buildMergedSkillCatalog(getResourceRoot()).filter(entry => entry.origin !== "ai-tools").map(entry => entry.name));
      const source = aiToolsSkillsDir();
      const entries = listSkillDirNames(source).map<SkillCatalogEntry>(sourceName => ({ name: aiToolsSkillCatalogName(sourceName), sourceName, origin: "ai-tools", dir: path.join(source, sourceName) })).filter(entry => !claimed.has(entry.name));
      const protectedPaths = managedTargetPaths();
      for (const [tool, directory] of skillSyncToolEntries(os.homedir())) {
        for (const entry of entries) {
          const original = path.join(directory, entry.name);
          if (!fs.existsSync(original)) continue;
          if (protectedPaths.has(path.resolve(original)) || fs.lstatSync(original).isSymbolicLink() || !skillTreesEqualForSync(entry, original)) { preserved.push(original); continue; }
          const backup = path.join(archive, tool, entry.name);
          fs.mkdirSync(path.dirname(backup), { recursive: true, mode: 0o700 });
          // Save the recovery path before the move so interruption cannot lose the receipt.
          writeAtomicNow(path.join(archive, "receipt.json"), JSON.stringify({ entries: [...archived, { original, backup }] }, null, 2));
          fs.renameSync(original, backup);
          archived.push({ original, backup });
        }
      }
    }
    const patch = new Map([["AI_TOOLS_SYNC", enabled ? "1" : "0"], ["AI_TOOLS_REFRESH_ON_SYNC", enabled ? "1" : "0"]]);
    patchDashboardEnvLocalFile(overrides => { for (const [key, value] of patch) overrides.set(key, value); });
    const packaged = getPackagedUserEnvFilePath();
    if (packaged) patchEnvFileKeys(packaged, patch, [...patch.keys()]);
    for (const [key, value] of patch) process.env[key] = value;
    return { enabled, archived: archived.length, archive: archived.length ? archive : null, preserved };
  });
}
