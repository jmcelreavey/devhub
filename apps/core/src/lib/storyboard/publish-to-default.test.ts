import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { publishWorkToDefaultBranch } from "./orchestrator";

// Direct push writes to a shared branch, so it must ship the task's work and never force over someone else's.
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const identity = ["-c", "user.name=Test", "-c", "user.email=test@example.com"];

describe("publishWorkToDefaultBranch", () => {
  let root: string;
  let remote: string;
  let checkout: string;
  let baseSha: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-publish-"));
    remote = path.join(root, "remote.git");
    checkout = path.join(root, "checkout");
    git(root, "init", "--bare", "--initial-branch=main", remote);
    git(root, "clone", remote, checkout);
    git(checkout, "config", "user.name", "Test");
    git(checkout, "config", "user.email", "test@example.com");
    fs.writeFileSync(path.join(checkout, "README.md"), "base\n");
    git(checkout, "add", "README.md");
    git(checkout, "commit", "-m", "base");
    git(checkout, "push", "origin", "HEAD:main");
    git(checkout, "remote", "set-head", "origin", "main");
    baseSha = git(checkout, "rev-parse", "HEAD");
  });

  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  it("commits the task's changes and fast-forwards the remote default branch", async () => {
    fs.mkdirSync(path.join(checkout, "site"));
    fs.writeFileSync(path.join(checkout, "site", "page.tsx"), "export default 1;\n");
    fs.writeFileSync(path.join(checkout, "README.md"), "changed\n");

    const problem = await publishWorkToDefaultBranch({ cwd: checkout, baseSha }, { text: "Rebuild Example (Town)" });

    expect(problem).toBeNull();
    expect(git(remote, "log", "-1", "--format=%s", "main")).toBe("feat: rebuild Example (Town)");
    expect(git(remote, "show", "main:site/page.tsx")).toBe("export default 1;");
    expect(git(checkout, "status", "--porcelain")).toBe("");
    // Running again after a crash between push and Ready must not commit or push anything new.
    expect(await publishWorkToDefaultBranch({ cwd: checkout, baseSha }, { text: "Rebuild Example (Town)" })).toBeNull();
    expect(git(remote, "rev-list", "--count", "main")).toBe("2");
  });

  it.each(["before publication", "during push"])("rebases and re-verifies when main moves %s", async (timing) => {
    const other = path.join(root, "other");
    git(root, "clone", remote, other);
    fs.writeFileSync(path.join(other, "OTHER.md"), "someone else\n");
    git(other, "add", "OTHER.md");
    git(other, ...identity, "commit", "-m", "someone else's work");
    const theirs = git(other, "rev-parse", "HEAD");
    if (timing === "before publication") git(other, "push", "origin", "HEAD:main");
    else {
      const hook = path.join(checkout, ".git", "hooks", "pre-push");
      fs.writeFileSync(hook, `#!/bin/sh\nrm -- "$0"\ngit -C '${other}' push origin HEAD:main\n`);
      fs.chmodSync(hook, 0o755);
    }

    fs.writeFileSync(path.join(checkout, "mine.md"), "mine\n");
    const problem = await publishWorkToDefaultBranch({ cwd: checkout, baseSha }, { text: "Mine" });

    expect(problem).toEqual({ rebasedOnto: theirs });
    expect(git(remote, "rev-parse", "main")).toBe(theirs);
    expect(git(checkout, "show", "HEAD:mine.md")).toBe("mine");
    expect(git(checkout, "show", "HEAD:OTHER.md")).toBe("someone else");
    expect(git(checkout, "status", "--porcelain")).toBe("");
    // A crash before recording the new base must not publish using the old verification.
    expect(await publishWorkToDefaultBranch({ cwd: checkout, baseSha }, { text: "Mine" })).toEqual({ rebasedOnto: theirs });
    expect(git(remote, "rev-parse", "main")).toBe(theirs);
    // Auto mode supplies the new base only after invalidating review and QA.
    expect(await publishWorkToDefaultBranch({ cwd: checkout, baseSha: theirs }, { text: "Mine" })).toBeNull();
    expect(git(remote, "show", "main:mine.md")).toBe("mine");
    expect(git(remote, "show", "main:OTHER.md")).toBe("someone else");
    expect(git(remote, "rev-list", "--count", "main")).toBe("3");
  });

  it("aborts a conflicting rebase and preserves both committed versions", async () => {
    const other = path.join(root, "other");
    git(root, "clone", remote, other);
    fs.writeFileSync(path.join(other, "README.md"), "their version\n");
    git(other, "add", "README.md");
    git(other, ...identity, "commit", "-m", "their change");
    git(other, "push", "origin", "HEAD:main");
    const theirs = git(remote, "rev-parse", "main");
    fs.writeFileSync(path.join(checkout, "README.md"), "my version\n");

    const problem = await publishWorkToDefaultBranch({ cwd: checkout, baseSha }, { text: "Mine" });

    expect(problem).toEqual(expect.stringMatching(/conflict.*preserved/i));
    expect(git(remote, "rev-parse", "main")).toBe(theirs);
    expect(git(checkout, "show", "HEAD:README.md")).toBe("my version");
    expect(git(checkout, "status", "--porcelain")).toBe("");
    expect(fs.existsSync(path.join(checkout, ".git", "rebase-merge"))).toBe(false);
    expect(fs.existsSync(path.join(checkout, ".git", "rebase-apply"))).toBe(false);
  });

  it("preserves an existing conflicted operation instead of committing or aborting it", async () => {
    git(checkout, "checkout", "-b", "other");
    fs.writeFileSync(path.join(checkout, "README.md"), "other\n");
    git(checkout, "commit", "-am", "other");
    git(checkout, "checkout", "main");
    fs.writeFileSync(path.join(checkout, "README.md"), "mine\n");
    git(checkout, "commit", "-am", "mine");
    expect(() => git(checkout, "merge", "other")).toThrow();
    const head = git(checkout, "rev-parse", "HEAD");
    const status = git(checkout, "status", "--porcelain");

    expect(await publishWorkToDefaultBranch({ cwd: checkout, baseSha }, { text: "Mine" })).toMatch(/operation is in progress/);

    expect(git(checkout, "rev-parse", "HEAD")).toBe(head);
    expect(git(checkout, "status", "--porcelain")).toBe(status);
    expect(fs.existsSync(path.join(checkout, ".git", "MERGE_HEAD"))).toBe(true);
    expect(git(remote, "rev-parse", "main")).toBe(baseSha);
  });

  it("does not rebase a rewritten remote history", async () => {
    const other = path.join(root, "other");
    git(root, "clone", remote, other);
    git(other, "checkout", "--orphan", "replacement");
    fs.writeFileSync(path.join(other, "README.md"), "replacement\n");
    git(other, "add", "README.md");
    git(other, ...identity, "commit", "-m", "replacement");
    git(other, "push", "--force", "origin", "HEAD:main");
    const theirs = git(remote, "rev-parse", "main");
    fs.writeFileSync(path.join(checkout, "mine.md"), "mine\n");

    expect(await publishWorkToDefaultBranch({ cwd: checkout, baseSha }, { text: "Mine" })).toMatch(/remote history changed/i);

    expect(git(remote, "rev-parse", "main")).toBe(theirs);
    expect(git(checkout, "show", "HEAD:mine.md")).toBe("mine");
    expect(git(checkout, "status", "--porcelain")).toBe("");
  });
});
