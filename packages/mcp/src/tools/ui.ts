import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { desktopNavigation, uiContextGet, uiOpen, uiScreenshot } from "../../../../packages/shared/actions/ui.ts";
import { formatUiContextText, type UiContextRead } from "../../../../packages/shared/ui-lib/ui-context/snapshot.ts";
import { registerAction } from "../actions/register.ts";
import type { Context } from "../context.ts";
import { DashboardHttpError, requestAction, withDashboardErrors, type DashboardToolResult } from "../dashboard-client.ts";

export function formatScreenshotText(shot: { width: number; height: number; mimeType: string; bytes: number }): string {
  const kb = Math.max(1, Math.round(shot.bytes / 1024));
  const kind = shot.mimeType === "image/png" ? "PNG" : "JPEG";
  return `DevHub window screenshot: ${shot.width}×${shot.height} ${kind}, ${kb} KB.`;
}

function screenshotErrorMessage(error: unknown): string | undefined {
  if (!(error instanceof DashboardHttpError) || error.status !== 409) return undefined;
  const payload = error.payload;
  if (payload && typeof payload === "object" && "error" in payload && typeof payload.error === "string" && payload.error.trim()) {
    return payload.error;
  }
  return "No DevHub window is active.";
}

export function registerUiTools(server: McpServer, ctx: Context): void {
  const { dashboard } = ctx;

  registerAction(server, uiOpen, {
    open: async (href) => ({ ...await requestAction<{ delivered: number; suppressed?: boolean }>(dashboard, desktopNavigation.http, { body: { href, newTab: true } }), href }),
  }, (r) => {
        const href = r.href;
        if (r.suppressed) return { content: [{ type: "text", text: `Ready: ${href}. Share this link with the user; agent work does not change their screen.` }] };
        if (r.delivered === 0) {
          return {
            content: [
              {
                type: "text",
                text: `No DevHub client is connected — ${href} was not opened. Open DevHub and ask again, or continue without showing the page.`,
              },
            ],
            isError: true,
          };
        }
        return { content: [{ type: "text", text: `Opened ${href} in a new DevHub workspace tab.` }] };
  }, (operation) => withDashboardErrors(async () => await operation() as DashboardToolResult));

  registerAction(server, uiContextGet, {
    read: (detail) => requestAction<UiContextRead>(dashboard, uiContextGet.http, { query: detail === "default" ? undefined : { detail } }),
  }, (result) => {
    const text = formatUiContextText(result);
    return { content: [{ type: "text", text }], isError: result.available === false };
  }, (operation) => withDashboardErrors(async () => await operation() as DashboardToolResult));

  registerAction(server, uiScreenshot, {
    capture: () => requestAction<{ mimeType: "image/jpeg" | "image/png"; data: string; width: number; height: number; bytes: number }>(
      dashboard,
      uiScreenshot.http,
      { body: {}, timeoutMs: 15_000 },
    ),
  }, (shot) => {
    if ("error" in shot) return { content: [{ type: "text", text: shot.error }], isError: true };
    return {
      content: [
        { type: "text", text: formatScreenshotText(shot) },
        { type: "image", data: shot.data, mimeType: shot.mimeType },
      ],
    };
  }, async (operation) => {
    try {
      return await operation();
    } catch (error) {
      const message = screenshotErrorMessage(error);
      if (message) return { content: [{ type: "text", text: message }], isError: true };
      return withDashboardErrors(async () => { throw error; });
    }
  });
}
