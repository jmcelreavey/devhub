/** Group DevHub worktree projects under their parent repo in Paseo's sidebar. */

const LIST_TEST_ID = "sidebar-project-list";
const GROUP_ATTR = "data-devhub-worktree-group";
const STORAGE_KEY = "devhub:paseo:worktree-group-collapsed";
const REMEMBERED = { projects: [] };

export function normalizeRepoPath(path) {
  if (typeof path !== "string" || !path.trim()) return "";
  let value = path.trim().replace(/\\/g, "/").replace(/\/+$/, "");
  if (value.startsWith("/private/var/")) value = value.slice("/private".length);
  return value;
}

/**
 * Map a worktree checkout to its main repo root using known path conventions
 * and, when provided, Paseo's `mainRepoRoot`.
 */
export function parentRepoFromWorktreePath(path, options = {}) {
  const explicit = normalizeRepoPath(options.mainRepoRoot || "");
  const current = normalizeRepoPath(path);
  if (explicit && explicit !== current) return explicit;
  if (!current) return null;

  const paseo = current.indexOf("/.paseo/worktrees/");
  if (paseo !== -1) return current.slice(0, paseo) || null;

  const gitDevhub = current.indexOf("/.git/devhub-worktrees/");
  if (gitDevhub !== -1) return current.slice(0, gitDevhub) || null;

  const hidden = current.indexOf("/.devhub-worktrees/");
  if (hidden !== -1) {
    const rest = current.slice(hidden + "/.devhub-worktrees/".length);
    const repo = rest.split("/").filter(Boolean)[0];
    return repo ? `${current.slice(0, hidden)}/${repo}` : null;
  }

  const checkouts = current.indexOf("/.devhub/checkouts/");
  if (checkouts !== -1) return current.slice(0, checkouts) || null;

  const nest = current.match(/^(.*)\/(devhub-wt|devhub-orch)(?:\/|$)/);
  if (nest) {
    const preferred = normalizeRepoPath(`${nest[1]}/devhub-private`);
    const roots = new Set((options.knownRoots || []).map(normalizeRepoPath).filter(Boolean));
    if (!roots.size || roots.has(preferred)) return preferred;
  }

  return null;
}

export function isWorktreePath(path, options = {}) {
  const current = normalizeRepoPath(path);
  const parent = parentRepoFromWorktreePath(current, options);
  return Boolean(parent && parent !== current);
}

export function extractSidebarProjects(input) {
  const rows = Array.isArray(input) ? input : input?.projects;
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((row) => {
    const path = row?.iconWorkingDir || row?.rootPath || row?.path || row?.hosts?.[0]?.iconWorkingDir || "";
    const name = row?.projectName || row?.name || row?.displayName || "";
    const id = row?.viewKey || row?.projectId || row?.id || path || name;
    if (!name && !path) return [];
    return [{ id: String(id), name: String(name || basename(path)), path: normalizeRepoPath(path), mainRepoRoot: row?.mainRepoRoot || null }];
  });
}

export function rememberSidebarProjects(input) {
  const projects = extractSidebarProjects(input);
  if (projects.length) REMEMBERED.projects = projects;
  return REMEMBERED.projects;
}

/**
 * Split a sidebar project list into parents with worktree children.
 * Subdirectory projects (for example `repo/notes`) stay ungrouped unless they
 * are a worktree or have a distinct `mainRepoRoot`.
 */
export function groupProjectsUnderParents(projects, options = {}) {
  const list = extractSidebarProjects(projects);
  const byPath = new Map();
  for (const project of list) {
    if (project.path && !byPath.has(project.path)) byPath.set(project.path, project);
  }
  const knownRoots = [...byPath.keys(), ...(options.knownRoots || [])];
  const worktreesByParent = new Map();
  const ungrouped = [];
  const claimed = new Set();

  for (const project of list) {
    const parentPath = parentRepoFromWorktreePath(project.path, { mainRepoRoot: project.mainRepoRoot, knownRoots });
    const parent = (parentPath && parentPath !== project.path && byPath.get(parentPath))
      || guessParentByName(project, list);
    if (!parent || parent === project || claimed.has(parent.id)) {
      ungrouped.push(project);
      continue;
    }
    const group = worktreesByParent.get(parent.id) || [];
    group.push(project);
    worktreesByParent.set(parent.id, group);
    claimed.add(project.id);
  }

  const parents = [];
  const seen = new Set();
  for (const project of list) {
    if (claimed.has(project.id)) continue;
    const worktrees = worktreesByParent.get(project.id) || [];
    if (worktrees.length) {
      parents.push({ project, worktrees });
      seen.add(project.id);
    }
  }
  return {
    parents,
    ungrouped: ungrouped.filter((project) => !seen.has(project.id) && !claimed.has(project.id)),
  };
}

export function worktreeGroupTitle(count) {
  return `Worktrees (${count})`;
}

/** Rearrange `[data-testid="sidebar-project-list"]` in place. No-ops if the markup is unfamiliar. */
export function installWorktreeSidebarGroups(document, options = {}) {
  if (!document?.querySelector || installWorktreeSidebarGroups.installed?.get?.(document)) {
    return installWorktreeSidebarGroups.installed?.get?.(document) || { stop() {} };
  }
  const storage = options.storage || (typeof localStorage !== "undefined" ? localStorage : null);
  let applying = false;

  const apply = () => {
    if (applying) return;
    const list = document.querySelector(`[data-testid="${LIST_TEST_ID}"]`);
    if (!list) return;
    const projects = options.projects || REMEMBERED.projects;
    applying = true;
    try { applyWorktreeGroups(list, projects, storage); }
    catch { /* Paseo re-rendered or the sidebar shape changed; leave it alone. */ }
    finally { applying = false; }
  };

  const observer = typeof MutationObserver === "undefined" ? null : new MutationObserver(apply);
  observer?.observe(document.documentElement || document.body, { subtree: true, childList: true });
  apply();
  const session = { stop() { observer?.disconnect(); installWorktreeSidebarGroups.installed?.delete?.(document); } };
  (installWorktreeSidebarGroups.installed ??= new WeakMap()).set(document, session);
  return session;
}

function basename(path) {
  const clean = normalizeRepoPath(path);
  const parts = clean.split("/").filter(Boolean);
  return parts[parts.length - 1] || clean;
}

function looksLikeWorktreeName(name) {
  return /(?:^|\/)devhub\/agent\//.test(name) || /-run-[0-9a-z]+(?:-[0-9a-f]+)?$/i.test(name) || /-PTF-\d+/i.test(name) || /(?:^|-)PTF-\d+/i.test(name);
}

function guessParentByName(project, list) {
  if (!project.name || !looksLikeWorktreeName(project.name)) return null;
  const matches = list.filter((candidate) => candidate !== project && candidate.name && (
    project.name.startsWith(`${candidate.name}-`) || project.name.startsWith(`${candidate.name}/`)
  ));
  matches.sort((a, b) => b.name.length - a.name.length);
  return matches[0] || null;
}

function collapsedState(storage) {
  try {
    const raw = storage?.getItem?.(STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function writeCollapsedState(storage, key, collapsed) {
  if (!storage?.setItem) return;
  const next = collapsedState(storage);
  next[key] = collapsed;
  try { storage.setItem(STORAGE_KEY, JSON.stringify(next)); } catch { /* Quota or private mode. */ }
}

function titleNode(root, name) {
  const needle = name.trim();
  if (!needle) return null;
  const nodes = root.querySelectorAll ? root.querySelectorAll("*") : [];
  for (const node of [root, ...nodes]) {
    const group = node.closest?.(`[${GROUP_ATTR}]`);
    const rootGroup = root.closest?.(`[${GROUP_ATTR}]`);
    if (group && group !== rootGroup) continue;
    const texts = [...(node.childNodes || [])].filter((child) => child.nodeType === 3).map((child) => child.textContent.trim()).filter(Boolean);
    if (texts.length === 1 && texts[0] === needle) return node;
  }
  return null;
}

function itemContainer(list) {
  const own = [...list.children].filter((node) => node.nodeType === 1 && !node.hasAttribute?.(GROUP_ATTR));
  if (own.length === 1 && own[0].children.length > 1) return own[0];
  return list;
}

function findProjectItems(list, projects) {
  const names = [...new Set(projects.map((project) => project.name).filter(Boolean))].sort((a, b) => b.length - a.length);
  const container = itemContainer(list);
  const items = [];
  const visit = (child) => {
    if (child.nodeType !== 1) return;
    if (child.hasAttribute?.(GROUP_ATTR)) {
      for (const nested of child.querySelector("[data-devhub-worktree-group-items]")?.children || []) visit(nested);
      return;
    }
    const name = names.find((candidate) => titleNode(child, candidate));
    if (name) items.push({ el: child, project: projects.find((project) => project.name === name) });
    for (const group of child.querySelectorAll?.(`[${GROUP_ATTR}]`) || []) {
      for (const nested of group.querySelector("[data-devhub-worktree-group-items]")?.children || []) visit(nested);
    }
  };
  for (const child of [...container.children]) visit(child);
  return { container, items };
}

function applyWorktreeGroups(list, projectInput, storage) {
  const projects = extractSidebarProjects(projectInput);
  if (!projects.length) return;
  const { container, items } = findProjectItems(list, projects);
  if (!items.length) return;
  const byName = new Map(items.map((item) => [item.project.name, item]));
  const grouped = groupProjectsUnderParents(projects);
  if (!grouped.parents.length) return;

  for (const { project, worktrees } of grouped.parents) {
    const parent = byName.get(project.name);
    const children = worktrees.map((tree) => byName.get(tree.name)).filter(Boolean);
    if (!parent || children.length !== worktrees.length) continue;
    const key = project.path || project.id || project.name;
    const collapsed = collapsedState(storage)[key] !== false;
    let group = [...parent.el.querySelectorAll?.(`[${GROUP_ATTR}]`) || []].find((node) => node.getAttribute("data-parent") === key)
      || container.querySelector?.(`[${GROUP_ATTR}][data-parent="${cssEscape(key)}"]`);
    if (!group || group.closest(`[data-testid="${LIST_TEST_ID}"]`) !== list) {
      group = list.ownerDocument.createElement("div");
      group.setAttribute(GROUP_ATTR, "");
      group.setAttribute("data-parent", key);
      group.setAttribute("role", "group");
      const toggle = list.ownerDocument.createElement("button");
      toggle.type = "button";
      toggle.setAttribute("data-devhub-worktree-group-toggle", "");
      toggle.style.cssText = "display:flex;align-items:center;gap:6px;width:100%;margin:2px 0 0;padding:6px 8px 6px 20px;border:0;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer;opacity:.75";
      toggle.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        const next = toggle.getAttribute("aria-expanded") === "true";
        writeCollapsedState(storage, key, next);
        applyWorktreeGroups(list, projectInput, storage);
      });
      const body = list.ownerDocument.createElement("div");
      body.setAttribute("data-devhub-worktree-group-items", "");
      group.append(toggle, body);
    }
    const toggle = group.querySelector("[data-devhub-worktree-group-toggle]");
    const body = group.querySelector("[data-devhub-worktree-group-items]");
    if (!toggle || !body) continue;
    toggle.setAttribute("aria-expanded", collapsed ? "false" : "true");
    toggle.setAttribute("aria-label", worktreeGroupTitle(children.length));
    toggle.textContent = `${collapsed ? "▸" : "▾"} ${worktreeGroupTitle(children.length)}`;
    body.hidden = collapsed;
    for (const child of children) body.append(child.el);
    if (group.parentElement !== parent.el) parent.el.append(group);
  }
}

function cssEscape(value) {
  return typeof CSS !== "undefined" && CSS.escape ? CSS.escape(value) : String(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}
