import fs from "node:fs";
import { z } from "zod";
import { execExternal } from "../exec-external";
import type { CommandProcessIdentity } from "../../../../../packages/shared/ui-lib/workflows/types";

export const commandProcessSchema = z.object({ pid: z.number().int().positive(), start: z.string().min(1), command: z.string().min(1), cwd: z.string().min(1), group: z.number().int().positive() });
export const processAlive = (pid?: number) => { try { if (!pid) return false; process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code !== "ESRCH"; } };

export async function commandProcessIdentity(pid: number): Promise<CommandProcessIdentity | null> {
  if (!processAlive(pid)) return null;
  let observations;
  try { observations = await Promise.all([
    execExternal("ps", ["-p", String(pid), "-o", "lstart=", "-o", "pgid=", "-o", "command="], { label: "check:identity" }),
    execExternal("lsof", ["-a", "-p", String(pid), "-d", "cwd", "-Fn"], { label: "check:identity" }),
  ]); } catch (error) { if (!processAlive(pid)) return null; throw error; }
  const [ps, cwd] = observations;
  const match = /^(.{24})\s+(\d+)\s+(.+)$/m.exec(ps.stdout.trim());
  const working = cwd.stdout.split("\n").find((line) => line.startsWith("n"))?.slice(1);
  if (!match || !working) { if (!processAlive(pid)) return null; throw new Error("Cannot prove command process identity. Ownership remains reserved."); }
  return { pid, start: match[1], group: Number(match[2]), command: match[3], cwd: fs.realpathSync(working) };
}
async function groupAlive(group: number) {
  const groups = await execExternal("ps", ["-axo", "pgid="], { label: "check:group-recovery" });
  return groups.stdout.split(/\s+/).some((value) => Number(value) === group);
}
/** Only a kernel-identity match authorises signalling a recovered detached group. */
export async function recoverCommandProcess(pid: number | undefined, saved: CommandProcessIdentity | undefined, cwd: string, cancel: boolean): Promise<void> {
  if (!pid) throw new Error("Command launch outcome is unknown before process identity was saved. Inspect its receipt before retrying.");
  if (!processAlive(pid)) {
    if (await groupAlive(saved?.group ?? pid)) throw new Error("Command process group remains after its leader exited. Ownership is unknown; the reservation remains.");
    return;
  }
  if (!saved) throw new Error("Command outcome is unknown; process start identity was not persisted. Inspect its receipt before retrying.");
  const current = await commandProcessIdentity(pid);
  if (!current || current.pid !== saved.pid || current.start !== saved.start || current.command !== saved.command || current.cwd !== saved.cwd || current.group !== saved.group || current.group !== current.pid || current.cwd !== fs.realpathSync(cwd)) throw new Error("Command process identity changed. Refusing to signal an unrelated process.");
  if (!cancel) throw new Error("An orphaned owned command is still active. Cancel it explicitly before retrying.");
  process.kill(-current.pid, "SIGKILL");
  if (processAlive(current.pid) || await groupAlive(current.group)) throw new Error("Owned command descendants have not stopped yet. The reservation remains.");
}
