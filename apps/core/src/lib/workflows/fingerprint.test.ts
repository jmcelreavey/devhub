import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { execExternal } from "../exec-external";
import { artifactContentFingerprint } from "./fingerprint";

let cwd: string;
afterEach(() => { if (cwd) fs.rmSync(cwd, { recursive: true, force: true }); });
it("preserves reviewed untracked content through staging and committing, but invalidates a byte change", async () => {
  cwd = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-artifact-"));
  const git = async (...args: string[]) => (await execExternal("git", args, { cwd })).stdout.trim();
  await git("init", "-b", "main"); await git("config", "user.name", "Fixture"); await git("config", "user.email", "fixture@example.invalid");
  fs.writeFileSync(path.join(cwd, "existing.txt"), "base\n");
  await git("add", "."); await git("commit", "-m", "chore: fixture");
  const base = await git("rev-parse", "HEAD");
  fs.writeFileSync(path.join(cwd, "new.txt"), "reviewed bytes\n");
  fs.writeFileSync(path.join(cwd, "existing.txt"), "changed\n");
  const reviewed = await artifactContentFingerprint(cwd, base);
  await git("add", ".");
  expect(await artifactContentFingerprint(cwd, base)).toBe(reviewed);
  await git("commit", "-m", "feat: add reviewed file");
  expect(await artifactContentFingerprint(cwd, base)).toBe(reviewed);
  fs.appendFileSync(path.join(cwd, "new.txt"), "extra byte");
  expect(await artifactContentFingerprint(cwd, base)).not.toBe(reviewed);
});
