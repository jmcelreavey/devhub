import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createServer, type Server } from "node:http";
import { once } from "node:events";
import WebSocket, { WebSocketServer } from "ws";
import { afterEach, expect, it, vi } from "vitest";
import { createCoreServer } from "../../http/server";
import { PhoneSessions } from "./sessions";
import { createPhonePaseoProxy } from "./paseo-proxy";

const servers: Server[] = [], directories: string[] = [], clients: WebSocket[] = [];
const origin = "https://mac.example.ts.net:8443", key = "p".repeat(43);
async function listen(server: Server) {
  servers.push(server); server.listen(0, "127.0.0.1"); await once(server, "listening");
  return `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}
afterEach(async () => {
  for (const client of clients.splice(0)) client.terminate();
  for (const server of servers.splice(0).reverse()) await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
  for (const directory of directories.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

it("keeps the paired origin and cookie working after the underlying listener port changes", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-phone-gateway-")); directories.push(root);
  fs.writeFileSync(path.join(root, "index.html"), "Installed DevHub");
  fs.mkdirSync(path.join(root, "assets"));
  fs.writeFileSync(path.join(root, "assets/private-12345678.js"), "private workspace code");
  fs.writeFileSync(path.join(root, "manifest.webmanifest"), JSON.stringify({ id: "/", display: "standalone" }));
  const sessions = new PhoneSessions(key, origin);
  const first = await listen(createCoreServer({ uiDist: root, publicOrigin: origin, requestGate: sessions.gate }));
  const token = sessions.createPairing().code;
  expect((await fetch(first + "/assets/private-12345678.js")).status).toBe(401);
  expect((await fetch(first + "/manifest.webmanifest")).headers.get("content-type")).toBe("application/manifest+json");
  const paired = await fetch(first + "/api/phone/pair", { method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify({ token }) });
  expect(paired.status).toBe(200);
  const cookie = paired.headers.get("set-cookie")!.split(";")[0];
  expect(await (await fetch(first + "/assets/private-12345678.js", { headers: { Cookie: cookie } })).text()).toBe("private workspace code");
  const bootstrap = await fetch(first + "/api/desktop/first-run", { headers: { Cookie: cookie } });
  expect(bootstrap.status).toBe(200);
  const setup = await bootstrap.json();
  expect(setup).toMatchObject({ desktop: false, completed: true });
  expect(Object.keys(setup).sort()).toEqual(["completed", "desktop", "jiraDomain"]);
  expect((await fetch(first + "/api/desktop/first-run", { method: "POST", headers: { Cookie: cookie, Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify({ completed: true }) })).status).toBe(403);
  expect((await fetch(first + "/api/desktop/status", { headers: { Cookie: cookie } })).status).toBe(403);
  const next = await listen(createCoreServer({ uiDist: root, publicOrigin: origin, requestGate: new PhoneSessions(key, origin).gate }));
  expect(next).not.toBe(first);
  expect(await (await fetch(next + "/assets/private-12345678.js", { headers: { Cookie: cookie } })).text()).toBe("private workspace code");
  expect((await fetch(next + "/api/status/exec", { method: "POST", headers: { Cookie: cookie, Origin: "https://other.test" } })).status).toBe(403);
});

it("authenticates and closes phone WebSockets around a Paseo conversation", async () => {
  const upstream = createServer((_request, response) => response.end("Paseo UI"));
  const echo = new WebSocketServer({ server: upstream, path: "/ws" });
  let upstreamClient: WebSocket | undefined;
  echo.on("connection", client => { upstreamClient = client; clients.push(client); client.on("message", (data, binary) => client.send(data, { binary })); });
  const local = await listen(upstream);
  vi.stubEnv("DEVHUB_PASEO_URL", local.replace("http:", "ws:") + "/ws");
  const sessions = new PhoneSessions(key, origin);
  const publicPaseo = "https://mac.example.ts.net:9443";
  const gateway = createPhonePaseoProxy(publicPaseo, sessions.gate);
  const proxy = await listen(gateway);
  expect((await fetch(proxy)).status).toBe(401);
  const rejected = new WebSocket(proxy.replace("http:", "ws:") + "/ws", { headers: { Origin: publicPaseo } }); clients.push(rejected);
  const [error] = await once(rejected, "error"); expect(String(error)).toContain("401");
  const client = new WebSocket(proxy.replace("http:", "ws:") + "/ws", { headers: { Origin: publicPaseo, Cookie: `__Host-devhub-phone=${key}` } }); clients.push(client);
  await once(client, "open");
  const reply = once(client, "message"); client.send("reconnected conversation");
  expect(String((await reply)[0])).toBe("reconnected conversation");
  const closed = once(client, "close");
  upstreamClient!.terminate();
  expect((await closed)[0]).toBe(1011);
  const reconnected = new WebSocket(proxy.replace("http:", "ws:") + "/ws", { headers: { Origin: publicPaseo, Cookie: `__Host-devhub-phone=${key}` } }); clients.push(reconnected);
  await once(reconnected, "open");
  await new Promise<void>((resolve, reject) => {
    const deadline = setTimeout(() => reject(new Error("Phone access stayed open with an authenticated WebSocket.")), 1_000);
    gateway.close(() => { clearTimeout(deadline); resolve(); });
    gateway.closeAllConnections();
  });
});
