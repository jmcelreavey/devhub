import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { readRuntimeAccessToken, runtimeAccessPath, RUNTIME_ACCESS_HEADER } from "../../../../../packages/shared/runtime-access";
import { publishRuntimeAccess } from "./runtime-access";
import { DashboardClient } from "../../../../../packages/mcp/src/dashboard-client";
import { assertPluginManagement, assertPluginRuntimeAccess } from "./http";

const homes: string[] = [];
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); for (const home of homes.splice(0)) fs.rmSync(home, { recursive: true, force: true }); });

it("lets a local MCP client use reviewed runtime features without granting plugin management", () => {
  vi.stubEnv("DEVHUB_BOOTSTRAP_TOKEN", "desktop-session-fixture");
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "runtime-access-")); homes.push(home);
  const origin = "http://127.0.0.1:1437";
  publishRuntimeAccess(origin, home);
  const token = readRuntimeAccessToken(origin, home);
  expect(token).toMatch(/^[a-f0-9]{64}$/);
  const req = new Request(`${origin}/api/plugins/runtime/sample`, { method: "POST", headers: {
    host: "127.0.0.1:1437", origin, "x-devhub-client": "mcp", [RUNTIME_ACCESS_HEADER]: token!,
  } });
  expect(assertPluginRuntimeAccess(req).ok).toBe(true);
  expect(assertPluginManagement(req).ok).toBe(false);
  const badHeaders: Record<string, string>[] = [{ host: "remote.invalid", [RUNTIME_ACCESS_HEADER]: token! }, { host: "127.0.0.1:1437", [RUNTIME_ACCESS_HEADER]: "a".repeat(64) }, { host: "127.0.0.1:1437" }];
  for (const headers of badHeaders) {
    expect(assertPluginRuntimeAccess(new Request(`${origin}/api/plugins/runtime/sample`, { headers })).ok).toBe(false);
  }
});

it("never sends runtime credentials to another origin, dead process or unsafe file", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "runtime-access-")); homes.push(home);
  const origin = "http://127.0.0.1:1437";
  publishRuntimeAccess(origin, home);
  for (const url of ["https://example.com:1437", "http://example.com:1437", "http://127.0.0.1:9999", "http://user:pass@127.0.0.1:1437"]) expect(readRuntimeAccessToken(url, home)).toBeNull();
  const file = runtimeAccessPath(origin, home)!;
  if (process.platform !== "win32") {
    fs.chmodSync(file, 0o644); expect(readRuntimeAccessToken(origin, home)).toBeNull(); fs.chmodSync(file, 0o600);
  }
  fs.writeFileSync(file, JSON.stringify({ baseUrl: origin, pid: 2147483647, token: "a".repeat(64) }));
  expect(readRuntimeAccessToken(origin, home)).toBeNull();
});


it("sends the credential through the MCP HTTP client without following redirects or cross-origin paths", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "runtime-access-")); homes.push(home);
  vi.spyOn(os, "homedir").mockReturnValue(home);
  const origin = "http://127.0.0.1:1437";
  publishRuntimeAccess(origin, home);
  const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, options) => {
    const headers = new Headers(options?.headers);
    const request = new Request(origin + "/api/plugins/runtime/sample", { headers: { ...Object.fromEntries(headers), host: "127.0.0.1:1437" } });
    expect(assertPluginRuntimeAccess(request).ok).toBe(true);
    expect(options?.redirect).toBe("error");
    return Response.json({ ok: true });
  });
  const client = new DashboardClient(origin);
  await expect(client.get("/api/bi")).resolves.toEqual({ ok: true });
  await expect(client.get("https://example.invalid/api/bi")).rejects.toThrow("configured origin");
  expect(fetch).toHaveBeenCalledTimes(1);
});
