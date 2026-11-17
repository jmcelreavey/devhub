import { taskWebpagePublish } from "../../../../../../../packages/shared/actions/task-webpage";
import { createFileContentStorage } from "../../../../../../../packages/shared/storage/file-content";
import { isTaskOwnershipBlocked } from "../../../../../../../packages/shared/tasks/types";
import { httpAction } from "../../../../lib/actions/http";
import { requireDashboardAuth, withErrorHandler } from "../../../../lib/api-utils";
import { getNotesDir, getActiveTasksDir } from "../../../../lib/content/dirs";
import { findTask } from "../../../../domains/tasks/store";
import { emitCoreEvent } from "../../../../domains/events/core-events";
import { publishTaskWebpage, taskWebpagePath, TASK_WEBPAGE_CSP } from "../../../../domains/tasks/webpage";

export const POST = httpAction(taskWebpagePublish, {
  authorize: (request) => { const auth = requireDashboardAuth(request); return auth.ok ? undefined : auth.response; },
  input: async (request) => request.json(),
  context: (request) => ({ publish: async (input) => {
    const task = findTask(getActiveTasksDir(), input.taskId);
    if (!task) return { ok: false, error: "Task not found", status: 404 };
    if (isTaskOwnershipBlocked(task)) return { ok: false, error: "This task is read-only", status: 403 };
    const result = await publishTaskWebpage(input, new URL(request.url).origin);
    emitCoreEvent("notes");
    return { ok: true, value: result };
  } }),
  response: (result) => Response.json(result.ok ? result.value : { error: result.error }, { status: result.ok ? 200 : result.status, headers: { "Cache-Control": "no-store" } }),
});

// An unguessable report ID is the read capability. Browser navigation has no Origin header.
// The saved profile travels with the link, independently of the current task profile.
export const GET = withErrorHandler(async (request: Request) => {
  const params = new URL(request.url).searchParams;
  let filePath: string;
  try { filePath = taskWebpagePath(params.get("profile") ?? "", params.get("taskId") ?? "", params.get("id") ?? ""); }
  catch { return Response.json({ error: "Invalid webpage reference" }, { status: 400 }); }
  const file = await createFileContentStorage(getNotesDir()).assets.read(filePath);
  if (!file) return Response.json({ error: "Report not found" }, { status: 404 });
  return new Response(new Uint8Array(file.content), { headers: {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Security-Policy": TASK_WEBPAGE_CSP,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    ...(params.get("download") === "1" ? { "Content-Disposition": 'attachment; filename="task-report.html"' } : {}),
  } });
}, "tasks.webpage.get");
