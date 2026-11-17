import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { nativePolicySchema, type NativePolicy } from "../../../../../packages/shared/actions/orchestration-batches";
export { nativePolicySchema };
import { execExternal, type ExecExternalOptions } from "../exec-external";
import { writeAtomicNow } from "../atomic-write";
import { withPluginMutationLock } from "../plugins/lock";
import { getNotesDir } from "../notes/dir";
import { readOrchestration } from "../storyboard/orchestration-store";
import type { VerificationScript } from "./runtime";

export const NATIVE_POLICY_FILE = ".devhub/native-checks.json";
import type { CommandProcessIdentity } from "../../../../../packages/shared/ui-lib/workflows/types";
import { commandProcessSchema, commandProcessIdentity, processAlive, recoverCommandProcess } from "./command-process";
import { reservePaseoNativeDevice, releasePaseoNativeDevice } from "../paseo/device-lease";
export interface NativeBuildLease {
  id: string; batchId: string; taskId: string; generation: string; ownerPid: number;
  cwd: string; command: string; startedAt: string; output: string; device: NativePolicy["device"];
  state: "reserved" | "running" | "finished" | "interrupted";
  pid?: number; process?: CommandProcessIdentity; finishedAt?: string; cleanup?: string;
}
const directory = () => path.join(getNotesDir(), ".config", "native-builds");
const leaseFile = () => path.join(directory(), "lease.json");
const controllers = new Map<string, AbortController>();
const leaseSchema = z.object({ id: z.string().uuid(), batchId: z.string().uuid(), taskId: z.string().regex(/^[\w-]+$/), generation: z.string().min(1), ownerPid: z.number().int().positive(), cwd: z.string().min(1), command: z.string().min(1), startedAt: z.string().datetime(), output: z.string().min(1), device: nativePolicySchema.shape.device, state: z.enum(["reserved", "running", "finished", "interrupted"]), pid: z.number().int().positive().optional(), process: commandProcessSchema.optional(), finishedAt: z.string().datetime().optional(), cleanup: z.string().optional() });
export function readNativeBuildLease(): NativeBuildLease | null {
  try { const lease = leaseSchema.parse(JSON.parse(fs.readFileSync(leaseFile(), "utf8"))); if (lease.output !== path.join(directory(), "outputs", lease.id) || !path.isAbsolute(lease.cwd)) throw new Error("Native lease paths cannot prove owned output/cwd. Inspect the lease before continuing."); return lease; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
}
function save(lease: NativeBuildLease) { writeAtomicNow(path.join(directory(), "receipts", lease.id + ".json"), JSON.stringify(lease)); writeAtomicNow(leaseFile(), JSON.stringify(lease)); }
export function nativeBuildOwnedBy(batchId: string, taskId: string): boolean {
  const lease = readNativeBuildLease();
  return !!lease && lease.batchId === batchId && lease.taskId === taskId && ["reserved", "running"].includes(lease.state);
}
export function nativeVerificationRequired(graph: VerificationScript[]): boolean {
  return graph.some(({ command }) => /\b(?:xcodebuild|gradlew?|adb)\b|\b(?:expo\s+run:|xcrun\s+simctl)/.test(command));
}
export function validateNativeVerification(graph: VerificationScript[], policy?: NativePolicy): boolean {
  if (!nativeVerificationRequired(graph)) return false;
  // Absent policy means the agent self-tests; it is not a host gap or Needs-you reason.
  if (!policy) return false;
  for (const { name, command } of graph) {
    if (!nativeVerificationRequired([{ name, command, packageId: "." }])) continue;
    for (const invocation of command.split(/[;&|\n]+/).filter((part) => nativeVerificationRequired([{ name, command: part, packageId: "." }]))) validateNativeInvocation(name, invocation.trim());
    if (policy.device.kind === "ios-simulator" && /\badb\b|\bexpo\s+run:android/.test(command) || policy.device.kind === "android-emulator" && /\bxcodebuild\b|\bxcrun\s+simctl|\bexpo\s+run:ios/.test(command)) throw new Error(`Native script ${name} does not match the prepared device platform.`);
  }
  return true;
}
function validateNativeInvocation(name: string, command: string) {
  if (/'[^']*\$\{?DEVHUB_NATIVE_(?:DEVICE_ID|OUTPUT_DIR)/.test(command)) throw new Error(`Native script ${name} has a quoted literal instead of a leased device/output variable.`);
  const tokens = (command.match(/"[^"\n]*"|'[^'\n]*'|[^\s]+/g) ?? []).map((token) => token.replace(/^["']|["']$/g, ""));
  const device = (value?: string) => !!value && /^\$(?:DEVHUB_NATIVE_DEVICE_ID|\{DEVHUB_NATIVE_DEVICE_ID\})$/.test(value);
  const output = (value?: string) => !!value && /^\$(?:DEVHUB_NATIVE_OUTPUT_DIR|\{DEVHUB_NATIVE_OUTPUT_DIR\})(?:\/[\w./-]+)?$/.test(value) && !value.split("/").slice(1).some((segment) => segment === "." || segment === "..");
  const refuse = () => { throw new Error(`Native script ${name} has an unresolved device/output invocation. Use an explicit supported target and owned output argument; strings elsewhere in the script do not grant ownership.`); };
  if (/[`()<>]|\$\(/.test(command) || tokens.some((token) => ["--all", "erase", "delete", "kill-server"].includes(token))) refuse();
  const tool = path.basename(tokens[0] ?? "");
  if (tool === "xcodebuild") {
    const selectors = ["-destination", "-derivedDataPath", "-archivePath", "-resultBundlePath", "-resultStreamPath", "-clonedSourcePackagesDirPath"];
    if (tokens.some((token) => selectors.some((flag) => token.startsWith(flag + "=")) || /^(?:DSTROOT|SYMROOT|OBJROOT|CONFIGURATION_BUILD_DIR|BUILD_DIR|BUILD_ROOT)=/.test(token))) refuse();
    for (const flag of selectors.slice(2)) if (tokens.includes(flag) && (tokens.filter((token) => token === flag).length !== 1 || !output(tokens[tokens.indexOf(flag) + 1]))) refuse();
    const destination = tokens[tokens.indexOf("-destination") + 1];
    if (tokens.filter((token) => token === "-destination").length !== 1 || tokens.filter((token) => token === "-derivedDataPath").length !== 1 || !destination?.startsWith("id=") || !device(destination.slice(3)) || !output(tokens[tokens.indexOf("-derivedDataPath") + 1])) refuse();
    // Unimplemented modes/settings can override Xcode's outputs even with derivedDataPath set.
    const values = new Set([...selectors, "-project", "-workspace", "-scheme", "-configuration", "-sdk", "-arch", "-jobs", "-destination-timeout", "-parallel-testing-enabled"]);
    const actions = new Set(["build", "test", "analyze", "build-for-testing", "test-without-building", "archive", "-quiet", "CODE_SIGNING_ALLOWED=NO"]);
    for (let index = 1; index < tokens.length; index++) {
      const token = tokens[index];
      if (values.has(token)) {
        const value = tokens[++index]; if (!value) refuse();
        if (["-project", "-workspace"].includes(token) && (path.isAbsolute(value) || value.split("/").includes("..") || /[$`]/.test(value))) refuse();
      } else if (!actions.has(token)) refuse();
    }
    if (tokens.includes("archive") && !tokens.includes("-archivePath")) refuse();
    return;
  }
  if (tool === "adb" && tokens[1] === "-s" && device(tokens[2])) {
    if (tokens.filter((token) => token === "-s").length === 1 && tokens[3] === "install" && tokens.slice(4, -1).every((token) => ["-r", "-t", "-d"].includes(token)) && output(tokens.at(-1))) return;
    refuse();
  }
  if (tool === "xcrun" && tokens[1] === "simctl" && device(tokens[3])) {
    if (tokens[2] === "install" && output(tokens[4]) || tokens[2] === "launch") return;
  }
  refuse();
}
async function verifyDevice(device: NativePolicy["device"]) {
  if (device.kind === "ios-simulator") {
    const result = await execExternal("xcrun", ["simctl", "list", "devices", "--json"], { label: "native:device" });
    const data = JSON.parse(result.stdout) as { devices: Record<string, Array<{ udid: string; isAvailable?: boolean }>> };
    if (!Object.values(data.devices).flat().some((item) => item.udid === device.id && item.isAvailable !== false)) throw new Error("The prepared iOS simulator is unavailable. No other device will be substituted.");
  } else {
    if (!/^emulator-\d+$/.test(device.id)) throw new Error("Native automation accepts an explicitly selected emulator, not a personal Android device.");
    const result = await execExternal("adb", ["-s", device.id, "get-state"], { label: "native:device" });
    if (result.stdout.trim() !== "device") throw new Error("The prepared Android emulator is unavailable. No other device will be substituted.");
  }
}
/** Recovered PIDs are never signalled without matching kernel start, group, command and cwd. */
export async function recoverNativeBuildLease(batchId?: string, taskId?: string, cancel = false): Promise<void> {
  const lease = readNativeBuildLease();
  if (!lease) return;
  if (!["reserved", "running"].includes(lease.state)) { await releasePaseoNativeDevice(lease); return; }
  if (batchId && (lease.batchId !== batchId || taskId && lease.taskId !== taskId)) return;
  const controller = controllers.get(lease.id);
  if (controller) { if (cancel) controller.abort(); return; }
  if (processAlive(lease.ownerPid)) throw new Error("Another live host owns the native device/build lease.");
  const child = readOrchestration(lease.taskId);
  if (!child?.auto || child.batchId !== lease.batchId || (child.auto.cycleId ?? child.createdAt) !== lease.generation) throw new Error("Native lease belongs to another child generation. Ownership remains reserved.");
  await recoverCommandProcess(lease.pid, lease.process, lease.cwd, cancel);
  lease.state = "interrupted"; lease.finishedAt = new Date().toISOString();
  lease.cleanup = "Owned command interrupted. Kept the explicitly leased device and owned build outputs; no shared device/server was stopped.";
  save(lease);
  await releasePaseoNativeDevice(lease);
}
/** Uses the normal timed process-group runner; this is one shared device/build admission lease. */
export async function executeNativeBuild(owner: { batchId: string; taskId: string; cwd: string; policy: NativePolicy; onQueued?: () => Promise<void>; beforeLaunch?: () => Promise<void>; onStarted?: (lease: NativeBuildLease) => Promise<void> }, file: string, args: string[], options: ExecExternalOptions) {
  const queuedChild = readOrchestration(owner.taskId);
  const generation = queuedChild?.auto?.cycleId ?? queuedChild?.createdAt;
  return withPluginMutationLock(path.join(directory(), "admission"), async () => {
    await recoverNativeBuildLease();
    if (options.signal?.aborted) throw new Error("Native check cancelled before admission.");
    const child = readOrchestration(owner.taskId);
    if (!child?.auto || child.batchId !== owner.batchId || (child.auto.cycleId ?? child.createdAt) !== generation) throw new Error("Native command lost its owned child generation.");
    await owner.beforeLaunch?.();
    await verifyDevice(owner.policy.device);
    options.signal?.throwIfAborted();
    const id = randomUUID();
    const output = path.join(directory(), "outputs", id);
    fs.mkdirSync(output, { recursive: true, mode: 0o700 });
    const lease: NativeBuildLease = { id, batchId: owner.batchId, taskId: owner.taskId, generation: child.auto.cycleId ?? child.createdAt, ownerPid: process.pid, cwd: fs.realpathSync(owner.cwd), command: JSON.stringify([file, ...args]), startedAt: new Date().toISOString(), output, device: owner.policy.device, state: "reserved" };
    save(lease);
    const controller = new AbortController(); controllers.set(id, controller);
    const abort = () => controller.abort(); options.signal?.addEventListener("abort", abort, { once: true });
    let observed: Promise<void> = Promise.resolve();
    try {
      await reservePaseoNativeDevice(lease);
      controller.signal.throwIfAborted();
      return await execExternal(file, args, { ...options, cwd: lease.cwd, signal: controller.signal, managedService: true, env: { ...options.env, DEVHUB_NATIVE_DEVICE_ID: lease.device.id, DEVHUB_NATIVE_OUTPUT_DIR: output }, onSpawn: (pid) => {
        lease.pid = pid; lease.state = "running"; lease.startedAt = new Date().toISOString(); save(lease);
        observed = commandProcessIdentity(pid).then(async (identity) => { if (identity) { lease.process = identity; save(lease); } await owner.onStarted?.(lease); }).catch((error) => { controller.abort(); throw error; });
        // The error is consumed below even if a very short command exits first.
        void observed.catch(() => {});
      } });
    } finally {
      try { await observed; }
      finally {
        options.signal?.removeEventListener("abort", abort); controllers.delete(id);
        lease.state = controller.signal.aborted ? "interrupted" : "finished"; lease.finishedAt = new Date().toISOString();
        lease.cleanup = "Stopped the owned command group. Kept the selected device and owned outputs; no shared simulator, emulator or Metro service was stopped."; save(lease);
        await releasePaseoNativeDevice(lease);
      }
    }
  }, { waitMs: 24 * 3600_000, signal: options.signal, onWait: owner.onQueued });
}
