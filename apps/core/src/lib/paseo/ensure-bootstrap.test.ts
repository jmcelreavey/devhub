import { expect, it } from "vitest";
import { ensureManagedPaseoBootstrap } from "./ensure-bootstrap";

const managed = {
  root: "/managed/paseo", home: "/h", version: "1",
  url: "ws://127.0.0.1:6767/ws", web: "http://127.0.0.1:6767",
};

it("patches the managed install only when the packaged bootstrap would change", async () => {
  const logs: string[] = [];
  const warnings: string[] = [];
  const capture = {
    log: (message: string) => logs.push(message),
    warn: (message: string) => warnings.push(message),
  };

  expect(await ensureManagedPaseoBootstrap({ ...capture, readManaged: () => null })).toBe("skipped");

  expect(await ensureManagedPaseoBootstrap({
    ...capture,
    readManaged: () => managed,
    resourceRoot: () => "/resources",
    loadBootstrap: async () => ({ ensureDevHubBootstrap: (root) => root === "/managed/paseo" }),
  })).toBe("patched");
  expect(logs.at(-1)).toMatch(/updated DevHub web-ui bootstrap/);

  expect(await ensureManagedPaseoBootstrap({
    ...capture,
    readManaged: () => managed,
    resourceRoot: () => "/resources",
    loadBootstrap: async () => ({ ensureDevHubBootstrap: () => false }),
  })).toBe("current");

  expect(await ensureManagedPaseoBootstrap({
    ...capture,
    readManaged: () => managed,
    loadBootstrap: async () => { throw new Error("Paseo's web UI entry point changed"); },
  })).toBe("skipped");
  expect(warnings.at(-1)).toMatch(/entry point changed/);
});
