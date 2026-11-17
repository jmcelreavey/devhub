import { afterEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildSyncPreview } from "./preview";
import { SKILL_SYNC_EXCLUDE_TOOLS_ENV, verifySync } from "./skills";

describe("buildSyncPreview", () => {
  const prevHome = process.env.HOME;
  const prevExcludedTools = process.env[SKILL_SYNC_EXCLUDE_TOOLS_ENV];

  afterEach(() => {
    vi.unstubAllEnvs();
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
    if (prevExcludedTools === undefined) delete process.env[SKILL_SYNC_EXCLUDE_TOOLS_ENV];
    else process.env[SKILL_SYNC_EXCLUDE_TOOLS_ENV] = prevExcludedTools;
  });

  it("shows skill writes without pruning by default", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-preview-home-"));
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-preview-repo-"));
    process.env.HOME = home;

    fs.mkdirSync(path.join(repo, "skills/shared/alpha"), { recursive: true });
    fs.writeFileSync(path.join(repo, "skills/shared/alpha/SKILL.md"), "repo alpha\n");
    fs.mkdirSync(path.join(repo, "skills/shared/ignored"), { recursive: true });
    fs.writeFileSync(path.join(repo, "skills/shared/ignored/SKILL.md"), "repo ignored\n");

    const target = path.join(home, ".codex/skills");
    fs.mkdirSync(path.join(target, "alpha"), { recursive: true });
    fs.writeFileSync(path.join(target, "alpha/SKILL.md"), "local alpha\n");
    fs.mkdirSync(path.join(target, "old"), { recursive: true });
    fs.writeFileSync(path.join(target, "old/SKILL.md"), "old\n");
    fs.mkdirSync(path.join(target, "ignored"), { recursive: true });
    fs.writeFileSync(path.join(target, "ignored/SKILL.md"), "local ignored\n");

    const preview = buildSyncPreview({ kind: "skill", repoRoot: repo, exclude: ["ignored"] });
    const codex = preview.targets.find((targetPreview) => targetPreview.tool === "codex");

    expect(codex?.writes).toEqual([{ name: "alpha", reason: "changed" }]);
    expect(codex?.prunes).toEqual([]);
    expect(preview.sourceCount).toBe(1);
  });

  it("shows skill prunes only when prune is enabled", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-preview-home-"));
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-preview-repo-"));
    process.env.HOME = home;

    fs.mkdirSync(path.join(repo, "skills/shared/alpha"), { recursive: true });
    fs.writeFileSync(path.join(repo, "skills/shared/alpha/SKILL.md"), "repo alpha\n");

    const target = path.join(home, ".codex/skills");
    fs.mkdirSync(path.join(target, "old"), { recursive: true });
    fs.writeFileSync(path.join(target, "old/SKILL.md"), "old\n");

    const preview = buildSyncPreview({ kind: "skill", repoRoot: repo, prune: true });
    const codex = preview.targets.find((targetPreview) => targetPreview.tool === "codex");

    expect(codex?.prunes).toEqual(["old"]);
  });

  it("does not keep reporting deliberately parked defaults as missing", async () => {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-preview-defaults-"));
    process.env.HOME = repo;
    vi.stubEnv("AI_TOOLS_SYNC", "0");
    try {
      fs.mkdirSync(path.join(repo, "skills/shared/project-graveyard"), { recursive: true });
      fs.writeFileSync(path.join(repo, "skills/shared/project-graveyard/SKILL.md"), "parked\n");
      const target = path.join(repo, ".codex/skills/project-graveyard");
      fs.mkdirSync(target, { recursive: true });
      fs.writeFileSync(path.join(target, "SKILL.md"), "Keep this excluded skill\n");
      const preview = buildSyncPreview({ kind: "skill", repoRoot: repo, prune: true });
      expect(preview.targets.flatMap(target => target.writes)).toEqual([]);
      expect(preview.targets.flatMap(target => target.prunes)).toEqual([]);
      expect((await verifySync({ repoRoot: repo, emit: () => {} })).missing).toEqual([]);
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });

  it("omits configured skill-sync targets", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-preview-home-"));
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-preview-repo-"));
    process.env.HOME = home;
    process.env[SKILL_SYNC_EXCLUDE_TOOLS_ENV] = "agents";

    fs.mkdirSync(path.join(repo, "skills/shared/alpha"), { recursive: true });
    fs.writeFileSync(path.join(repo, "skills/shared/alpha/SKILL.md"), "repo alpha\n");

    const preview = buildSyncPreview({ kind: "skill", repoRoot: repo });
    expect(preview.targets.some((target) => target.tool === "agents")).toBe(false);
  });

  it("shows agent writes and respects prune=false", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-preview-home-"));
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-preview-repo-"));
    process.env.HOME = home;

    fs.mkdirSync(path.join(repo, "agents/shared"), { recursive: true });
    fs.writeFileSync(path.join(repo, "agents/shared/reviewer.md"), "repo reviewer\n");

    const target = path.join(home, ".config/opencode/agent");
    fs.mkdirSync(target, { recursive: true });
    fs.writeFileSync(path.join(target, "old.md"), "old\n");

    const preview = buildSyncPreview({ kind: "agent", repoRoot: repo, prune: false });
    const opencode = preview.targets.find(
      (targetPreview) => targetPreview.tool === "opencode" && targetPreview.path.endsWith(".config/opencode/agent"),
    );

    expect(opencode?.writes).toEqual([{ name: "reviewer", reason: "missing" }]);
    expect(opencode?.prunes).toEqual([]);
  });
});
