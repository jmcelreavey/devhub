import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { afterEach, expect, it } from "vitest";
import { baselineTestGap, diagnosticPaths, endsWithJest, ENV_FLAKE, failingSpecs, preexistingCheckGap } from "./preexisting-check";

let root: string;
afterEach(() => { if (root) fs.rmSync(root, { recursive: true, force: true }); });

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" });

it("extracts TypeScript diagnostic paths from a check log", () => {
  expect(diagnosticPaths("error TS2769 at unchanged src/components/tout/tout.spec.tsx:563 and apps/ui/foo.ts:12")).toEqual([
    "src/components/tout/tout.spec.tsx",
    "apps/ui/foo.ts",
  ]);
  expect(diagnosticPaths("no paths here")).toEqual([]);
});

it("treats a failure as pre-existing when every cited file matches the approved base", async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "preexisting-check-"));
  git(root, "init", "-b", "main");
  git(root, "config", "user.email", "t@t");
  git(root, "config", "user.name", "t");
  fs.mkdirSync(path.join(root, "src/components/tout"), { recursive: true });
  fs.writeFileSync(path.join(root, "src/components/tout/tout.spec.tsx"), "preexisting error\n");
  fs.writeFileSync(path.join(root, "src/watch.ts"), "old\n");
  git(root, "add", ".");
  git(root, "commit", "-m", "base");
  const base = git(root, "rev-parse", "HEAD").trim();
  fs.writeFileSync(path.join(root, "src/watch.ts"), "new work\n");

  const reason = "npx tsc --noEmit failed with TS2769 at unchanged src/components/tout/tout.spec.tsx:563";
  await expect(preexistingCheckGap(root, base, reason)).resolves.toMatch(/Pre-existing at/);
  fs.writeFileSync(path.join(root, "src/components/tout/tout.spec.tsx"), "changed in this work\n");
  await expect(preexistingCheckGap(root, base, reason)).resolves.toBeNull();
  await expect(preexistingCheckGap(root, base, "failed, but no file path")).resolves.toBeNull();
});

const jestLog = (...specs: string[]) => specs.map((spec) => `FAIL src/${spec}`).join("\n") + `\nTest Suites: ${specs.length} failed, 3 passed, 4 total`;

it("reads failing Jest specs only when Jest finished, and knows when Jest is the last step", () => {
  expect(failingSpecs("\x1b[31m FAIL \x1b[39m src/a.spec.tsx\nPASS src/b.spec.ts\nTest Suites: 1 failed, 1 passed, 2 total")).toEqual(["src/a.spec.tsx"]);
  expect(failingSpecs("FAIL src/a.spec.tsx\n(killed before the summary)")).toEqual([]);
  expect(endsWithJest("npm run lint && npm test -- --ci")).toBe(true);
  expect(endsWithJest("npm test && npm run lint")).toBe(false);
  expect(ENV_FLAKE.test("TypeError: getUIRuntimeHolder is not a function")).toBe(true);
  expect(ENV_FLAKE.test("Expected 2, received 3")).toBe(false);
});

it("records a gap only when every failing spec also fails on the approved base", async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "baseline-check-"));
  git(root, "init", "-b", "main");
  git(root, "config", "user.email", "t@t");
  git(root, "config", "user.name", "t");
  fs.mkdirSync(path.join(root, "src"));
  fs.mkdirSync(path.join(root, "node_modules"));
  fs.writeFileSync(path.join(root, ".gitignore"), "node_modules\n");
  fs.writeFileSync(path.join(root, "src/old.spec.ts"), "old\n");
  git(root, "add", ".");
  git(root, "commit", "-m", "base");
  const base = git(root, "rev-parse", "HEAD").trim();
  fs.writeFileSync(path.join(root, "src/new.spec.ts"), "new\n");
  const seen: string[][] = [];

  await expect(baselineTestGap(root, base, jestLog("old.spec.ts"), async (dir, specs) => {
    seen.push(specs);
    expect(fs.existsSync(path.join(dir, "node_modules"))).toBe(true);
    return jestLog("old.spec.ts");
  })).resolves.toMatch(/Pre-existing at .*src\/old\.spec\.ts also fails/);
  expect(seen).toEqual([["src/old.spec.ts"]]);
  await expect(baselineTestGap(root, base, jestLog("old.spec.ts"), async () => "Test Suites: 1 passed, 1 total")).resolves.toBeNull();
  await expect(baselineTestGap(root, base, jestLog("old.spec.ts", "new.spec.ts"), async () => { throw new Error("must not run a spec that is new in this change"); })).resolves.toBeNull();
  expect(git(root, "worktree", "list").trim().split("\n")).toHaveLength(1);
  expect(fs.existsSync(path.join(root, "node_modules"))).toBe(true);
});
