import { isSameOriginStrict, requireDashboardAuth } from "../../../../lib/api-utils";
import { httpAction } from "../../../../lib/actions/http";
import { fulfillWindowScreenshot } from "../../../../lib/ui/screenshot-bridge";
import { uiScreenshotFulfill, uiScreenshotFulfillInput } from "../../../../../../../packages/shared/actions/ui";
import type { z } from "zod";

export const POST = httpAction(uiScreenshotFulfill, {
  authorize: (req) => {
    const auth = requireDashboardAuth(req);
    if (!auth.ok) return auth.response;
    if (!isSameOriginStrict(req) || req.headers.get("x-devhub-client") === "mcp") {
      return Response.json({ error: "Submit screenshots from this DevHub window." }, { status: 403 });
    }
    return undefined;
  },
  input: (req) => req.json(),
  context: () => ({
    fulfill: (payload: z.output<typeof uiScreenshotFulfillInput>) => {
      if (!fulfillWindowScreenshot(payload)) return { error: "No matching screenshot request.", status: 409 as const };
      return { ok: true };
    },
  }),
  response: (result) =>
    "status" in result
      ? Response.json({ error: result.error }, { status: result.status })
      : Response.json(result),
});
