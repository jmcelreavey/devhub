import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const RUNTIME_ACCESS_HEADER = "x-devhub-runtime-token";

export function runtimeAccessPath(baseUrl: string, home = os.homedir()): string | null {
  try {
    const url = new URL(baseUrl);
    if (url.protocol !== "http:" || !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
      || url.username || url.password || url.pathname !== "/" || url.search || url.hash) return null;
    return path.join(home, ".config", "devhub", `runtime-access-${url.port || "80"}.json`);
  } catch { return null; }
}

/** Local clients get runtime access only, never permission to install or trust plugins. */
export function readRuntimeAccessToken(baseUrl: string, home = os.homedir()): string | null {
  const file = runtimeAccessPath(baseUrl, home);
  if (!file) return null;
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || (process.platform !== "win32" && ((stat.mode & 0o077) !== 0 || stat.uid !== process.getuid?.()))) return null;
    const value = JSON.parse(fs.readFileSync(file, "utf8")) as { baseUrl?: unknown; pid?: unknown; token?: unknown };
    if (typeof value.baseUrl !== "string" || runtimeAccessPath(value.baseUrl, home) !== file
      || typeof value.pid !== "number" || !Number.isInteger(value.pid) || value.pid <= 0
      || typeof value.token !== "string" || !/^[a-f0-9]{64}$/.test(value.token)) return null;
    process.kill(value.pid, 0);
    return value.token;
  } catch { return null; }
}
