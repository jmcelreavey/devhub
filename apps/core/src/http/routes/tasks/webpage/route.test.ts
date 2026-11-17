import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { GET, POST } from "./route";
import { publishTaskWebpage, taskWebpagePath } from "../../../../domains/tasks/webpage";
import { updateTaskNoteSections } from "../../../../domains/tasks/task-note-sections";
import { createFileContentStorage } from "../../../../../../../packages/shared/storage/file-content";
import { readTaskNote } from "../../../../../../../packages/shared/task-note/sections";
import { noteMarkdownCodec } from "../../../../../../../packages/shared/vault/note-codec";
import { ContentConflictError } from "../../../../../../../packages/shared/storage/content";
import { taskWebpageInput } from "../../../../../../../packages/shared/actions/task-webpage";

let root: string;
const taskId = "report-task";
const date = "2026-11-16";
const html = '<!doctype html><html lang="en"><head><title>Report</title></head><body><h1>Findings</h1><button onclick="this.textContent=2">1</button></body></html>';
async function savedNote() {
  const file = await createFileContentStorage(path.join(root, "notes")).read(`task-notes/${date}-${taskId}.md`);
  const blocks = noteMarkdownCodec.parse(file!.content.toString("utf8"), file!.path);
  if (!Array.isArray(blocks)) throw new Error("Expected note blocks");
  return readTaskNote(blocks);
}
const input = () => ({ requestId: randomUUID(), taskId, date, title: "Findings", html });

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "devhub-webpage-"));
  vi.stubEnv("REPO_ROOT", root);
  vi.stubEnv("NOTES_DIR", path.join(root, "notes"));
  vi.stubEnv("TASKS_DIR", path.join(root, "tasks"));
  vi.stubEnv("DEVHUB_CONFIG_DIR", path.join(root, "config"));
  vi.stubEnv("DEVHUB_PROFILE", "work");
  vi.stubEnv("DEVHUB_API_SECRET", "");
  await fs.mkdir(path.join(root, "tasks/work/items"), { recursive: true });
  await fs.writeFile(path.join(root, "tasks/work/items", taskId + ".json"), JSON.stringify({ id: taskId, text: "Review the work", done: false, startDate: date, createdAt: date + "T00:00:00.000Z", rank: "1" }));
});
afterEach(async () => { vi.unstubAllEnvs(); await fs.rm(root, { recursive: true, force: true }); });

describe("task webpage publication", () => {
  it("preserves the task note, links the report once and replays a lost response without reopening", async () => {
    await updateTaskNoteSections({ taskId, date }, { op: "add_user_note", text: "Keep this human context." });
    await updateTaskNoteSections({ taskId, date }, { op: "add_waypoint", title: "Existing acceptance criterion", done: false });
    const body = input();
    const open = vi.fn(async () => {});
    const first = await publishTaskWebpage(body, "http://localhost:1567", open);
    const replay = await publishTaskWebpage(body, "http://localhost:1567", open);
    expect(first.opened).toBe(true);
    expect(replay.url).toBe(first.url);
    expect(open).toHaveBeenCalledTimes(1);
    const note = await savedNote();
    expect(JSON.stringify(note)).toContain("Keep this human context.");
    expect(JSON.stringify(note)).toContain("Existing acceptance criterion");
    expect(note.meta?.links?.filter((link) => link.kind === "webpage")).toEqual([{ kind: "webpage", id: body.requestId, label: body.title, href: first.url }]);
    const viewed = await GET(new Request(first.url));
    expect(viewed.status).toBe(200);
    expect(await viewed.text()).toBe(html);
    const downloaded = await GET(new Request(first.downloadUrl));
    expect(downloaded.headers.get("Content-Disposition")).toContain("attachment");
    expect(await downloaded.text()).toBe(html);
  });

  it("recovers a saved report after the note-link write failed, then opens it once", async () => {
    const body = input();
    const noteFile = path.join(root, "notes", `task-notes/${date}-${taskId}.md`);
    await fs.mkdir(path.dirname(noteFile), { recursive: true });
    const outside = path.join(root, "protected.md");
    await fs.writeFile(outside, "Keep this file untouched.");
    await fs.symlink(outside, noteFile);
    const open = vi.fn(async () => {});
    await expect(publishTaskWebpage(body, "http://localhost:1567", open)).rejects.toThrow();
    expect(open).not.toHaveBeenCalled();
    expect(await fs.readFile(outside, "utf8")).toBe("Keep this file untouched.");
    await fs.unlink(noteFile);
    expect((await publishTaskWebpage(body, "http://localhost:1567", open)).opened).toBe(true);
    expect(open).toHaveBeenCalledTimes(1);
    expect((await savedNote()).meta?.links?.filter((link) => link.kind === "webpage")).toHaveLength(1);
  });

  it("reports an opener failure while retaining the report and note link", async () => {
    const result = await publishTaskWebpage(input(), "http://localhost:1567", async () => { throw new Error("No browser available"); });
    expect(result).toMatchObject({ opened: false, openError: "No browser available" });
    expect((await GET(new Request(result.url))).status).toBe(200);
    expect(JSON.stringify(await savedNote())).toContain(result.url);
  });

  it("keeps published reports scoped to their original profile and isolates generated scripts", async () => {
    const result = await publishTaskWebpage(input(), "http://localhost:1567", async () => {});
    vi.stubEnv("DEVHUB_PROFILE", "home");
    const response = await GET(new Request(result.url));
    expect(response.status).toBe(200);
    const csp = response.headers.get("Content-Security-Policy")!;
    expect(csp).toContain("sandbox allow-scripts");
    expect(csp).not.toContain("allow-same-origin");
    expect(csp).toContain("connect-src 'none'");
    expect(response.headers.get("Referrer-Policy")).toBe("no-referrer");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const other = new URL(result.url); other.searchParams.set("profile", "home");
    expect((await GET(new Request(other))).status).toBe(404);
  });

  it("refuses to overwrite an earlier report when a request ID is reused with different bytes", async () => {
    const body = input();
    const result = await publishTaskWebpage(body, "http://localhost:1567", async () => {});
    await expect(publishTaskWebpage({ ...body, html: html.replace("Findings", "Altered") }, "http://localhost:1567", async () => {})).rejects.toBeInstanceOf(ContentConflictError);
    expect(await (await GET(new Request(result.url))).text()).toBe(html);
  });

  it("refuses unauthorised, stale-profile and malformed writes before creating an artifact", async () => {
    const request = (body: unknown, extra: Record<string, string> = {}) => new Request("http://localhost:1567/api/tasks/webpage", { method: "POST", headers: { "Content-Type": "application/json", Host: "localhost:1567", ...extra }, body: JSON.stringify(body) });
    expect((await POST(request(input()))).status).toBe(403);
    expect((await POST(request(input(), { Origin: "http://localhost:1567", "X-Devhub-Task-Profile": "home" }))).status).toBe(409);
    expect((await POST(request({ ...input(), taskId: "../other" }, { Origin: "http://localhost:1567" }))).status).toBe(400);
    expect(taskWebpageInput.safeParse({ ...input(), html: "<script>not a document</script>" }).success).toBe(false);
    expect((await GET(new Request("http://localhost:1567/api/tasks/webpage?profile=../notes&taskId=report-task&id=" + randomUUID()))).status).toBe(400);
    await expect(fs.stat(path.join(root, "notes/task-notes/assets/webpages"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("refuses a symlink out of the notes vault", async () => {
    const body = input();
    const relative = taskWebpagePath("work", taskId, body.requestId);
    const outside = path.join(root, "outside");
    await fs.mkdir(outside);
    await fs.mkdir(path.join(root, "notes/task-notes/assets/webpages/work"), { recursive: true });
    await fs.symlink(outside, path.join(root, "notes/task-notes/assets/webpages/work", taskId));
    const storage = createFileContentStorage(path.join(root, "notes"));
    await expect(storage.assets.write(relative, html, null)).rejects.toThrow();
    expect(await fs.readdir(outside)).toEqual([]);
  });
});
