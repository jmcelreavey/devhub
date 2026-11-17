import { beforeEach, expect, it, vi } from "vitest";
import { withPaseo } from "./client";
import { execExternal } from "../exec-external";
import { releasePaseoNativeDevice, reservePaseoNativeDevice } from "./device-lease";

vi.mock("./client", () => ({ withPaseo: vi.fn() }));
vi.mock("./managed", () => ({ readPaseoManaged: () => ({}) }));
vi.mock("../exec-external", () => ({ execExternal: vi.fn() }));
const invokePluginRpc = vi.fn(), listPlugins = vi.fn();
const owner = { id: "lease-1", taskId: "task-1", cwd: "/work/task-1", device: { kind: "ios-simulator" as const, id: "sim-1" } };
beforeEach(() => {
  vi.resetAllMocks();
  listPlugins.mockResolvedValue([{ id: "devices", status: "running" }]);
  invokePluginRpc.mockResolvedValue({ devices: [{ id: "ios:sim-1", state: "booted" }], assignments: [] });
  vi.mocked(withPaseo).mockImplementation(async work => work({ daemon: { listPlugins, invokePluginRpc } } as unknown as Parameters<typeof work>[0]));
});

it("reserves the exact device without takeover, power or permission changes", async () => {
  await reservePaseoNativeDevice(owner);
  expect(invokePluginRpc.mock.calls.map(call => call[1])).toEqual(["devices.list", "devices.assign"]);
  expect(invokePluginRpc).toHaveBeenLastCalledWith("devices", "devices.assign", { workspaceId: "devhub-native-lease-1", workspaceName: "DevHub native check · task-1", directory: owner.cwd, deviceId: "ios:sim-1", takeOver: false });
  invokePluginRpc.mockResolvedValueOnce({ devices: [{ id: "ios:sim-1", state: "booted" }], assignments: [] }).mockRejectedValueOnce(new Error("held by another workspace"));
  await expect(reservePaseoNativeDevice(owner)).rejects.toThrow("held by another workspace");
});

it("only releases the reservation belonging to this lease, including after a takeover", async () => {
  invokePluginRpc.mockResolvedValue({ assignments: [{ workspaceId: "someone-else", deviceId: "ios:sim-1" }] });
  await releasePaseoNativeDevice(owner);
  expect(invokePluginRpc).toHaveBeenCalledTimes(1);
  invokePluginRpc.mockResolvedValueOnce({ assignments: [{ workspaceId: "devhub-native-lease-1", deviceId: "ios:sim-1" }] });
  await releasePaseoNativeDevice(owner);
  expect(invokePluginRpc).toHaveBeenLastCalledWith("devices", "devices.assign", expect.objectContaining({ workspaceId: "devhub-native-lease-1", deviceId: "ios:sim-1", release: true }));
});

it("uses the canonical AVD identity for an exact Android serial and keeps it for offline cleanup", async () => {
  const android = { ...owner, device: { kind: "android-emulator" as const, id: "emulator-5554" } };
  invokePluginRpc.mockResolvedValue({ devices: [{ id: "avd:Pixel_8", state: "booted" }], assignments: [] });
  vi.mocked(execExternal).mockResolvedValue({ stdout: "Pixel_8\nOK\n", stderr: "" });
  await reservePaseoNativeDevice(android);
  expect(execExternal).toHaveBeenCalledWith("adb", ["-s", "emulator-5554", "emu", "avd", "name"], expect.any(Object));
  expect(invokePluginRpc).toHaveBeenLastCalledWith("devices", "devices.assign", expect.objectContaining({ deviceId: "avd:Pixel_8", takeOver: false }));
  vi.mocked(execExternal).mockClear();
  invokePluginRpc.mockResolvedValue({ assignments: [{ workspaceId: "devhub-native-lease-1", deviceId: "avd:Pixel_8" }] });
  await releasePaseoNativeDevice(android);
  expect(invokePluginRpc).toHaveBeenLastCalledWith("devices", "devices.assign", expect.objectContaining({ deviceId: "avd:Pixel_8", release: true }));
  expect(execExternal).not.toHaveBeenCalled();
});

it("keeps a copied emulator's serial identity instead of reserving its original AVD", async () => {
  const android = { ...owner, device: { kind: "android-emulator" as const, id: "emulator-5556" } };
  invokePluginRpc.mockResolvedValue({ devices: [{ id: "avd:Pixel_8", state: "booted" }, { id: "android:emulator-5556", state: "booted" }], assignments: [] });
  await reservePaseoNativeDevice(android);
  expect(invokePluginRpc).toHaveBeenLastCalledWith("devices", "devices.assign", expect.objectContaining({ deviceId: "android:emulator-5556", takeOver: false }));
  expect(execExternal).not.toHaveBeenCalled();
});

it("confirms a racing takeover instead of masking the native result, and propagates other cleanup failures", async () => {
  const held = { assignments: [{ workspaceId: "devhub-native-lease-1", deviceId: "ios:sim-1" }] };
  invokePluginRpc.mockResolvedValueOnce(held).mockRejectedValueOnce(new Error("Taken over")).mockResolvedValueOnce({ assignments: [{ workspaceId: "new-owner", deviceId: "ios:sim-1" }] });
  await expect(releasePaseoNativeDevice(owner)).resolves.toBeUndefined();
  invokePluginRpc.mockResolvedValueOnce(held).mockRejectedValueOnce(new Error("Could not release")).mockResolvedValueOnce(held);
  await expect(releasePaseoNativeDevice(owner)).rejects.toThrow("Could not release");
});

it("does not require an absent or disabled plugin and fails closed when an installed plugin fails", async () => {
  listPlugins.mockResolvedValueOnce([]).mockResolvedValueOnce([{ id: "devices", status: "disabled" }]).mockResolvedValueOnce([{ id: "devices", status: "failed" }]);
  await reservePaseoNativeDevice(owner);
  await releasePaseoNativeDevice(owner);
  expect(invokePluginRpc).not.toHaveBeenCalled();
  await expect(reservePaseoNativeDevice(owner)).rejects.toThrow("cannot coordinate");
});
