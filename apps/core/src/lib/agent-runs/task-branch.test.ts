import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { afterEach, expect, it } from "vitest";
import { enterTaskBranch, inspectTaskCheckout, taskCheckoutBorrowBlock } from "./task-branch";

let root: string;
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

it("queues instead of touching someone else's uncommitted work, then branches from latest main once it is clean", async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "task-branch-"));
  const origin = path.join(root, "origin.git"), repo = path.join(root, "repo");
  git(root, "init", "--bare", "-b", "main", origin);
  git(root, "clone", origin, repo);
  git(repo, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "--allow-empty", "-m", "base");
  git(repo, "push", "origin", "main");
  git(repo, "remote", "set-head", "origin", "main");
  fs.writeFileSync(path.join(repo, "theirs.ts"), "half-done edit");

  const queued = await enterTaskBranch(repo, "devhub/task-ptf-1");
  expect(queued).toMatchObject({ ok: false, wait: expect.stringContaining("theirs.ts") });
  expect(git(repo, "branch", "--show-current")).toBe("main");
  expect(fs.readFileSync(path.join(repo, "theirs.ts"), "utf8")).toBe("half-done edit");
  expect(git(repo, "stash", "list")).toBe("");

  fs.rmSync(path.join(repo, "theirs.ts"));
  await expect(enterTaskBranch(repo, "devhub/task-ptf-1")).resolves.toMatchObject({ ok: true, branch: "devhub/task-ptf-1" });
  expect(git(repo, "branch", "--show-current")).toBe("devhub/task-ptf-1");
});

it("reports a dirty or off-main checkout as blocked, and not when already on the task branch", async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "task-branch-"));
  const origin = path.join(root, "origin.git"), repo = path.join(root, "repo");
  git(root, "init", "--bare", "-b", "main", origin);
  git(root, "clone", origin, repo);
  git(repo, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "--allow-empty", "-m", "base");
  git(repo, "push", "origin", "main");
  git(repo, "remote", "set-head", "origin", "main");
  fs.writeFileSync(path.join(repo, "theirs.ts"), "half-done edit");

  const dirty = await inspectTaskCheckout(repo);
  expect(taskCheckoutBorrowBlock(dirty)).toContain("theirs.ts");
  expect(git(repo, "stash", "list")).toBe("");
  expect(fs.readFileSync(path.join(repo, "theirs.ts"), "utf8")).toBe("half-done edit");

  fs.rmSync(path.join(repo, "theirs.ts"));
  git(repo, "switch", "-c", "devhub/task-ptf-1");
  const onTask = await inspectTaskCheckout(repo);
  expect(taskCheckoutBorrowBlock(onTask, "devhub/task-ptf-1")).toBe(null);
  expect(taskCheckoutBorrowBlock(onTask)).toContain("devhub/task-ptf-1");
});
