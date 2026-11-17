import { parseBody, requireDashboardAuth, withErrorHandler } from "../../../../lib/api-utils";
import { httpAction } from "../../../../lib/actions/http";
import { paseoPluginReads, paseoPluginWrites } from "../../../../../../../packages/shared/actions/paseo";
import { paseoPluginReadInput, paseoPluginWriteInput } from "../../../../../../../packages/shared/paseo-plugins";
import { readPaseoPlugins, writePaseoPlugin } from "../../../../lib/paseo/plugins";
import { decideManagement, MANAGEMENT_BLOCKED } from "../../../../lib/plugins/management-auth";

export const GET = withErrorHandler(async (request: Request) => {
  const auth = requireDashboardAuth(request); if (!auth.ok) return auth.response;
  const input = paseoPluginReadInput.safeParse({ view: "status", ...Object.fromEntries(new URL(request.url).searchParams) });
  if (!input.success) return Response.json({ error: "Choose a plugin view and valid search or workspace." }, { status: 400 });
  return httpAction(paseoPluginReads[input.data.view], {
    input: () => input.data, context: () => ({ execute: value => readPaseoPlugins(paseoPluginReadInput.parse(value)) }),
    response: body => Response.json(body, { headers: { "Cache-Control": "no-store" } }),
  })(request);
}, "paseo.plugins.read");

export const POST = withErrorHandler(async (request: Request) => {
  const auth = requireDashboardAuth(request); if (!auth.ok) return auth.response;
  const input = await parseBody(request, paseoPluginWriteInput);
  if (!input.ok) return input.response;
  if (["install", "enable", "disable"].includes(input.data.action)) {
    const management = decideManagement(request);
    if (!management.ok) return Response.json({ error: MANAGEMENT_BLOCKED }, { status: management.status });
  }
  return httpAction(paseoPluginWrites[input.data.action], {
    input: () => input.data, context: () => ({ execute: value => writePaseoPlugin(paseoPluginWriteInput.parse(value)) }),
    response: body => Response.json(body, { headers: { "Cache-Control": "no-store" } }),
  })(request);
}, "paseo.plugins.write");
