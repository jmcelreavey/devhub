import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { withDevHubBootstrap, installDevHubBootstrap, ensureDevHubBootstrap } from "./paseo-web-bootstrap.mjs";
import { markComposerSubmitControl } from "./paseo-web-keyboard.mjs";
import { protectImageEncoding } from "./paseo-web-image-send.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { gzipSync, gunzipSync, brotliCompressSync, brotliDecompressSync } from "node:zlib";

for (const legacy of [false, true]) {
  test(legacy ? "restores legacy paste overrides, including precompressed assets" : "preserves upstream paste and protects image encoding", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-paste-bootstrap-"));
    try {
      const web = path.join(root, "node_modules/@getpaseo/server/dist/server/web-ui");
      const bundle = path.join(web, "_expo/static/js/web/index-test.js");
      fs.mkdirSync(path.dirname(bundle), { recursive: true });
      const encoder = fs.readFileSync(new URL("./fixtures/paseo-web-image-send-0.13.2.txt", import.meta.url), "utf8");
      const original = fs.readFileSync(new URL("./fixtures/paseo-web-paste-0.13.0.txt", import.meta.url), "utf8") + encoder;
      const installed = legacy ? fs.readFileSync(new URL("./fixtures/paseo-web-paste-legacy.txt", import.meta.url), "utf8") + encoder : original;
      fs.writeFileSync(bundle, installed);
      fs.writeFileSync(bundle + ".gz", gzipSync(installed));
      fs.writeFileSync(bundle + ".br", brotliCompressSync(installed));
      if (legacy) fs.writeFileSync(bundle + ".devhub-original", original);
      fs.writeFileSync(path.join(web, "index.html"), '<script src="/_expo/static/js/web/index-test.js" defer></script>');
      installDevHubBootstrap(root);
      const expected = protectImageEncoding(markComposerSubmitControl(original));
      assert.ok(expected);
      assert.notEqual(expected, original, "compact keyboard still identifies Send/Queue");
      assert.equal(fs.readFileSync(bundle, "utf8"), expected);
      assert.equal(gunzipSync(fs.readFileSync(bundle + ".gz")).toString(), expected);
      assert.equal(brotliDecompressSync(fs.readFileSync(bundle + ".br")).toString(), expected);
      assert.doesNotMatch(expected, /installPasteGuard|devhub-paste-v1/);
      const html = fs.readFileSync(path.join(web, "index.html"), "utf8");
      assert.match(html, /index-test\.js\?devhub=upstream-/);
      installDevHubBootstrap(root);
      assert.equal(fs.readFileSync(bundle, "utf8"), expected);
      assert.equal(fs.readFileSync(path.join(web, "index.html"), "utf8"), html);
      if (legacy) {
        fs.writeFileSync(bundle, installed + "\n// an unrelated change");
        assert.throws(() => installDevHubBootstrap(root), /changed after/);
        assert.equal(fs.readFileSync(bundle, "utf8"), installed + "\n// an unrelated change");
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
}

test("embedded Paseo saves DevHub's local connection before starting its app", () => {
  const html = withDevHubBootstrap('<script src="/_expo/static/js/web/index-test.js" defer></script>');
  assert.equal(withDevHubBootstrap(html), html);
  const bootstrap = html.match(/<script data-devhub-paseo-bootstrap>([\s\S]*?)<\/script>/)?.[1];
  assert.ok(bootstrap);
  const listeners = new Map();
  const storage = new Map();
  const loaded = [];
  const posted = [];
  const parent = { postMessage: (...args) => posted.push(args) };
  const window = {
    parent,
    location: { host: "localhost:6767", hostname: "localhost", port: "6767", protocol: "http:" },
    addEventListener: (type, callback) => listeners.set(type, callback),
  };
  const document = { createElement: () => ({}), body: { appendChild: script => loaded.push(script.src) } };
  vm.runInNewContext(bootstrap, {
    window, document, localStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) },
    URL, setTimeout: () => 1, clearTimeout: () => {}, setInterval: () => 2, clearInterval: () => {}, console,
  });
  assert.equal(posted[0][0].type, "devhub:paseo:ready");
  assert.equal(posted[0][0].navigate, true);
  listeners.get("message")({ source: parent, origin: "http://attacker.test", data: { type: "devhub:paseo:credentials", serverId: "srv_test", password: "test-secret" } });
  assert.equal(storage.size, 0);
  listeners.get("message")({ source: parent, origin: "http://localhost:1337", data: { type: "devhub:paseo:credentials", serverId: "srv_test", password: "test-secret" } });
  assert.deepEqual(loaded, ["/_expo/static/js/web/index-test.js"]);
  const host = JSON.parse(storage.get("@paseo:daemon-registry"))[0];
  assert.equal(host.serverId, "srv_test");
  assert.equal(host.connections[0].endpoint, "localhost:6767");
  assert.equal(host.connections[0].password, "test-secret");
});

test("the chrome follows the visible panel rather than a retained hidden composer", () => {
  const html = withDevHubBootstrap('<script src="/_expo/static/js/web/index-test.js" defer></script>');
  const bootstrap = html.match(/<script data-devhub-paseo-bootstrap>([\s\S]*?)<\/script>/)?.[1];
  const listeners = new Map(), posted = [];
  const parent = { postMessage: value => posted.push(value) };
  const visible = { background: "rgb(255, 255, 255)" };
  const document = { createElement: () => ({}), body: { appendChild: () => {} }, addEventListener: () => {},
    querySelectorAll: () => [{ background: "rgb(30, 30, 30)", getClientRects: () => [] }],
    elementFromPoint: () => visible };
  const window = { parent, innerWidth: 1200, innerHeight: 800,
    location: { host: "localhost:6767", hostname: "localhost", port: "6767", protocol: "http:", href: "http://localhost:6767/" },
    addEventListener: (type, callback) => listeners.set(type, callback),
    getComputedStyle: element => ({ backgroundColor: element.background }),
    requestAnimationFrame: callback => callback() };
  vm.runInNewContext(bootstrap, { window, document, URL, localStorage: { getItem: () => null, setItem: () => {} },
    setTimeout: () => 1, clearTimeout: () => {}, setInterval: () => 2, clearInterval: () => {}, console });
  listeners.get("message")({ source: parent, origin: "http://localhost:1337", data: { type: "devhub:paseo:skip", bridgeConfirm: false } });
  assert.equal(posted.find(value => value.type === "devhub:paseo:appearance").background, "rgb(255, 255, 255)");
});

test("re-patching an older bootstrap keeps Paseo's bundle and picks up the new script", () => {
  const html = withDevHubBootstrap('<script src="/_expo/static/js/web/index-test.js" defer></script>');
  const stale = html.replace(/<script data-devhub-paseo-bootstrap>[\s\S]*?<\/script>/, '<script data-devhub-paseo-bootstrap>\n(() => {\n  const bundle = "/_expo/static/js/web/index-test.js";\n})();\n</script>');
  assert.equal(withDevHubBootstrap(stale), html);
});

test("embedded Paseo routes confirm prompts to DevHub only when asked", async () => {
  const html = withDevHubBootstrap('<script src="/_expo/static/js/web/index-test.js" defer></script>');
  const bootstrap = html.match(/<script data-devhub-paseo-bootstrap>([\s\S]*?)<\/script>/)?.[1];
  const listeners = new Map();
  const posted = [];
  const parent = { postMessage: (...args) => posted.push(args) };
  const nativeConfirm = () => false;
  const window = {
    parent, confirm: nativeConfirm,
    location: { host: "localhost:6767", hostname: "localhost", port: "6767", protocol: "http:" },
    addEventListener: (type, callback) => listeners.set(type, callback),
  };
  const document = { createElement: () => ({}), body: { appendChild: () => {} }, addEventListener: () => {} };
  vm.runInNewContext(bootstrap, {
    window, document, localStorage: { getItem: () => null, setItem: () => {} },
    URL, setTimeout: () => 1, clearTimeout: () => {}, setInterval: () => 2, clearInterval: () => {}, console,
  });
  const message = listeners.get("message");
  message({ source: parent, origin: "http://localhost:1337", data: { type: "devhub:paseo:skip", bridgeConfirm: false } });
  assert.equal(window.confirm, nativeConfirm);
  message({ source: parent, origin: "http://localhost:1337", data: { type: "devhub:paseo:skip", bridgeConfirm: true } });
  const answer = window.confirm("Archive project?\n\nSure?");
  const [request, target] = posted.at(-1);
  assert.deepEqual({ ...request }, { type: "devhub:paseo:confirm", id: 1, message: "Archive project?\n\nSure?" });
  assert.equal(target, "http://localhost:1337");
  message({ source: {}, origin: "http://localhost:1337", data: { type: "devhub:paseo:confirm-result", id: 1, ok: false } });
  message({ source: parent, origin: "http://localhost:1337", data: { type: "devhub:paseo:confirm-result", id: 1, ok: true } });
  assert.equal(await answer, true);
});

test("embedded Paseo hands external links to DevHub only on desktop", () => {
  const html = withDevHubBootstrap('<script src="/_expo/static/js/web/index-test.js" defer></script>');
  const bootstrap = html.match(/<script data-devhub-paseo-bootstrap>([\s\S]*?)<\/script>/)?.[1];
  const listeners = new Map();
  const clicks = [];
  const posted = [];
  const opened = [];
  const parent = { postMessage: (...args) => posted.push(args) };
  const window = {
    parent, open: (...args) => { opened.push(args); return {}; },
    location: { host: "localhost:6767", hostname: "localhost", port: "6767", protocol: "http:", origin: "http://localhost:6767", href: "http://localhost:6767/" },
    addEventListener: (type, callback) => listeners.set(type, callback),
  };
  const document = { createElement: () => ({}), body: { appendChild: () => {} }, addEventListener: (type, callback) => clicks.push([type, callback]) };
  vm.runInNewContext(bootstrap, {
    window, document, localStorage: { getItem: () => null, setItem: () => {} },
    URL, setTimeout: () => 1, clearTimeout: () => {}, setInterval: () => 2, clearInterval: () => {}, console,
  });
  const message = listeners.get("message");
  const opens = () => posted.filter(([request]) => request.type === "devhub:paseo:open-link").map(([request, target]) => [request.url, target]);
  const nativeOpen = window.open;

  message({ source: parent, origin: "http://localhost:1337", data: { type: "devhub:paseo:skip", bridgeConfirm: false } });
  assert.equal(window.open, nativeOpen);
  assert.equal(clicks.length, 0);

  message({ source: parent, origin: "http://localhost:1337", data: { type: "devhub:paseo:skip", bridgeConfirm: true } });
  message({ source: parent, origin: "http://localhost:1337", data: { type: "devhub:paseo:skip", bridgeConfirm: true } });
  assert.equal(clicks.length, 1, "bridged once, however many times DevHub answers");

  assert.equal(window.open("https://example.com/pr/1", "_blank", "noopener,noreferrer"), null);
  assert.deepEqual(opens(), [["https://example.com/pr/1", "http://localhost:1337"]]);

  // Paseo's own pages, other schemes and same-window navigation are left alone.
  window.open("http://localhost:6767/h/srv/workspace/1", "_blank");
  window.open("mailto:a@example.com", "_blank");
  window.open("https://example.com/", "_self");
  assert.equal(opens().length, 1);
  assert.equal(opened.length, 3);

  // A tap reaches the anchor and Paseo's press handler; it must open once.
  const [, onClick] = clicks[0];
  let prevented = 0;
  const click = href => ({ button: 0, defaultPrevented: false, target: { closest: () => ({ href }) }, preventDefault: () => prevented++, stopPropagation: () => {} });
  onClick(click("https://example.com/docs"));
  window.open("https://example.com/docs", "_blank");
  assert.deepEqual(opens().map(([url]) => url), ["https://example.com/pr/1", "https://example.com/docs"]);
  assert.equal(prevented, 1);

  onClick(click("http://localhost:6767/settings"));
  onClick({ ...click("https://example.com/x"), button: 1 });
  onClick({ ...click("https://example.com/x"), defaultPrevented: true });
  assert.equal(prevented, 1);
  assert.equal(opens().length, 2);

  onClick(click("http://localhost:6767/notes/plans/example?view=full#next"));
  assert.equal(prevented, 2);
  assert.deepEqual(opens().at(-1), ["http://localhost:1337/notes/plans/example?view=full#next", "http://localhost:1337"]);
  window.open("/notes/daily/example", "_blank");
  assert.deepEqual(opens().at(-1), ["http://localhost:1337/notes/daily/example", "http://localhost:1337"]);
});

function bootNavigate() {
  const html = withDevHubBootstrap('<script src="/_expo/static/js/web/index-test.js" defer></script>');
  const bootstrap = html.match(/<script data-devhub-paseo-bootstrap>([\s\S]*?)<\/script>/)?.[1];
  const listeners = new Map();
  const posted = [];
  const historyCalls = [];
  const popstates = [];
  const location = { href: "http://localhost:6767/", origin: "http://localhost:6767", pathname: "/", search: "", hash: "", host: "localhost:6767", hostname: "localhost", port: "6767", protocol: "http:" };
  const apply = (url) => {
    const target = new URL(url, location.href);
    location.href = target.href;
    location.origin = target.origin;
    location.pathname = target.pathname;
    location.search = target.search;
    location.hash = target.hash;
  };
  const history = {
    state: { id: "existing" },
    replaceState(state, _title, url) { historyCalls.push(["replace", state, url]); history.state = state; apply(url); },
    pushState(state, _title, url) { historyCalls.push(["push", state, url]); history.state = state; apply(url); },
  };
  const parent = { postMessage: (...args) => posted.push(args) };
  const loaded = [];
  const window = {
    parent,
    location,
    history,
    addEventListener: (type, callback) => listeners.set(type, callback),
    dispatchEvent: (event) => { if (event.type === "popstate") popstates.push(event); listeners.get(event.type)?.(event); return true; },
  };
  const document = { createElement: () => ({}), body: { appendChild: script => loaded.push(script.src) } };
  vm.runInNewContext(bootstrap, {
    window, document, localStorage: { getItem: () => null, setItem: () => {} },
    URL, URLSearchParams, Object, Function,
    PopStateEvent: class PopStateEvent { constructor(type) { this.type = type; } },
    setTimeout: () => 1, clearTimeout: () => {}, setInterval: () => 2, clearInterval: () => {}, console,
  });
  const message = listeners.get("message");
  return { message, parent, historyCalls, popstates, location, loaded, history, window };
}

test("embedded Paseo switches chats in place and ignores other origins", () => {
  const session = bootNavigate();
  const to = (url) => session.message({ source: session.parent, origin: "http://localhost:1337", data: { type: "devhub:paseo:navigate", url } });

  to("https://evil.test/h/srv/workspace/1");
  to("http://localhost:6767/h/srv_test/workspace/ws1?open=agent%3Arun-1");
  assert.deepEqual(session.historyCalls, [["replace", { id: "existing" }, "/h/srv_test/workspace/ws1?open=agent%3Arun-1"]]);
  assert.equal(session.popstates.length, 0);
  assert.equal(session.location.href, "http://localhost:6767/h/srv_test/workspace/ws1?open=agent%3Arun-1");

  // Same route is a no-op, including after the app has started.
  session.message({ source: session.parent, origin: "http://localhost:1337", data: { type: "devhub:paseo:skip", bridgeConfirm: false } });
  assert.deepEqual(session.loaded, ["/_expo/static/js/web/index-test.js"]);
  to("http://localhost:6767/h/srv_test/workspace/ws1?open=agent%3Arun-1");
  assert.equal(session.historyCalls.length, 1);

  to("http://localhost:6767/h/srv_test/workspace/ws2?open=agent%3Arun-2");
  assert.deepEqual(session.historyCalls[1], ["push", { id: "existing" }, "/h/srv_test/workspace/ws2?open=agent%3Arun-2"]);
  assert.equal(session.popstates.length, 1);
  assert.equal(session.location.pathname, "/h/srv_test/workspace/ws2");

  session.message({ source: session.parent, origin: "http://localhost:1337", data: { type: "devhub:paseo:navigate", url: "http://[" } });
  assert.equal(session.historyCalls.length, 2);
});


test("embedded Paseo opens a chat through its workspace API once the app has started", () => {
  const session = bootNavigate();
  const opened = [];
  const navFactory = function navFactory() { return "hydrateLastWorkspaceSelection navigateToLastWorkspace navigateToWorkspace"; };
  const routeFactory = function routeFactory() { return "parseWorkspaceOpenIntent parseHostWorkspaceRouteFromPathname buildHostWorkspaceRoute"; };
  session.window.__d = () => {};
  session.window.__d(navFactory, 11, []);
  session.window.__d(routeFactory, 22, []);
  session.window.__r = (id) => {
    if (id === 11) return { navigateToWorkspace: (selection) => opened.push(selection) };
    if (id === 22) return {
      parseHostWorkspaceRouteFromPathname: (pathname) => pathname.includes("/workspace/ws2") ? { serverId: "srv_test", workspaceId: "ws2" } : null,
      parseWorkspaceOpenIntent: (open) => open === "agent:run-2" ? { kind: "agent", agentId: "run-2" } : null,
    };
    throw new Error("unexpected module " + id);
  };

  const to = (url) => session.message({ source: session.parent, origin: "http://localhost:1337", data: { type: "devhub:paseo:navigate", url } });
  // The app has not started yet: the boot URL is still a replaceState.
  to("http://localhost:6767/h/srv_test/workspace/ws1?open=agent%3Arun-1");
  assert.deepEqual(opened, []);
  assert.deepEqual(session.historyCalls, [["replace", { id: "existing" }, "/h/srv_test/workspace/ws1?open=agent%3Arun-1"]]);

  session.message({ source: session.parent, origin: "http://localhost:1337", data: { type: "devhub:paseo:skip", bridgeConfirm: false } });
  to("http://localhost:6767/h/srv_test/workspace/ws2?open=agent%3Arun-2");
  assert.equal(JSON.stringify(opened), JSON.stringify([{ serverId: "srv_test", workspaceId: "ws2", target: { kind: "agent", agentId: "run-2" }, pin: true }]));
  assert.equal(session.historyCalls.length, 1);
  assert.equal(session.popstates.length, 0);
});

test("embedded Paseo still uses history when Paseo's workspace API is unavailable", () => {
  const session = bootNavigate();
  session.message({ source: session.parent, origin: "http://localhost:1337", data: { type: "devhub:paseo:skip", bridgeConfirm: false } });
  session.message({ source: session.parent, origin: "http://localhost:1337", data: { type: "devhub:paseo:navigate", url: "http://localhost:6767/h/srv_test/workspace/ws2?open=agent%3Arun-2" } });
  assert.deepEqual(session.historyCalls, [["push", { id: "existing" }, "/h/srv_test/workspace/ws2?open=agent%3Arun-2"]]);
  assert.equal(session.popstates.length, 1);
});

test("ensureDevHubBootstrap rewrites a stale page and leaves a current one alone", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-ensure-bootstrap-"));
  try {
    const web = path.join(root, "node_modules/@getpaseo/server/dist/server/web-ui");
    const bundle = path.join(web, "_expo/static/js/web/index-test.js");
    fs.mkdirSync(path.dirname(bundle), { recursive: true });
    fs.writeFileSync(bundle, "/* bundle */");
    const stale = withDevHubBootstrap('<script src="/_expo/static/js/web/index-test.js" defer></script>')
      .replace(/<script data-devhub-paseo-bootstrap>[\s\S]*?<\/script>/, '<script data-devhub-paseo-bootstrap>\n(() => {\n  const bundle = "/_expo/static/js/web/index-test.js";\n})();\n</script>');
    fs.writeFileSync(path.join(web, "index.html"), stale);
    assert.equal(ensureDevHubBootstrap(root), true);
    const html = fs.readFileSync(path.join(web, "index.html"), "utf8");
    assert.match(html, /navigateInApp/);
    assert.equal(ensureDevHubBootstrap(root), false);
    assert.equal(fs.readFileSync(path.join(web, "index.html"), "utf8"), html);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("ensureDevHubBootstrap is a no-op when Paseo is not installed", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-ensure-bootstrap-missing-"));
  try {
    assert.equal(ensureDevHubBootstrap(root), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("embedded Paseo bootstrap includes worktree sidebar grouping", () => {
  const html = withDevHubBootstrap('<script src="/_expo/static/js/web/index-test.js" defer></script>');
  assert.match(html, /installWorktreeSidebarGroups/);
  assert.match(html, /rememberSidebarProjects/);
  assert.match(html, /Worktrees/);
  const bootstrap = html.match(/<script data-devhub-paseo-bootstrap>([\s\S]*?)<\/script>/)?.[1];
  assert.ok(bootstrap);
  const window = { parent: null, location: { host: "localhost:6767", hostname: "localhost", port: "6767", protocol: "http:" }, addEventListener() {}, history: {} };
  window.parent = window;
  const document = { documentElement: null, querySelector: () => null, addEventListener() {}, createElement: () => ({}), body: { appendChild() {} } };
  vm.runInNewContext(bootstrap, { window, document, localStorage: { getItem() { return null; }, setItem() {} }, URL, setTimeout: () => 1, clearTimeout() {}, setInterval: () => 2, clearInterval() {}, console, Function, MutationObserver: class { observe() {} disconnect() {} } });
});

test("ensureDevHubBootstrap still writes the base bootstrap when the worktree helper is missing", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-ensure-bootstrap-no-groups-"));
  try {
    const scripts = path.join(root, "scripts");
    fs.mkdirSync(scripts);
    for (const name of ["paseo-web-bootstrap.mjs", "paseo-web-keyboard.mjs", "paseo-web-image-send.mjs"]) {
      fs.copyFileSync(new URL(`./${name}`, import.meta.url), path.join(scripts, name));
    }
    const isolated = await import(pathToFileURL(path.join(scripts, "paseo-web-bootstrap.mjs")).href + `?missing=${Date.now()}`);
    const managed = path.join(root, "paseo");
    const web = path.join(managed, "node_modules/@getpaseo/server/dist/server/web-ui");
    const bundle = path.join(web, "_expo/static/js/web/index-test.js");
    fs.mkdirSync(path.dirname(bundle), { recursive: true });
    fs.writeFileSync(bundle, "/* bundle */");
    fs.writeFileSync(path.join(web, "index.html"), '<script src="/_expo/static/js/web/index-test.js" defer></script>');
    assert.equal(isolated.ensureDevHubBootstrap(managed), true);
    const html = fs.readFileSync(path.join(web, "index.html"), "utf8");
    assert.match(html, /navigateInApp/);
    assert.match(html, /data-devhub-paseo-bootstrap/);
    assert.doesNotMatch(html, /Worktrees/);
    assert.equal(isolated.ensureDevHubBootstrap(managed), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
