import { z } from "zod";
import { withPaseo } from "./client";
import { readPaseoManaged } from "./managed";
import { execExternal } from "../exec-external";

interface NativeDeviceOwner {
  id: string;
  taskId: string;
  cwd: string;
  device: { kind: "ios-simulator" | "android-emulator"; id: string };
}

const assignmentsSchema = z.object({ assignments: z.array(z.object({ workspaceId: z.string(), deviceId: z.string() })) });
function reservation(owner: NativeDeviceOwner) {
  return {
    workspaceId: `devhub-native-${owner.id}`,
    workspaceName: `DevHub native check · ${owner.taskId}`,
    directory: owner.cwd,
  };
}

async function withDevices(work: Parameters<typeof withPaseo<void>>[0]) {
  if (!readPaseoManaged() && !process.env.DEVHUB_PASEO_URL) return;
  return withPaseo(async session => {
    const plugin = (await session.daemon.listPlugins()).find(plugin => plugin.id === "devices");
    if (!plugin || plugin.status === "disabled") return;
    if (plugin.status !== "running") throw new Error("Devices cannot coordinate native verification while the plugin has failed. Check Agents → Tools → Plugins.");
    await work(session);
  });
}

/** Reserve without booting, taking over, or granting agent tools on a device. */
export async function reservePaseoNativeDevice(owner: NativeDeviceOwner): Promise<void> {
  await withDevices(async ({ daemon }) => {
    const { devices } = z.object({ devices: z.array(z.object({ id: z.string(), state: z.string() })) }).parse(await daemon.invokePluginRpc("devices", "devices.list", {}));
    let deviceId = `${owner.device.kind === "ios-simulator" ? "ios" : "android"}:${owner.device.id}`;
    // Ordinary AVDs keep their name identity while plugin-created copies use their serial.
    if (owner.device.kind === "android-emulator" && !devices.some(device => device.id === deviceId)) {
      const { stdout } = await execExternal("adb", ["-s", owner.device.id, "emu", "avd", "name"], { timeoutMs: 10_000, label: "native:avd" });
      const avd = /^([A-Za-z0-9][A-Za-z0-9_.:-]{0,127})(?:\r?\nOK)?$/.exec(stdout.trim())?.[1];
      if (!avd) throw new Error("The selected emulator did not report a valid AVD name.");
      deviceId = `avd:${avd}`;
      if (!devices.some(device => device.id === deviceId && device.state === "booted")) throw new Error("The selected emulator has no matching running device in Paseo. Refresh Devices and retry.");
    }
    await daemon.invokePluginRpc("devices", "devices.assign", { ...reservation(owner), deviceId, takeOver: false });
  });
}

/** A manual takeover must never cause cleanup to release the new owner's device. */
export async function releasePaseoNativeDevice(owner: NativeDeviceOwner): Promise<void> {
  await withDevices(async ({ daemon }) => {
    const target = reservation(owner);
    const { assignments } = assignmentsSchema.parse(await daemon.invokePluginRpc("devices", "devices.list", {}));
    const assignment = assignments.find(assignment => assignment.workspaceId === target.workspaceId);
    if (!assignment) return;
    try { await daemon.invokePluginRpc("devices", "devices.assign", { ...target, deviceId: assignment.deviceId, release: true }); }
    catch (error) {
      const latest = assignmentsSchema.parse(await daemon.invokePluginRpc("devices", "devices.list", {}));
      if (latest.assignments.some(current => current.workspaceId === target.workspaceId && current.deviceId === assignment.deviceId)) throw error;
    }
  });
}
