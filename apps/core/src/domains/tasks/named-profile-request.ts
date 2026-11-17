import path from "node:path";
import { listTaskProfiles } from "../../../../../packages/shared/vault/task-profiles.ts";
import { getNotesDir, getTasksDir } from "../../lib/notes/dir";
import { withNotesDirectory, withTaskDirectory } from "./profile-context";
import { expireSidebarCountsCache } from "../../lib/activity/sidebar-counts-cache";

/** Select data for one request without changing the machine's active profile. */
export function withNamedProfileRequest<Args extends [Request, ...unknown[]]>(
  handler: (...args: Args) => Promise<Response>,
): (...args: Args) => Promise<Response> {
  return async (...args) => {
    const [request] = args;
    const queryProfile = new URL(request.url).searchParams.get("profile");
    const body: unknown = request.method === "POST" || request.method === "PATCH"
      ? await request.clone().json().catch(() => undefined) : undefined;
    const bodyProfile = body && typeof body === "object" && "profile" in body ? body.profile : undefined;
    if (bodyProfile !== undefined && typeof bodyProfile !== "string") {
      return Response.json({ error: "profile must be a string" }, { status: 400 });
    }
    if (queryProfile !== null && bodyProfile !== undefined && queryProfile !== bodyProfile) {
      return Response.json({ error: "Query and body profile must match" }, { status: 400 });
    }
    const profile = queryProfile ?? bodyProfile;
    if (profile === undefined) return handler(...args);
    const tasksRoot = getTasksDir();
    if (!listTaskProfiles(tasksRoot).includes(profile)) {
      return Response.json({ error: "profile_not_found", profile }, { status: 404 });
    }
    const notesRoot = getNotesDir();
    const response = await withTaskDirectory(tasksRoot, path.join(tasksRoot, profile), () =>
      withNotesDirectory(notesRoot, path.join(notesRoot, profile), () => handler(...args)));
    response.headers.set("Cache-Control", "no-store");
    if (request.method !== "GET" && response.ok) expireSidebarCountsCache(profile);
    return response;
  };
}
