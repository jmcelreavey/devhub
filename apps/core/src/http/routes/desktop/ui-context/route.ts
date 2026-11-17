import { isSameOriginStrict, requireDashboardAuth } from "../../../../lib/api-utils";
import { httpAction } from "../../../../lib/actions/http";
import { publishUiContext, readLatestUiContext } from "../../../../lib/ui/context-store";
import { uiContextGet, uiContextPublish, uiContextSnapshotInput } from "../../../../../../../packages/shared/actions/ui";
import type { z } from "zod";

function requireUiClient(req: Request): Response | undefined {
  const auth = requireDashboardAuth(req);
  if (!auth.ok) return auth.response;
  if (!isSameOriginStrict(req) || req.headers.get("x-devhub-client") === "mcp") {
    return Response.json({ error: "Publish UI context from this DevHub window." }, { status: 403 });
  }
  return undefined;
}

export const GET = httpAction(uiContextGet, {
  authorize: (req) => {
    const auth = requireDashboardAuth(req);
    return auth.ok ? undefined : auth.response;
  },
  input: (req) => {
    const detail = new URL(req.url).searchParams.get("detail");
    return detail ? { detail } : {};
  },
  context: () => ({ read: (detail: "default" | "full") => readLatestUiContext(detail) }),
  response: (result) => Response.json(result),
});

export const POST = httpAction(uiContextPublish, {
  authorize: requireUiClient,
  input: (req) => req.json(),
  context: () => ({
    publish: (snapshot: z.output<typeof uiContextSnapshotInput>) => {
      publishUiContext(snapshot);
      return { ok: true };
    },
  }),
  response: (result) => Response.json(result),
});
