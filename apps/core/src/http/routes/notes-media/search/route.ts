import { notesMediaIndex, notesMediaSearch } from "../../../../../../../packages/shared/actions/notes-media";
import { requireDashboardAuth, withErrorHandler } from "../../../../lib/api-utils";
import { indexStoredMedia, mediaOcrSearch } from "../../../../lib/notes/media-ocr";
export const GET = withErrorHandler(async (request: Request) => {
  const auth = requireDashboardAuth(request);
  if (!auth.ok) return auth.response;
  const params = new URL(request.url).searchParams;
  const query = params.get("q") ?? "";
  if (query.length > 300) return Response.json({ error: "Search is too long." }, { status: 400 });
  const input = notesMediaSearch.input.safeParse({ query, from: params.get("from") ?? undefined, to: params.get("to") ?? undefined });
  if (!input.success) return Response.json({ error: input.error.issues.map((issue) => issue.message).join("; ") }, { status: 400 });
  return await notesMediaSearch.handler(input.data, {
    execute: async ({ query: value, ...dates }) => Response.json(await mediaOcrSearch(value, dates), { headers: { "Cache-Control": "no-store" } }),
  }) as Response;
}, "notes-media.search");
export const POST = withErrorHandler(async (request: Request) => {
  const auth = requireDashboardAuth(request);
  if (!auth.ok) return auth.response;
  return await notesMediaIndex.handler(notesMediaIndex.input.parse({}), {
    execute: async () => Response.json({ queued: await indexStoredMedia() }, { status: 202 }),
  }) as Response;
}, "notes-media.index");
