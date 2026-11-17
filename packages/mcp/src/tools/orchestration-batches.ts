import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Context } from "../context.ts";
import { registerAction } from "../actions/register.ts";
import { withDashboardErrors, type DashboardToolResult } from "../dashboard-client.ts";
import { workOrchestrationsPrepare, workOrchestrationsStart, workOrchestrationsRead, workOrchestrationsControl, type BatchActionContext } from "../../../shared/actions/orchestration-batches.ts";
import { callerDepth } from "./agents.ts";

export function registerBatchTools(server: McpServer, ctx: Context) {
  const context: BatchActionContext = { execute: async (operation, input) => {
    if (operation !== "read" && callerDepth() > 0) throw new Error("Nested batch mutation refused. The host owns batch scheduling and grants; workers may read progress only.");
    const ownedBatch = process.env.DEVHUB_BATCH_ID;
    const readInput = input as { batchId?: string } & Record<string, string>;
    if (operation === "read" && ownedBatch && readInput.batchId && readInput.batchId !== ownedBatch) throw new Error("This worker can read only its owned batch.");
    return {
    status: 200,
    body: operation === "read"
      ? await ctx.dashboard.get("/api/work/orchestrations", ownedBatch ? { ...readInput, batchId: ownedBatch } : readInput, 120_000)
      : await ctx.dashboard.post("/api/work/orchestrations/" + operation, { ...input as Record<string, unknown>, depth: callerDepth() }, 120_000),
    };
  } };
  const format = (result: { body: unknown }) => ({ content: [{ type: "text" as const, text: JSON.stringify(result.body) }] });
  const errors = (operation: () => Promise<unknown>) => withDashboardErrors(async () => await operation() as DashboardToolResult);
  registerAction(server, workOrchestrationsPrepare, context, format, errors);
  registerAction(server, workOrchestrationsStart, context, format, errors);
  registerAction(server, workOrchestrationsRead, context, format, errors);
  registerAction(server, workOrchestrationsControl, context, format, errors);
}
