import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { copySkillForSync } from "../../local/skill-copy";
import { upstreamOnlySkillNames } from "./catalog";
import { setUpstreamSkillsEnabled } from "./upstream-settings";

let root: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-upstream-settings-"));
  for (const [key, value] of Object.entries({ HOME: root, REPO_ROOT: root, DEVHUB_RESOURCE_ROOT: root, DEVHUB_APP_DATA: root, DEVHUB_ENV_FILE: path.join(root, ".env.local"), AI_TOOLS_ROOT: path.join(root, "upstream"), AI_TOOLS_SYNC: "1", DEVHUB_CONFIG_DIR: path.join(root, "config"), DEVHUB_PLUGIN_HOME: root, DEVHUB_PLUGIN_TARGET_HOME: root })) vi.stubEnv(key, value);
});
afterEach(() => { vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true }); });

it("parks exact upstream copies with a receipt, preserves edits and keeps disabled ownership out of collect", async () => {
  const source = path.join(root, "upstream/skills/example");
  fs.mkdirSync(source, { recursive: true });
  fs.writeFileSync(path.join(source, "SKILL.md"), "---\nname: example\n---\n\nExample upstream instructions.\n");
  const copied = path.join(root, ".codex/skills/upstream-example");
  const edited = path.join(root, ".claude/skills/upstream-example");
  for (const target of [copied, edited]) copySkillForSync({ name: "upstream-example", sourceName: "example", origin: "ai-tools", dir: source }, target);
  fs.appendFileSync(path.join(edited, "SKILL.md"), "Human edit.\n");
  const result = await setUpstreamSkillsEnabled(false);
  expect(result.archived).toBe(1);
  expect(result.preserved).toContain(edited);
  expect(fs.existsSync(copied)).toBe(false);
  expect(fs.readFileSync(path.join(edited, "SKILL.md"), "utf8")).toContain("Human edit.");
  const receipt = JSON.parse(fs.readFileSync(path.join(result.archive!, "receipt.json"), "utf8"));
  expect(fs.existsSync(path.join(receipt.entries[0].backup, "SKILL.md"))).toBe(true);
  expect(upstreamOnlySkillNames(root).has("upstream-example")).toBe(true);
  expect(fs.readFileSync(path.join(root, ".env.local"), "utf8")).toContain("AI_TOOLS_SYNC=0");
  await setUpstreamSkillsEnabled(true);
  expect(process.env.AI_TOOLS_SYNC).toBe("1");
  expect(fs.existsSync(receipt.entries[0].backup)).toBe(true);
});
