import assert from "node:assert/strict";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import {
  groupProjectsUnderParents,
  installWorktreeSidebarGroups,
  isWorktreePath,
  parentRepoFromWorktreePath,
  rememberSidebarProjects,
  worktreeGroupTitle,
} from "./paseo-web-worktree-groups.mjs";

const developer = "/Users/jmcelreavey/Developer";

test("maps DevHub and Paseo worktree paths to the parent repo", () => {
  assert.equal(
    parentRepoFromWorktreePath(`${developer}/.devhub-worktrees/app/app-PTF-5375-run-mwalfkw8-b26a020d`),
    `${developer}/app`,
  );
  assert.equal(
    parentRepoFromWorktreePath(`${developer}/app/.git/devhub-worktrees/app-PTF-5102-run-mulq9s4u-a17b2a27`),
    `${developer}/app`,
  );
  assert.equal(parentRepoFromWorktreePath(`${developer}/spriteforge/.paseo/worktrees/feature-x`), `${developer}/spriteforge`);
  assert.equal(parentRepoFromWorktreePath(`${developer}/app/.devhub/checkouts/hotfix`), `${developer}/app`);
  assert.equal(
    parentRepoFromWorktreePath(`${developer}/devhub-wt/item3-team`, { knownRoots: [`${developer}/devhub-private`, `${developer}/app`] }),
    `${developer}/devhub-private`,
  );
  assert.equal(
    parentRepoFromWorktreePath(`${developer}/devhub-orch/lane-a`, { knownRoots: [`${developer}/devhub-private`] }),
    `${developer}/devhub-private`,
  );
  assert.equal(
    parentRepoFromWorktreePath(`${developer}/northing-glm-ui`, { mainRepoRoot: `${developer}/northing` }),
    `${developer}/northing`,
  );
  assert.equal(parentRepoFromWorktreePath(`${developer}/northing-glm-ui`), null);
  assert.equal(parentRepoFromWorktreePath(`${developer}/devhub-private/notes`), null);
  assert.equal(parentRepoFromWorktreePath(`${developer}/app`), null);
  assert.equal(isWorktreePath(`${developer}/.devhub-worktrees/app/app-PTF-5375-run-mwalfkw8-b26a020d`), true);
  assert.equal(isWorktreePath(`${developer}/app`), false);
  assert.equal(isWorktreePath("/private/var/folders/tmp/devhub-generation-MwYOXq"), false);
});

test("groups worktree projects under the parent and leaves subdirectory projects alone", () => {
  const grouped = groupProjectsUnderParents([
    { name: "app", path: `${developer}/app` },
    { name: "app-PTF-5375-run-mwalfkw8-b26a020d", path: `${developer}/.devhub-worktrees/app/app-PTF-5375-run-mwalfkw8-b26a020d` },
    { name: "app-PTF-5371-run-mwalfo85-aeb6e463", path: `${developer}/.devhub-worktrees/app/app-PTF-5371-run-mwalfo85-aeb6e463` },
    { name: "devhub-private", path: `${developer}/devhub-private` },
    { name: "notes", path: `${developer}/devhub-private/notes` },
    { name: "glm-ui-overhaul", path: `${developer}/northing-glm-ui`, mainRepoRoot: `${developer}/northing` },
    { name: "northing", path: `${developer}/northing` },
  ]);

  assert.deepEqual(grouped.parents.map((row) => [row.project.name, row.worktrees.map((tree) => tree.name)]), [
    ["app", ["app-PTF-5375-run-mwalfkw8-b26a020d", "app-PTF-5371-run-mwalfo85-aeb6e463"]],
    ["northing", ["glm-ui-overhaul"]],
  ]);
  assert.deepEqual(grouped.ungrouped.map((project) => project.name), ["devhub-private", "notes"]);
});

test("falls back to the parent project name when only labels are available", () => {
  const grouped = groupProjectsUnderParents([
    { name: "app" },
    { name: "app-PTF-5399-run-mwalu1n9-7202ce57" },
    { name: "notes" },
    { name: "devhub-private" },
  ]);
  assert.deepEqual(grouped.parents.map((row) => [row.project.name, row.worktrees.map((tree) => tree.name)]), [
    ["app", ["app-PTF-5399-run-mwalu1n9-7202ce57"]],
  ]);
  assert.deepEqual(grouped.ungrouped.map((project) => project.name), ["notes", "devhub-private"]);
});

test("installs a collapsed Worktrees group under the parent and remembers the toggle", () => {
  const dom = new JSDOM(`<!doctype html><div data-testid="sidebar-project-list">
    <div><span>app</span><div>Main chat</div></div>
    <div><span>app-PTF-5375-run-mwalfkw8-b26a020d</span><div>Worktree chat</div></div>
    <div><span>devhub-private</span></div>
  </div>`);
  const storage = memoryStorage();
  rememberSidebarProjects([
    { projectName: "app", iconWorkingDir: `${developer}/app` },
    { projectName: "app-PTF-5375-run-mwalfkw8-b26a020d", iconWorkingDir: `${developer}/.devhub-worktrees/app/app-PTF-5375-run-mwalfkw8-b26a020d` },
    { projectName: "devhub-private", iconWorkingDir: `${developer}/devhub-private` },
  ]);
  const session = installWorktreeSidebarGroups(dom.window.document, { storage });
  const list = dom.window.document.querySelector('[data-testid="sidebar-project-list"]');
  const group = list.querySelector("[data-devhub-worktree-group]");
  const toggle = group.querySelector("[data-devhub-worktree-group-toggle]");
  const items = group.querySelector("[data-devhub-worktree-group-items]");
  assert.equal(worktreeGroupTitle(1), "Worktrees (1)");
  assert.equal(toggle.textContent, "▸ Worktrees (1)");
  assert.equal(toggle.getAttribute("aria-expanded"), "false");
  assert.equal(items.hidden, true);
  assert.equal(items.textContent.includes("app-PTF-5375-run-mwalfkw8-b26a020d"), true);
  assert.equal(group.parentElement.querySelector("span").textContent, "app");
  assert.equal(items.contains(group.parentElement) === false, true);
  assert.equal([...list.children].filter((child) => child.querySelector?.("span")?.textContent === "app-PTF-5375-run-mwalfkw8-b26a020d").length, 0);

  toggle.click();
  assert.equal(toggle.getAttribute("aria-expanded"), "true");
  assert.equal(items.hidden, false);
  assert.equal(JSON.parse(storage.getItem("devhub:paseo:worktree-group-collapsed"))[`${developer}/app`], false);

  session.stop();
  installWorktreeSidebarGroups(dom.window.document, { storage }).stop();
  assert.equal(list.querySelectorAll("[data-devhub-worktree-group]").length, 1);
});

test("leaves the sidebar alone when the project list is missing", () => {
  const dom = new JSDOM(`<!doctype html><div>app-PTF-5375-run-mwalfkw8-b26a020d</div>`);
  installWorktreeSidebarGroups(dom.window.document, { projects: [{ name: "app", path: `${developer}/app` }] }).stop();
  assert.equal(dom.window.document.querySelector("[data-devhub-worktree-group]"), null);
});

function memoryStorage() {
  const data = new Map();
  return {
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => { data.set(key, String(value)); },
  };
}
