import { z } from "zod";
import { httpAction } from "../actions/http";
import { requireDashboardAuth } from "../api-utils";
import type { ActionDefinition } from "../../../../../packages/shared/actions/define";
import type { BatchActionContext } from "../../../../../packages/shared/actions/orchestration-batches";
import { executeBatchAction } from "./service";
import { ensureTasksMigrated } from "../../domains/tasks/storage";
import { withTaskProfileRequest } from "../../domains/tasks/profile-request";
import { runAutoTick } from "../storyboard/auto-ticker";

export function batchHttp<Schema extends z.ZodObject>(action: ActionDefinition<Schema, BatchActionContext, { status: number; body: unknown }>) {
  return httpAction(action, {
    authorize: (req) => { const auth = requireDashboardAuth(req); return auth.ok ? undefined : auth.response; },
    input: (req) => req.method === "GET" ? Object.fromEntries(new URL(req.url).searchParams) : req.json(),
    context: (req) => ({ execute: async (operation, raw) => {
      const profile = (raw as { profile: string }).profile;
      return withTaskProfileRequest(profile, async () => {
        await ensureTasksMigrated();
        try {
          const result = await executeBatchAction(operation, raw, new URL(req.url).origin);
          if (operation !== "read" && operation !== "prepare") void runAutoTick();
          return result;
        } catch (error) { return { status: 409, body: { error: error instanceof Error ? error.message : "Batch action failed." } }; }
      });
    } }),
    response: (result) => Response.json(result.body, { status: result.status, headers: { "Cache-Control": "no-store" } }),
  });
}
