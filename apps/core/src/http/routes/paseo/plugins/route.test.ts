import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ read: vi.fn(), write: vi.fn(), auth: vi.fn() }));
vi.mock("../../../../lib/paseo/plugins", () => ({ readPaseoPlugins: mocks.read, writePaseoPlugin: mocks.write }));
vi.mock("../../../../lib/api-utils", async importOriginal => ({
  ...await importOriginal<typeof import("../../../../lib/api-utils")>(), requireDashboardAuth: mocks.auth,
}));
vi.mock("../../../../local/terminal/bootstrap-auth", async importOriginal => ({
  ...await importOriginal<typeof import("../../../../local/terminal/bootstrap-auth")>(), desktopToken: () => null, isAuthenticatedDesktopRequest: () => false,
}));
import { GET, POST } from "./route";

beforeEach(() => { vi.resetAllMocks(); vi.stubEnv("DEVHUB_BIND_HOST", "127.0.0.1"); vi.stubEnv("DEVHUB_LAN_PROXY_HOST", ""); mocks.auth.mockReturnValue({ ok: true }); mocks.write.mockResolvedValue({ ok: true }); });
afterEach(() => vi.unstubAllEnvs());
const post = (body: unknown, host = "localhost:1567") => new Request(`http://${host}/api/paseo/plugins`, { method: "POST", headers: { Host: host, "Content-Type": "application/json", Origin: `http://${host}` }, body: JSON.stringify(body) });

it("requires dashboard authentication before invoking any plugin", async () => {
  mocks.auth.mockReturnValue({ ok: false, response: new Response("Forbidden", { status: 403 }) });
  expect((await GET(new Request("http://localhost/api/paseo/plugins"))).status).toBe(403);
  expect((await POST(post({ action: "enable", id: "ports" }))).status).toBe(403);
  expect(mocks.read).not.toHaveBeenCalled(); expect(mocks.write).not.toHaveBeenCalled();
});

it("refuses remote code management and arbitrary plugin or RPC requests", async () => {
  expect((await POST(post({ action: "install", id: "ports" }, "192.168.1.2:1567"))).status).toBe(403);
  expect((await POST(post({ action: "install", id: "unreviewed-plugin", source: "https://example.com/code.git" }))).status).toBe(400);
  expect((await POST(post({ action: "rpc", id: "ports", method: "ports.share-public" }))).status).toBe(400);
  expect((await GET(new Request("http://localhost/api/paseo/plugins?view=transcripts&query="))).status).toBe(400);
  expect(mocks.read).not.toHaveBeenCalled(); expect(mocks.write).not.toHaveBeenCalled();
});

it("requires a local-only listener or strong management credentials even with loopback headers", async () => {
  expect((await POST(post({ action: "enable", id: "ports" }))).status).toBe(200);
  expect(mocks.write).toHaveBeenCalledWith({ action: "enable", id: "ports" });
  mocks.write.mockClear();
  vi.stubEnv("DEVHUB_BIND_HOST", "0.0.0.0");
  expect((await POST(post({ action: "install", id: "ports" }))).status).toBe(403);
  vi.stubEnv("DEVHUB_BIND_HOST", "127.0.0.1"); vi.stubEnv("DEVHUB_LAN_PROXY_HOST", "0.0.0.0");
  expect((await POST(post({ action: "enable", id: "ports" }))).status).toBe(403);
  expect(mocks.write).not.toHaveBeenCalled();
});

it("allows authenticated answers and restores without allowing code installation there", async () => {
  const input = { action: "answer", workspaceId: "workspace", id: "decision", verb: "reply", note: "Proceed" };
  expect((await POST(post(input, "192.168.1.2:1567"))).status).toBe(200);
  expect(mocks.write).toHaveBeenCalledWith(input);
  mocks.write.mockClear();
  expect((await POST(post({ ...input, note: " " }))).status).toBe(400);
  expect(mocks.write).not.toHaveBeenCalled();
  const restore = { action: "restore", agentId: "11111111-1111-4111-8111-111111111111" };
  expect((await POST(post(restore, "192.168.1.2:1567"))).status).toBe(200);
  expect(mocks.write).toHaveBeenCalledWith(restore);
  mocks.write.mockClear();
  expect((await POST(post({ ...restore, agentId: "--all" }))).status).toBe(400);
  expect(mocks.write).not.toHaveBeenCalled();
});
