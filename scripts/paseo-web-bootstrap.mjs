import fs from "node:fs";
import path from "node:path";
import { installComposerKeyboard, markComposerSubmitControl } from "./paseo-web-keyboard.mjs";
import { protectImageEncoding } from "./paseo-web-image-send.mjs";
import { gzipSync, brotliCompressSync, constants } from "node:zlib";
import { createHash } from "node:crypto";

const marker = "data-devhub-paseo-bootstrap";

function readOptionalSiblingScript(relative) {
  try {
    return fs.readFileSync(new URL(relative, import.meta.url), "utf8")
      .replaceAll("\r\n", "\n")
      .replace(/^export /gm, "");
  } catch (error) {
    if (error?.code === "ENOENT") return "";
    throw error;
  }
}

const worktreeGroupRuntime = readOptionalSiblingScript("./paseo-web-worktree-groups.mjs");

/** The daemon-served UI has no password bootstrap API; its normal host registry is browser-local. */
export function withDevHubBootstrap(html, bundleVersion) {
  // Re-patch an already patched page so bootstrap fixes reach existing installs, not only fresh Paseo versions.
  const patched = html.match(new RegExp(`<script ${marker}>[\\s\\S]*?</script>`));
  const entry = patched
    ? patched[0].match(/const bundle = ("\/_expo\/static\/js\/web\/[^"]+\.js(?:\?[^"]*)?");/)
    : html.match(/<script src="(\/_expo\/static\/js\/web\/[^"]+\.js(?:\?[^"]*)?)" defer><\/script>/);
  if (!entry) throw new Error("Paseo's web UI entry point changed; cannot enable DevHub connection bootstrap.");
  const originalBundle = patched ? JSON.parse(entry[1]) : entry[1];
  const bundle = bundleVersion ? originalBundle.split("?")[0] + "?devhub=" + bundleVersion : originalBundle;
  const script = `<script ${marker}>
(() => {
  let worktreeGroups = { installWorktreeSidebarGroups() {}, rememberSidebarProjects() {} };
  try { worktreeGroups = new Function(${JSON.stringify(worktreeGroupRuntime + "\nreturn { installWorktreeSidebarGroups, rememberSidebarProjects };")})(); } catch { /* Grouping stays off if the helper fails to evaluate. */ }
  const bundle = ${JSON.stringify(bundle)};
  let started = false;
  const start = () => {
    if (started) return;
    started = true;
    const script = document.createElement("script");
    script.src = bundle;
    document.body.appendChild(script);
  };
  if (window.parent === window) { try { worktreeGroups.installWorktreeSidebarGroups(document); } catch { /* Sidebar grouping is optional. */ } start(); return; }
  // Capture Metro module ids before the bundle assigns __d/__r so a later
  // navigate can call Paseo's own workspace API instead of resetRoot().
  const metro = { require: null, navId: null, routeId: null };
  const hookGlobal = (target, name, wrap) => {
    if (!target) return;
    let value;
    try { value = target[name]; } catch { return; }
    const apply = next => { value = wrap(next); };
    try {
      Object.defineProperty(target, name, {
        configurable: true,
        enumerable: true,
        get() { return value; },
        set(next) { apply(next); }
      });
    } catch { /* Non-configurable bindings fall back to history navigation. */ }
    if (value) apply(value);
  };
  const hookDefine = define => function (factory, id, deps) {
    let src;
    try { src = Function.prototype.toString.call(factory); } catch { src = ""; }
    const wrapSidebar = src.includes("buildSidebarProjectsFromHostProjects") && src.includes("iconWorkingDir");
    define(wrapSidebar ? function (g, r, i, a, m, e, d) {
      const result = factory(g, r, i, a, m, e, d);
      try {
        const target = e?.buildSidebarProjectsFromHostProjects;
        if (typeof target === "function" && !target.__devhubWorktreeWrap) {
          const wrap = function (input) {
            const out = target(input);
            try { worktreeGroups.rememberSidebarProjects(out); } catch { /* Name-based grouping still works. */ }
            return out;
          };
          wrap.__devhubWorktreeWrap = true;
          e.buildSidebarProjectsFromHostProjects = wrap;
        }
      } catch { /* The module shape changed; name-based grouping still works. */ }
      return result;
    } : factory, id, deps);
    if (metro.navId != null && metro.routeId != null) return;
    if (!src) return;
    if (metro.navId == null && src.includes("hydrateLastWorkspaceSelection") && src.includes("navigateToLastWorkspace") && src.includes("navigateToWorkspace")) metro.navId = id;
    if (metro.routeId == null && src.includes("parseWorkspaceOpenIntent") && src.includes("parseHostWorkspaceRouteFromPathname") && src.includes("buildHostWorkspaceRoute")) metro.routeId = id;
  };
  hookGlobal(window, "__d", hookDefine);
  hookGlobal(window, "__r", next => (metro.require = next));
  if (typeof globalThis !== "undefined" && globalThis !== window) {
    hookGlobal(globalThis, "__d", hookDefine);
    hookGlobal(globalThis, "__r", next => (metro.require = next));
  }
  const navigateInApp = target => {
    const require = metro.require || (typeof globalThis !== "undefined" && globalThis.__r) || window.__r;
    if (typeof require !== "function" || metro.navId == null || metro.routeId == null) return false;
    let nav, routes;
    try { nav = require(metro.navId); routes = require(metro.routeId); } catch { return false; }
    if (typeof nav?.navigateToWorkspace !== "function") return false;
    const parsed = routes.parseHostWorkspaceRouteFromPathname?.(target.pathname);
    if (!parsed) return false;
    const open = new URLSearchParams(target.search).get("open");
    const intent = open ? routes.parseWorkspaceOpenIntent?.(open) : null;
    nav.navigateToWorkspace(intent ? { ...parsed, target: intent, pin: intent.kind === "agent" } : parsed);
    return true;
  };
  try { worktreeGroups.installWorktreeSidebarGroups(document); } catch { /* Sidebar grouping is optional. */ }
  let desktopKeyboard = false;
  let keyboardInstalled = false;
  const timer = setTimeout(() => { clearInterval(retry); start(); }, 5000);
  // navigate: this frame can switch chats without a reload (see devhub:paseo:navigate).
  const request = () => window.parent.postMessage({ type: "devhub:paseo:ready", navigate: true }, "*");
  const retry = setInterval(request, 250);
  // The desktop webview answers window.confirm() with false and shows nothing, so
  // DevHub asks instead. Paseo awaits its confirm result, so a Promise is enough.
  const confirms = new Map();
  let confirmId = 0;
  const bridgeConfirm = parentOrigin => {
    window.confirm = message => new Promise(resolve => {
      const id = ++confirmId;
      confirms.set(id, resolve);
      window.parent.postMessage({ type: "devhub:paseo:confirm", id, message: String(message ?? "") }, parentOrigin);
    });
  };
  // The same webview blocks window.open() just as quietly, so a link in a chat never
  // opens. DevHub opens external links in the system browser instead.
  let linksBridged = false;
  const bridgeLinks = parentOrigin => {
    if (linksBridged) return;
    linksBridged = true;
    const external = raw => {
      try {
        const url = new URL(String(raw), window.location.href);
        if (url.protocol !== "http:" && url.protocol !== "https:") return null;
        if (url.origin !== window.location.origin) return url.href;
        if (/^\\/notes(?:\\/|$)/.test(url.pathname)) return new URL(url.pathname + url.search + url.hash, parentOrigin).href;
        return null;
      } catch { return null; }
    };
    let last = { href: "", at: 0 };
    const send = href => {
      // One tap can reach both the anchor and Paseo's own press handler.
      const now = Date.now();
      if (href === last.href && now - last.at < 500) return;
      last = { href, at: now };
      window.parent.postMessage({ type: "devhub:paseo:open-link", url: href }, parentOrigin);
    };
    document.addEventListener("click", event => {
      if (event.defaultPrevented || event.button !== 0) return;
      const anchor = event.target?.closest?.("a[href]");
      const href = anchor ? external(anchor.href) : null;
      if (!href) return;
      event.preventDefault();
      event.stopPropagation();
      send(href);
    }, true);
    const open = window.open?.bind(window);
    window.open = (url, target, features) => {
      const href = url ? external(url) : null;
      if (!href || target === "_self" || target === "_parent" || target === "_top") return open?.(url, target, features) ?? null;
      send(href);
      return null;
    };
  };
  let chromeBridged = false;
  const bridgeChrome = parentOrigin => {
    if (chromeBridged) return;
    chromeBridged = true;
    const reportLocation = () => window.parent.postMessage({ type: "devhub:paseo:location", url: window.location.href }, parentOrigin);
    for (const method of ["pushState", "replaceState"]) {
      if (!window.history?.[method]) continue;
      const original = window.history[method].bind(window.history);
      window.history[method] = (...args) => { const result = original(...args); reportLocation(); return result; };
    }
    window.addEventListener("popstate", reportLocation);
    window.addEventListener("hashchange", reportLocation);
    reportLocation();
    let pending = false, last = "";
    const appearance = () => {
      pending = false;
      if (!window.getComputedStyle) return;
      const composer = Array.from(document.querySelectorAll?.('[data-testid="message-input-root"]') || []).find(element => element.getClientRects().length > 0);
      // Retained chat tabs can keep their old theme while a plugin panel is visible.
      let element = composer || document.elementFromPoint?.(Math.floor(window.innerWidth * .75), Math.min(100, window.innerHeight - 1)) || document.querySelector?.("#root")?.firstElementChild || document.body;
      while (element) {
        const background = window.getComputedStyle(element).backgroundColor;
        if (background && background !== "transparent" && background !== "rgba(0, 0, 0, 0)") {
          if (last !== background) window.parent.postMessage({ type: "devhub:paseo:appearance", background }, parentOrigin);
          last = background;
          return;
        }
        element = element.parentElement;
      }
    };
    const scheduleAppearance = () => {
      if (pending) return;
      pending = true;
      (window.requestAnimationFrame || (callback => setTimeout(callback, 0)))(appearance);
    };
    if (typeof MutationObserver !== "undefined" && document.documentElement) new MutationObserver(scheduleAppearance).observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ["class", "style"] });
    scheduleAppearance();
  };
  window.addEventListener("message", event => {
    if (event.source !== window.parent) return;
    let sender;
    try { sender = new URL(event.origin); } catch { return; }
    if (sender.protocol !== "http:" || !["localhost", "127.0.0.1", "[::1]"].includes(sender.hostname)) return;
    const data = event.data;
    if (["devhub:paseo:keyboard", "devhub:paseo:skip", "devhub:paseo:credentials"].includes(data?.type)) desktopKeyboard = data.desktopKeyboard === true;
    if (desktopKeyboard && !keyboardInstalled) {
      keyboardInstalled = true;
      (${installComposerKeyboard.toString()})(document, () => desktopKeyboard);
    }
    if (data?.type === "devhub:paseo:confirm-result") {
      const resolve = confirms.get(data.id);
      confirms.delete(data.id);
      resolve?.(data.ok === true);
      return;
    }
    // Reloading the frame to switch chats re-parses Paseo's whole bundle, so move
    // its router instead. Expo Router reads window.location on popstate and keeps
    // an id on history.state; preserve that id. Before the app starts, the URL
    // it boots on is enough.
    if (data?.type === "devhub:paseo:navigate") {
      try {
        const target = new URL(String(data.url), window.location.href);
        if (target.origin !== window.location.origin) return;
        const route = target.pathname + target.search + target.hash;
        if (route === window.location.pathname + window.location.search + window.location.hash) return;
        if (!started) { window.history.replaceState(window.history.state, "", route); return; }
        // pushState + popstate keeps Expo Router on the same history index
        // (we reuse history.state), so it resetRoot()s the whole tree — a
        // visible redirect and a full remount. Open the tab through Paseo
        // instead; fall back to history only when that API is missing.
        if (navigateInApp(target)) return;
        window.history.pushState(window.history.state, "", route);
        window.dispatchEvent(new PopStateEvent("popstate"));
      } catch { /* Ignore malformed navigation requests. */ }
      return;
    }
    if (data?.type === "devhub:paseo:skip" || data?.type === "devhub:paseo:credentials") bridgeChrome(event.origin);
    if (data?.bridgeConfirm === true && (data.type === "devhub:paseo:skip" || data.type === "devhub:paseo:credentials")) {
      bridgeConfirm(event.origin);
      bridgeLinks(event.origin);
    }
    if (data?.type === "devhub:paseo:skip") { clearTimeout(timer); clearInterval(retry); start(); return; }
    if (data?.type !== "devhub:paseo:credentials" || typeof data.password !== "string" || !data.password ||
        typeof data.serverId !== "string" || !/^srv_[A-Za-z0-9_-]+$/.test(data.serverId)) return;
    try {
      const endpoint = (window.location.hostname === "127.0.0.1" ? "localhost" : window.location.hostname) + ":" + window.location.port;
      const now = new Date().toISOString();
      const key = "@paseo:daemon-registry";
      const stored = JSON.parse(localStorage.getItem(key) || "[]");
      if (!Array.isArray(stored)) throw new Error("Invalid Paseo host registry");
      const connection = { id: "direct:" + endpoint, type: "directTcp", endpoint, useTls: window.location.protocol === "https:", password: data.password };
      const index = stored.findIndex(host => host?.serverId === data.serverId || host?.connections?.some(item => item?.type === "directTcp" && item.endpoint === endpoint));
      const current = index >= 0 ? stored[index] : {};
      const connections = (current.connections || []).filter(item => item?.id !== connection.id && item?.endpoint !== endpoint);
      const host = { ...current, serverId: data.serverId, label: current.label || "Local Paseo", appearance: current.appearance || { color: "none", badgeDisplay: null }, lifecycle: current.lifecycle || {}, connections: [...connections, connection], preferredConnectionId: connection.id, createdAt: current.createdAt || now, updatedAt: now };
      if (index >= 0) stored.splice(index, 1, host); else stored.unshift(host);
      localStorage.setItem(key, JSON.stringify(stored));
    } catch (error) { console.warn("Could not save the DevHub Paseo connection", error); }
    clearTimeout(timer);
    clearInterval(retry);
    start();
  });
  request();
})();
</script>`;
  return html.replace(patched ? patched[0] : entry[0], () => script);
}

export function installDevHubBootstrap(root) {
  const file = path.join(root, "node_modules", "@getpaseo", "server", "dist", "server", "web-ui", "index.html");
  const current = fs.readFileSync(file, "utf8");
  const entry = current.match(/\/_expo\/static\/js\/web\/[^"\s?]+\.js/);
  let bundleVersion;
  if (entry) {
    const bundleFile = path.join(path.dirname(file), entry[0]);
    const bundle = fs.readFileSync(bundleFile, "utf8");
    const restored = restoreUpstreamPaste(bundleFile, bundle);
    const marked = markComposerSubmitControl(restored);
    const protectedBundle = protectImageEncoding(marked);
    if (protectedBundle === null) console.warn("Paseo image encoding changed; could not enable the image send safeguard.");
    const updated = protectedBundle ?? marked;
    if (updated !== bundle) {
      // Paseo serves the precompressed sibling before the plain JS file.
      for (const [extension, compress] of [[".gz", gzipSync], [".br", bytes => brotliCompressSync(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } })]]) {
        const compressed = bundleFile + extension;
        if (fs.existsSync(compressed)) {
          const temporary = compressed + ".devhub-tmp";
          fs.writeFileSync(temporary, compress(Buffer.from(updated)));
          fs.renameSync(temporary, compressed);
        }
      }
      const temporary = bundleFile + ".devhub-tmp";
      fs.writeFileSync(temporary, updated);
      fs.renameSync(temporary, bundleFile);
    }
    bundleVersion = "upstream-" + createHash("sha256").update(updated).digest("hex").slice(0, 12);
  }
  const updated = withDevHubBootstrap(current, bundleVersion);
  if (updated !== current) fs.writeFileSync(file, updated);
}

/** Re-apply the packaged bootstrap when the installed page is stale. Does not restart the daemon. */
export function ensureDevHubBootstrap(root) {
  const file = path.join(root, "node_modules", "@getpaseo", "server", "dist", "server", "web-ui", "index.html");
  let current;
  try { current = fs.readFileSync(file, "utf8"); }
  catch (error) {
    if (error?.code === "ENOENT") return false;
    throw error;
  }
  if (withDevHubBootstrap(current) === current) return false;
  installDevHubBootstrap(root);
  return true;
}

/** Migrate existing installs back to Paseo's own handler without touching other bundle changes. */
function restoreUpstreamPaste(bundleFile, bundle) {
  const start = "/* devhub-paste-v1:start */", end = "/* devhub-paste-v1:end */";
  if (!bundle.includes(start) && !bundle.includes(end)) return bundle;
  const original = fs.readFileSync(bundleFile + ".devhub-original", "utf8");
  const parts = bundle.split(start);
  const after = parts[1]?.split(end);
  const suffix = after?.[1]?.replace(/testID:(\w+)\?\?\(\w+\?undefined:"devhub-message-submit"\)/g, "testID:$1");
  if (parts.length !== 2 || after?.length !== 2 || original.includes(start) || original.includes(end) ||
      !original.startsWith(parts[0]) || !original.endsWith(suffix)) {
    throw new Error("Paseo's bundle changed after installation; reinstall the currently installed Paseo release to restore it.");
  }
  return original;
}
