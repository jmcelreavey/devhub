import { z } from "zod";
import { withErrorHandler } from "../../../../lib/api-utils";
import { decideManagement } from "../../../../lib/plugins/management-auth";
import { setUpstreamSkillsEnabled } from "../../../../lib/skills/upstream-settings";
import { emitCoreEvent } from "../../../../domains/events/core-events";

export const PATCH = withErrorHandler(async (req: Request) => {
  const auth = decideManagement(req);
  if (!auth.ok) return Response.json({ error: "Change skill sources from DevHub on this computer." }, { status: auth.status });
  const { enabled } = z.object({ enabled: z.boolean() }).strict().parse(await req.json());
  const result = await setUpstreamSkillsEnabled(enabled);
  emitCoreEvent("skills");
  return Response.json(result);
}, "skills:upstream");
