import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { RUNTIME_ACCESS_HEADER, runtimeAccessPath } from "../../../../../packages/shared/runtime-access";
import { hostIsLoopback } from "./management-auth";

const token = crypto.randomBytes(32).toString("hex");

export function publishRuntimeAccess(baseUrl: string, home?: string): void {
  const file = runtimeAccessPath(baseUrl, home);
  if (!file) throw new Error("Runtime access requires a loopback dashboard URL.");
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(temporary, JSON.stringify({ baseUrl, pid: process.pid, token }), { mode: 0o600, flag: "wx" });
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

export function isAuthenticatedRuntimeRequest(req: Request): boolean {
  const actual = req.headers.get(RUNTIME_ACCESS_HEADER);
  return hostIsLoopback(req) && !!actual && /^[a-f0-9]{64}$/.test(actual)
    && crypto.timingSafeEqual(Buffer.from(actual), Buffer.from(token));
}
