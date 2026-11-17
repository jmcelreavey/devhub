import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { POST } from "./route";
import { GET as history } from "./history/route";
import { GET as readNote, PATCH as patchNote } from "../notes/[...path]/route";
import { getActiveTasksDir, getNotesDir } from "../../../lib/content/dirs";
import { resolveActiveProfileId } from "../../../../../../packages/shared/vault/task-profiles";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { createContext } from "../../../../../../packages/mcp/src/context";
import { DashboardClient, DashboardHttpError } from "../../../../../../packages/mcp/src/dashboard-client";
import { registerTasksTools } from "../../../../../../packages/mcp/src/tools/tasks";
import { registerNotesTools } from "../../../../../../packages/mcp/src/tools/notes";

let root: string;
const choice = '{"active":"work"}\n';

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-named-profile-"));
  for (const [key, value] of Object.entries({
    REPO_ROOT: root, TASKS_DIR: path.join(root, "tasks"), NOTES_DIR: path.join(root, "notes"),
    DEVHUB_CONFIG_DIR: path.join(root, "config"), DEVHUB_PROFILE: "work",
  })) vi.stubEnv(key, value);
  for (const directory of ["tasks/work", "tasks/home", "notes/home", "config"]) {
    fs.mkdirSync(path.join(root, directory), { recursive: true });
  }
  fs.writeFileSync(path.join(root, "config/profile.json"), choice);
  fs.writeFileSync(path.join(root, "notes/example.md"), "Active note\n");
  fs.writeFileSync(path.join(root, "notes/home/example.md"), "Home note\n");
});

afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
});

function request(url: string, method = "GET", body?: object) {
  return new Request(`http://localhost/api/${url}`, {
    method, ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }),
  });
}

const params = (notePath = "example") => ({ params: Promise.resolve({ path: notePath.split("/") }) });

function expectActiveUnchanged() {
  expect(resolveActiveProfileId(path.join(root, "tasks"))).toBe("work");
  expect(process.env.DEVHUB_PROFILE).toBe("work");
  expect(fs.readFileSync(path.join(root, "config/profile.json"), "utf8")).toBe(choice);
  expect(getActiveTasksDir()).toBe(path.join(root, "tasks/work"));
  expect(getNotesDir()).toBe(path.join(root, "notes"));
}

it.each(["query", "body"])("creates tasks and linked notes in a non-active profile selected by %s", async (source) => {
  const response = await POST(request(`tasks${source === "query" ? "?profile=home" : ""}`, "POST", {
    text: "Home task", withNote: true, ...(source === "body" ? { profile: "home" } : {}),
  }));
  expect(response.status).toBe(201);
  const task = await response.json();
  expect(fs.existsSync(path.join(root, "tasks/home/items", `${task.id}.json`))).toBe(true);
  expect(fs.existsSync(path.join(root, "notes/home", `${task.notePath}.md`))).toBe(true);
  expect(fs.readdirSync(path.join(root, "tasks/work"))).toEqual([]);
  expect(fs.existsSync(path.join(root, "notes/task-notes"))).toBe(false);

  const found = await (await history(request("tasks/history?profile=home&query=Home"))).json();
  expect(found.matches.map((match: { task: { id: string } }) => match.task.id)).toEqual([task.id]);
  expect((await (await history(request("tasks/history?query=Home"))).json()).matches).toEqual([]);
  const note = await readNote(request(`notes/${task.notePath}?profile=home`), params(task.notePath));
  expect(note.status).toBe(200);
  expect(JSON.stringify(await note.json())).toContain("Home task");
  expectActiveUnchanged();
});

it("isolates overlapping named and active-profile task creation", async () => {
  const [home, work] = await Promise.all([
    POST(request("tasks", "POST", { text: "Home concurrent", profile: "home" })),
    POST(request("tasks", "POST", { text: "Work concurrent" })),
  ]);
  expect(home.status).toBe(201);
  expect(work.status).toBe(201);
  const named = await (await history(request("tasks/history?profile=home&query=concurrent"))).json();
  const active = await (await history(request("tasks/history?query=concurrent"))).json();
  expect(named.matches.map((match: { task: { text: string } }) => match.task.text)).toEqual(["Home concurrent"]);
  expect(active.matches.map((match: { task: { text: string } }) => match.task.text)).toEqual(["Work concurrent"]);
  expectActiveUnchanged();
});

it.each(["query", "body"])("reads and patches named notes by %s without touching the default vault", async (source) => {
  const loaded = await (await readNote(request("notes/example?profile=home"), params())).json();
  expect(JSON.stringify(loaded.content)).toContain("Home note");
  const query = source === "query" ? "?profile=home" : "";
  const profile = source === "body" ? { profile: "home" } : {};
  expect((await patchNote(request(`notes/example${query}`, "PATCH", {
    append: "Extra home content", expectedRevision: loaded.revision, ...profile,
  }), params())).status).toBe(200);
  const updated = await (await readNote(request("notes/example?profile=home"), params())).json();
  expect(JSON.stringify(updated.content)).toContain("Extra home content");
  expect((await patchNote(request(`notes/example${query}`, "PATCH", {
    newPath: "renamed", expectedRevision: updated.revision, ...profile,
  }), params())).status).toBe(200);
  expect(fs.existsSync(path.join(root, "notes/home/renamed.md"))).toBe(true);
  expect(fs.readFileSync(path.join(root, "notes/example.md"), "utf8")).toBe("Active note\n");
  expect(JSON.stringify((await (await readNote(request("notes/example"), params())).json()).content)).toContain("Active note");
  expectActiveUnchanged();
});

it.each(["missing", "../work", "", "items"])("rejects unknown profile %j on every endpoint before writing", async (profile) => {
  const before = fs.readdirSync(root, { recursive: true }).sort();
  const query = `?profile=${encodeURIComponent(profile)}`;
  const responses = [
    await POST(request(`tasks${query}`, "POST", { text: "Never created", withNote: true })),
    await POST(request("tasks", "POST", { text: "Never created", profile, withNote: true })),
    await history(request(`tasks/history${query}&query=anything`)),
    await readNote(request(`notes/example${query}`), params()),
    await patchNote(request(`notes/example${query}`, "PATCH", { append: "Never written", expectedRevision: null }), params()),
    await patchNote(request("notes/example", "PATCH", { profile, newPath: "never" }), params()),
  ];
  for (const response of responses) {
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "profile_not_found", profile });
  }
  expect(fs.readdirSync(root, { recursive: true }).sort()).toEqual(before);
  expect(fs.readFileSync(path.join(root, "notes/example.md"), "utf8")).toBe("Active note\n");
  expectActiveUnchanged();
});

it("rejects conflicting or non-string body profiles without creating data", async () => {
  for (const profile of [null, 123, {}, ["home"]]) {
    expect((await POST(request("tasks", "POST", { text: "Invalid", profile }))).status).toBe(400);
  }
  expect((await POST(request("tasks?profile=home", "POST", { text: "Conflicting", profile: "work" }))).status).toBe(400);
  expect(fs.readdirSync(path.join(root, "tasks/home"))).toEqual([]);
  expect(fs.readdirSync(path.join(root, "tasks/work"))).toEqual([]);
  expectActiveUnchanged();
});

it("accepts profile through MCP and uses the same task and note storage as HTTP", async () => {
  // Keep HTTP in-process so these behaviour checks need no running dashboard or credentials.
  class TestDashboard extends DashboardClient {
    override async request<T>(url: string, options: Parameters<DashboardClient["request"]>[1] = {}): Promise<T> {
      const target = new URL(url, "http://localhost");
      for (const [key, value] of Object.entries(options.query ?? {})) {
        if (value !== undefined) target.searchParams.set(key, String(value));
      }
      const req = new Request(target, { method: options.method, body: options.body === undefined ? undefined : JSON.stringify(options.body) });
      const response = target.pathname === "/api/tasks" ? await POST(req)
        : target.pathname === "/api/tasks/history" ? await history(req)
        : options.method === "PATCH" ? await patchNote(req, params(decodeURIComponent(target.pathname.slice("/api/notes/".length))))
        : await readNote(req, params(decodeURIComponent(target.pathname.slice("/api/notes/".length))));
      const payload = await response.json();
      if (!response.ok) throw new DashboardHttpError(response.status, payload, payload.error);
      return payload;
    }
  }
  const server = new McpServer({ name: "named-profile-test", version: "1" });
  const ctx = createContext();
  ctx.dashboard = new TestDashboard("http://localhost");
  registerTasksTools(server, ctx);
  registerNotesTools(server, ctx);
  const client = new Client({ name: "named-profile-test", version: "1" });
  const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  try {
    expect(await client.callTool({ name: "tasks_create", arguments: { text: "MCP home task", profile: "home", withNote: true, draft: true } })).toMatchObject({ content: [{ text: expect.stringContaining("Created task:") }] });
    const created = await (await history(request("tasks/history?profile=home&query=MCP"))).json();
    expect(created.matches[0].task.stage).toBe("draft");
    expect(await client.callTool({ name: "tasks_history", arguments: { profile: "home", query: "MCP home" } })).toMatchObject({ content: [{ text: expect.stringContaining("MCP home task") }] });
    expect(await client.callTool({ name: "tasks_history", arguments: { profile: "home", includeTasks: true } })).toMatchObject({ content: [{ text: expect.stringContaining("MCP home task") }] });
    expect(await client.callTool({ name: "notes_read", arguments: { path: "example", profile: "home" } })).toMatchObject({ content: [{ text: expect.stringContaining("Home note") }] });
    const loaded = await (await readNote(request("notes/example?profile=home"), params())).json();
    expect(await client.callTool({ name: "notes_append", arguments: { path: "example", profile: "home", content: "From MCP", expectedRevision: loaded.revision } })).toMatchObject({ content: [{ text: expect.stringContaining("Appended to:") }] });
    expect(JSON.stringify((await (await readNote(request("notes/example?profile=home"), params())).json()).content)).toContain("From MCP");
    for (const [name, args] of Object.entries({
      tasks_create: { text: "Never created", withNote: true }, tasks_history: { query: "MCP" },
      notes_read: { path: "example" }, notes_append: { path: "example", content: "Never appended", expectedRevision: null },
    })) {
      expect(await client.callTool({ name, arguments: { ...args, profile: "unknown" } })).toMatchObject({ isError: true, content: [{ text: expect.stringContaining("profile_not_found") }] });
    }
    expect(fs.readdirSync(path.join(root, "tasks/work"))).toEqual([]);
    expect(fs.readFileSync(path.join(root, "notes/example.md"), "utf8")).toBe("Active note\n");
    expectActiveUnchanged();
  } finally {
    await client.close();
    await server.close();
  }
});
