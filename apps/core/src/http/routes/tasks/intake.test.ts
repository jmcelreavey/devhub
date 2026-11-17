import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

const ENV = ["REPO_ROOT", "TASKS_DIR", "NOTES_DIR"] as const;
let root: string;
let saved: Record<string, string | undefined>;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-intake-"));
  saved = Object.fromEntries(ENV.map((key) => [key, process.env[key]]));
  process.env.REPO_ROOT = root;
  process.env.TASKS_DIR = path.join(root, "tasks");
  process.env.NOTES_DIR = path.join(root, "notes");
});

afterEach(() => {
  for (const key of ENV) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
  fs.rmSync(root, { recursive: true, force: true });
});

const post = (body: object) => new Request("http://localhost/api/tasks", {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
});

const repoLink = { kind: "repo", id: "mcelreavey-v2", label: "mcelreavey-v2", href: "/repos/mcelreavey-v2" };

it("creates the task note when withNote is true, and only then", async () => {
  const { POST } = await import("./route");
  const withNote = await POST(post({ text: "Rebuild Example Plumbing (Ballymena) — exampleplumbing.co.uk", withNote: true, links: [repoLink] }));
  expect(withNote.status).toBe(201);
  const task = await withNote.json();
  expect(task.notePath).toMatch(/^task-notes\//);
  const notes = fs.readdirSync(path.join(root, "notes", "task-notes"));
  expect(notes).toHaveLength(1);
  expect(fs.readFileSync(path.join(root, "notes", "task-notes", notes[0]!), "utf8")).toContain("Rebuild Example Plumbing");

  const plain = await POST(post({ text: "No note please" }));
  expect(plain.status).toBe(201);
  expect(fs.readdirSync(path.join(root, "notes", "task-notes"))).toHaveLength(1);
});

it("leaves an existing task note alone", async () => {
  const { ensureTaskNote } = await import("../../../domains/tasks/task-notes");
  const { POST } = await import("./route");
  const task = await (await POST(post({ text: "Keep my note", withNote: true }))).json();
  const file = path.join(root, "notes", `${task.notePath}.md`);
  fs.writeFileSync(file, "# Keep my note\n\nHand-written.\n");
  expect(await ensureTaskNote(task, task.startDate)).toBe(task.notePath);
  expect(fs.readFileSync(file, "utf8")).toContain("Hand-written.");
});

it("finds tasks by bare domain through the history query", async () => {
  const { POST } = await import("./route");
  const { GET } = await import("./history/route");
  const target = await (await POST(post({ text: "Rebuild Example Plumbing (Ballymena) — exampleplumbing.co.uk" }))).json();
  await POST(post({ text: "Unrelated chore" }));
  const linked = await (await POST(post({ text: "Rebuild by link only", links: [{ kind: "note", id: "prospects/linked-example.ie", label: "linked-example.ie" }] }))).json();

  const found = await (await GET(new Request("http://localhost/api/tasks/history?query=ExamplePlumbing.co.uk"))).json();
  expect(found.query).toBe("ExamplePlumbing.co.uk");
  expect(found.matches.map((match: { task: { id: string } }) => match.task.id)).toEqual([target.id]);
  expect(found.matches[0].date).toBe(target.startDate);

  const byLink = await (await GET(new Request("http://localhost/api/tasks/history?query=linked-example.ie"))).json();
  expect(byLink.matches.map((match: { task: { id: string } }) => match.task.id)).toEqual([linked.id]);

  const none = await (await GET(new Request("http://localhost/api/tasks/history?query=nothing-here.co.uk"))).json();
  expect(none.matches).toEqual([]);

  const summaries = await (await GET(new Request("http://localhost/api/tasks/history"))).json();
  expect(Array.isArray(summaries)).toBe(true);
});
