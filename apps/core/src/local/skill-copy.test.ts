import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { replaceSkillForSync } from "./skill-copy";

const roots: string[] = [];
afterEach(() => { vi.restoreAllMocks(); for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });
it("preserves a working skill if copying or promoting its replacement fails", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-skill-replace-")); roots.push(root);
  const source = path.join(root, "source"), target = path.join(root, "target");
  fs.mkdirSync(target); fs.writeFileSync(path.join(target, "SKILL.md"), "Keep my working skill");
  const entry = { name: "example", origin: "devhub" as const, dir: source };
  expect(() => replaceSkillForSync(entry, target)).toThrow();
  expect(fs.readFileSync(path.join(target, "SKILL.md"), "utf8")).toBe("Keep my working skill");
  fs.mkdirSync(source); fs.writeFileSync(path.join(source, "SKILL.md"), "New skill");
  const rename = fs.renameSync;
  vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
    if (path.basename(String(from)) === "next") throw new Error("Disk write failed");
    rename(from, to);
  });
  expect(() => replaceSkillForSync(entry, target)).toThrow("Disk write failed");
  expect(fs.readFileSync(path.join(target, "SKILL.md"), "utf8")).toBe("Keep my working skill");
});
