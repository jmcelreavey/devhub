import { createFileContentStorage } from "../../../../../packages/shared/storage/file-content";
import { ContentConflictError } from "../../../../../packages/shared/storage/content";
import { taskWebpageInput, type TaskWebpageInput, type TaskWebpageResult } from "../../../../../packages/shared/actions/task-webpage";
import { getNotesDir } from "../../lib/content/dirs";
import { execExternal } from "../../lib/exec-external";
import { activeTaskProfile } from "./profile-request";
import { updateTaskNoteSections } from "./task-note-sections";

const profilePattern = /^[a-zA-Z0-9_-]{1,80}$/;
const taskPattern = /^[a-zA-Z0-9_-]{1,200}$/;
const reportPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function taskWebpagePath(profile: string, taskId: string, reportId: string): string {
  if (!profilePattern.test(profile) || !taskPattern.test(taskId) || !reportPattern.test(reportId)) throw new Error("Invalid webpage reference");
  return `task-notes/assets/webpages/${profile}/${taskId}/${reportId.toLowerCase()}.html`;
}

export async function openTaskWebpage(url: string): Promise<void> {
  const command = process.platform === "darwin" ? "open" : process.platform === "win32" ? "rundll32" : "xdg-open";
  const args = process.platform === "win32" ? ["url.dll,FileProtocolHandler", url] : [url];
  await execExternal(command, args, { timeoutMs: 5000, label: "task-webpage:open" });
}

/** Immutable files + an idempotent note link make a lost publish response safe to retry. */
export async function publishTaskWebpage(raw: TaskWebpageInput, origin: string, open: (url: string) => Promise<void> = openTaskWebpage): Promise<TaskWebpageResult> {
  const input = taskWebpageInput.parse(raw);
  const profile = activeTaskProfile();
  const filePath = taskWebpagePath(profile, input.taskId, input.requestId);
  const storage = createFileContentStorage(getNotesDir(), { fileMode: 0o600, dirMode: 0o700 });
  let created = false;
  try {
    await storage.assets.write(filePath, input.html, null);
    created = true;
  } catch (error) {
    if (!(error instanceof ContentConflictError)) throw error;
    const saved = await storage.assets.read(filePath);
    if (saved?.content.toString("utf8") !== input.html) throw new ContentConflictError(filePath);
  }
  const url = new URL("/api/tasks/webpage", origin);
  url.search = new URLSearchParams({ profile, taskId: input.taskId, id: input.requestId.toLowerCase() }).toString();
  const note = await updateTaskNoteSections({ taskId: input.taskId, date: input.date }, { op: "set_meta", addLinks: [{ kind: "webpage", id: input.requestId.toLowerCase(), label: input.title, href: url.href }] });
  const download = new URL(url);
  download.searchParams.set("download", "1");
  const result: TaskWebpageResult = { url: url.href, downloadUrl: download.href, opened: false };
  if (created || note.changed) {
    try {
      await open(url.href);
      result.opened = true;
    } catch (error) {
      result.openError = error instanceof Error ? error.message : String(error);
    }
  }
  return result;
}

/** Opaque sandbox origin: generated scripts cannot read DevHub or call its APIs. */
export const TASK_WEBPAGE_CSP = "sandbox allow-scripts allow-downloads allow-popups allow-popups-to-escape-sandbox; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'; object-src 'none'";
