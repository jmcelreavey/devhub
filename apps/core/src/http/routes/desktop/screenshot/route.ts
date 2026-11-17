import { requireDashboardAuth } from "../../../../lib/api-utils";
import { httpAction } from "../../../../lib/actions/http";
import { NoActiveWindowError, requestWindowScreenshot } from "../../../../lib/ui/screenshot-bridge";
import { SCREENSHOT_MAX_BYTES, SCREENSHOT_MAX_WIDTH } from "../../../../../../../packages/shared/ui-lib/ui-context/caps.ts";
import { uiScreenshot } from "../../../../../../../packages/shared/actions/ui";

function payloadBytes(data: string): number {
  const trimmed = data.replace(/\s+/g, "");
  const padding = trimmed.endsWith("==") ? 2 : trimmed.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((trimmed.length * 3) / 4) - padding);
}

type CaptureResult =
  | { mimeType: "image/jpeg" | "image/png"; data: string; width: number; height: number; bytes: number }
  | { error: string; status: 409 };

export const POST = httpAction(uiScreenshot, {
  authorize: (req) => {
    const auth = requireDashboardAuth(req);
    return auth.ok ? undefined : auth.response;
  },
  input: () => ({}),
  context: () => ({
    capture: async (): Promise<CaptureResult> => {
      try {
        const shot = await requestWindowScreenshot({
          maxWidth: SCREENSHOT_MAX_WIDTH,
          maxBytes: SCREENSHOT_MAX_BYTES,
        });
        return {
          mimeType: shot.mimeType,
          data: shot.data,
          width: shot.width,
          height: shot.height,
          bytes: payloadBytes(shot.data),
        };
      } catch (error) {
        if (error instanceof NoActiveWindowError) return { error: error.message, status: 409 };
        throw error;
      }
    },
  }),
  response: (result) =>
    "status" in result
      ? Response.json({ error: result.error }, { status: result.status })
      : Response.json(result),
});
