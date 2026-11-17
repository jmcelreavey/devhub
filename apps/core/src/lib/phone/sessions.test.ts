import { randomBytes } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { decideManagement } from "../plugins/management-auth";
import { assertPluginManagement, assertPluginRuntimeAccess } from "../plugins/http";
import { PhoneSessions, isPhoneRequest } from "./sessions";

const origin = "https://mac.example.ts.net:8443";
const key = randomBytes(32).toString("base64url");
const request = (pathname: string, init: RequestInit = {}) => new Request(origin + pathname, { ...init, headers: { host: new URL(origin).host, ...init.headers } });
const pairRequest = (token: string, source = origin) => request("/api/phone/pair", { method: "POST", headers: { origin: source, "content-type": "application/json" }, body: JSON.stringify({ token }) });
afterEach(() => vi.restoreAllMocks());

it("allows paired plugin runtime requests without granting installation management", async () => {
  const sessions = new PhoneSessions(key, origin);
  const path = "/api/plugins/runtime/example";
  expect(assertPluginRuntimeAccess(request(path, { headers: { origin, "x-devhub-phone": "true" } })).ok).toBe(false);
  for (const method of ["GET", "POST"]) {
    const paired = await sessions.gate(request(path, { method, headers: { origin, cookie: `__Host-devhub-phone=${key}` } }));
    expect(paired).toBeInstanceOf(Request);
    expect(assertPluginRuntimeAccess(paired as Request).ok).toBe(true);
    expect(assertPluginManagement(paired as Request).ok).toBe(false);
  }
  const crossOrigin = await sessions.gate(request(path, { method: "POST", headers: { origin: "https://other.test", cookie: `__Host-devhub-phone=${key}` } }));
  expect((crossOrigin as Response).status).toBe(403);
});

it("requires pairing for reads and assets, and strips local management credentials from a paired request", async () => {
  const sessions = new PhoneSessions(key, origin);
  for (const pathname of ["/api/status/exec", "/assets/app.js", "/api/plugins"]) {
    const denied = await sessions.gate(request(pathname, { headers: { "x-devhub-secret": "local-secret", "x-devhub-phone": "true" } }));
    expect(denied).toBeInstanceOf(Response); expect((denied as Response).status).toBe(401);
  }
  const paired = await sessions.gate(request("/api/plugins", { headers: { origin, cookie: `__Host-devhub-phone=${key}; devhub-desktop=local-secret`, "x-devhub-secret": "local-secret", "x-devhub-plugin-token": "plugin-secret" } }));
  expect(paired).toBeInstanceOf(Request);
  expect(isPhoneRequest(paired as Request)).toBe(true);
  for (const header of ["cookie", "x-devhub-secret", "x-devhub-plugin-token"]) expect((paired as Request).headers.has(header)).toBe(false);
  expect(decideManagement(paired as Request, { DEVHUB_API_SECRET: "local-secret", DEVHUB_BIND_HOST: "127.0.0.1" }).ok).toBe(false);
  const terminal = await sessions.gate(request("/api/terminal/bootstrap", { headers: { cookie: `__Host-devhub-phone=${key}` } }));
  expect((terminal as Response).status).toBe(403);
});

it("exchanges QR tokens once, enforces origin, and issues an HTTP-only secure session", async () => {
  const sessions = new PhoneSessions(key, origin);
  const pairing = sessions.createPairing();
  const token = new URL(pairing.url).hash.slice(1);
  expect((await sessions.gate(pairRequest(token, "https://other.test")) as Response).status).toBe(403);
  const paired = await sessions.gate(pairRequest(token)) as Response;
  expect(paired.status).toBe(200);
  expect(paired.headers.get("set-cookie")).toContain(`__Host-devhub-phone=${key}; Path=/; Secure; HttpOnly; SameSite=Strict`);
  expect((await sessions.gate(pairRequest(pairing.code)) as Response).status).toBe(401);
});

it("expires codes, limits attempts and invalidates sessions when pairing is revoked", async () => {
  const now = vi.spyOn(Date, "now").mockReturnValue(100_000);
  const sessions = new PhoneSessions(key, origin);
  const pairing = sessions.createPairing();
  now.mockReturnValue(pairing.expiresAt + 1);
  expect((await sessions.gate(pairRequest(pairing.code)) as Response).status).toBe(401);
  for (let attempt = 0; attempt < 9; attempt++) await sessions.gate(pairRequest("00000000"));
  expect((await sessions.gate(pairRequest("00000000")) as Response).status).toBe(429);
  now.mockReturnValue(pairing.expiresAt + 61_000);
  const fresh = sessions.createPairing();
  expect((await sessions.gate(pairRequest(fresh.code)) as Response).status).toBe(200);
  const revoked = new PhoneSessions(randomBytes(32).toString("base64url"), origin);
  expect(revoked.authenticated(request("/", { headers: { cookie: `__Host-devhub-phone=${key}` } }))).toBe(false);
});

it("makes only the install manifest and brand icons public", async () => {
  const sessions = new PhoneSessions(key, origin);
  for (const pathname of ["/manifest.webmanifest", "/icon-192.png"]) expect(await sessions.gate(request(pathname))).toBeInstanceOf(Request);
  const page = await sessions.gate(request("/", { headers: { accept: "text/html" } })) as Response;
  expect(page.status).toBe(401); expect(await page.text()).toContain("Pair this phone");
  expect((await sessions.gate(request("/api/phone/pair", { method: "POST", headers: { origin, "content-type": "application/json" }, body: "x".repeat(300) })) as Response).status).toBe(413);
});

it("issues an HTTP-only LAN session cookie without the host-prefix or Secure flag", async () => {
  const lan = "http://192.168.5.62:1344";
  const sessions = new PhoneSessions(key, lan);
  const requestAt = (pathname: string, init: RequestInit = {}) => new Request(lan + pathname, { ...init, headers: { host: "192.168.5.62:1344", ...init.headers } });
  const pairing = sessions.createPairing();
  const paired = await sessions.gate(requestAt("/api/phone/pair", { method: "POST", headers: { origin: lan, "content-type": "application/json" }, body: JSON.stringify({ token: pairing.code }) })) as Response;
  expect(paired.status).toBe(200);
  expect(paired.headers.get("set-cookie")).toBe(`devhub-phone=${key}; Path=/; HttpOnly; SameSite=Strict; Max-Age=7776000`);
  expect(sessions.authenticated(requestAt("/", { headers: { cookie: `devhub-phone=${key}` } }))).toBe(true);
  expect(sessions.authenticated(requestAt("/", { headers: { cookie: `__Host-devhub-phone=${key}` } }))).toBe(false);
});

it("lets home Wi-Fi clients in without a pairing cookie when pairing is not required, and still withholds management", async () => {
  const lan = "http://192.168.5.62:1344";
  const sessions = new PhoneSessions(key, lan, false);
  const requestAt = (pathname: string, init: RequestInit = {}) => new Request(lan + pathname, { ...init, headers: { host: "192.168.5.62:1344", ...init.headers } });
  const page = await sessions.gate(requestAt("/", { headers: { accept: "text/html" } }));
  expect(page).toBeInstanceOf(Request);
  const api = await sessions.gate(requestAt("/api/sync-health"));
  expect(api).toBeInstanceOf(Request);
  expect(isPhoneRequest(api as Request)).toBe(true);
  const plugin = await sessions.gate(requestAt("/api/plugins", { headers: { origin: lan, "x-devhub-secret": "local-secret" } }));
  expect(plugin).toBeInstanceOf(Request);
  expect((plugin as Request).headers.has("x-devhub-secret")).toBe(false);
  expect(decideManagement(plugin as Request, { DEVHUB_API_SECRET: "local-secret", DEVHUB_BIND_HOST: "127.0.0.1" }).ok).toBe(false);
  expect((await sessions.gate(requestAt("/api/terminal/bootstrap")) as Response).status).toBe(403);
  expect((await sessions.gate(requestAt("/api/status/exec", { method: "POST", headers: { origin: "https://other.test" } })) as Response).status).toBe(403);
  const denied = await new PhoneSessions(key, origin).gate(request("/", { headers: { accept: "text/html" } })) as Response;
  expect(denied.status).toBe(401);
  expect(await denied.text()).toContain("Pair this phone");
});
