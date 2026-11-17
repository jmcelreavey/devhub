import { beforeEach, expect, it, vi } from "vitest";
import { withPaseo } from "./client";
import { readPaseoPlugins, writePaseoPlugin } from "./plugins";

vi.mock("./client", () => ({ withPaseo: vi.fn() }));
vi.mock("./managed", () => ({ readPaseoManaged: () => null }));
vi.mock("../content/dirs", () => ({ getResourceRoot: () => "/work/current" }));
vi.mock("../orchestration-batches/native-work", () => ({ readNativeBuildLease: () => null }));
const invokePluginRpc = vi.fn(), installPluginSource = vi.fn(), listPlugins = vi.fn();
const list = vi.fn();
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(withPaseo).mockImplementation(async work => work({ daemon: { invokePluginRpc, installPluginSource, listPlugins }, api: { workspaces: { list } } } as unknown as Parameters<typeof work>[0]));
});

it("uses the reviewed revision rather than accepting an arbitrary installation source", async () => {
  listPlugins.mockResolvedValue([]);
  installPluginSource.mockResolvedValue({ status: "running" });
  await writePaseoPlugin({ action: "install", id: "devices" });
  expect(installPluginSource).toHaveBeenCalledWith({ id: "devices", source: "https://github.com/ZedObaia/paseo-plugins.git:plugins/devices", ref: "bbb7ca1069e86ea83bb2a4b3148bc2710f79a37a" });
});

it("restores archived conversations through the search plugin before navigation", async () => {
  const agentId = "11111111-1111-4111-8111-111111111111";
  listPlugins.mockResolvedValue([{ id: "transcript-search", status: "running" }]);
  invokePluginRpc.mockResolvedValue({ agentId });
  await expect(writePaseoPlugin({ action: "restore", agentId })).resolves.toEqual({ agentId });
  expect(invokePluginRpc).toHaveBeenCalledWith("transcript-search", "agents-history.restore-agent", { agentId });
  invokePluginRpc.mockClear();
  listPlugins.mockResolvedValue([{ id: "transcript-search", status: "disabled" }]);
  await expect(writePaseoPlugin({ action: "restore", agentId })).rejects.toThrow("isn't running");
  expect(invokePluginRpc).not.toHaveBeenCalled();
});

it("does not forward port-sharing secrets and isolates an unavailable test plugin", async () => {
  listPlugins.mockResolvedValue(["ports", "devices", "playwright-pulse", "unit-test-pulse"].map(id => ({ id, status: "running" })));
  list.mockResolvedValue({ entries: [{ id: "workspace", name: "Current", workspaceDirectory: "/work/current" }], pageInfo: {} });
  invokePluginRpc.mockImplementation(async (_id, method) => {
    if (method === "ports.scan") return { workspaces: { workspace: [{ id: "port", port: 1567, name: "node", detail: "dev server", source: "process", protocol: "http", public: { password: "never-forward-this" } }] }, error: null, sharing: { token: "never-forward-that" } };
    if (method === "devices.list") return { devices: [], assignments: [], ios: { available: false, reason: "Not installed" }, android: { available: false, reason: "Not installed" } };
    if (method === "pulse.get") throw new Error("Reporter unavailable");
    return { runs: [], helper: null, notices: [] };
  });
  const result = await readPaseoPlugins({ view: "workspace" });
  expect(JSON.stringify(result)).not.toMatch(/never-forward/);
  expect(result).toMatchObject({ selectedId: "workspace", playwright: { error: "Reporter unavailable" }, unit: { data: { runs: [] } }, ports: { data: { workspaces: { workspace: [expect.objectContaining({ port: 1567 })] } } } });
});
