import { z } from "zod";
import { defineAction } from "./define.ts";

const profile = z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/);
const taskId = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);
export const nativePolicySchema = z.object({ version: z.literal(1), device: z.object({ kind: z.enum(["ios-simulator", "android-emulator"]), id: z.string().regex(/^[\w:-]{1,128}$/) }) }).strict();
export type NativePolicy = z.infer<typeof nativePolicySchema>;
export const batchRoleSchema = z.object({ provider: z.string().trim().min(1).max(64), model: z.string().trim().min(1).max(120), effort: z.string().trim().min(1).max(80) });
export const batchSelectionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("task"), id: taskId }),
  z.object({ kind: z.literal("jira"), id: z.string().regex(/^[A-Z][A-Z0-9_]*-\d+$/) }),
]);
export type BatchSelection = z.infer<typeof batchSelectionSchema>;
export const batchSettingsSchema = z.object({
  roles: z.object({ orchestrator: batchRoleSchema, implementer: batchRoleSchema, reviewer: batchRoleSchema }),
  /** Unset: one worker per distinct repository, 2 to 4 (see batchConcurrency). */
  concurrency: z.number().int().min(1).max(4).optional(),
  endpoint: z.enum(["ready-pr", "ready-for-pr"]).default("ready-pr"),
  openCursor: z.boolean().default(false),
  agentJudgement: z.boolean().default(true),
  pauseAfterPlan: z.boolean().default(false),
  pauseBeforePublication: z.boolean().default(false),
  localBuilds: z.boolean().default(true),
  outputFormat: z.enum(["notes", "webpage"]).optional(),
  context: z.string().trim().max(4000).optional(),
  defaultRepo: z.string().trim().max(200).optional(),
});
export type BatchSettings = z.infer<typeof batchSettingsSchema>;
export type BatchRole = z.infer<typeof batchRoleSchema>;
export const batchPrepareInput = z.object({ profile, depth: z.number().int().nonnegative().optional(), requestId: z.string().uuid(), selections: z.array(batchSelectionSchema).min(1).max(50), settings: batchSettingsSchema });
export const batchStartInput = z.object({ profile, depth: z.number().int().nonnegative().optional(), batchId: z.string().uuid(), revision: z.number().int().nonnegative(), confirm: z.literal(true), context: z.string().trim().max(4000).optional(), modes: z.array(z.object({ taskId, mode: z.enum(["plan-only", "implement"]), repo: z.string().trim().min(1).max(200).optional() })).max(50) });
export const batchReadInput = z.object({ profile, batchId: z.string().uuid().optional() });
export const batchControlInput = z.object({ profile, depth: z.number().int().nonnegative().optional(), batchId: z.string().uuid(), revision: z.number().int().nonnegative(), action: z.enum(["pause", "resume", "retry", "cancel", "approve-plan", "approve-publication", "refresh-jira", "map-jira", "refresh-source", "acknowledge-source"]), taskId: taskId.optional(), sourceRevision: z.string().optional(), briefRevision: z.string().optional(), jiraStage: z.enum(["kickoff", "publication"]).optional(), transitionId: z.string().trim().min(1).max(100).optional(), interruptOwned: z.boolean().default(false) });
export type BatchPrepareInput = z.infer<typeof batchPrepareInput>;
export type BatchStartInput = z.infer<typeof batchStartInput>;
export type BatchControlInput = z.infer<typeof batchControlInput>;

export interface BatchActionContext {
  execute: (operation: "prepare" | "start" | "read" | "control", input: unknown) => Promise<{ status: number; body: unknown }>;
}
function action<Schema extends z.ZodObject>(input: Schema, operation: "prepare" | "start" | "read" | "control", method: "POST" | "GET", description: string) {
  return defineAction<Schema, BatchActionContext, { status: number; body: unknown }>({ input,
    http: { method, path: operation === "read" ? "/api/work/orchestrations" : `/api/work/orchestrations/${operation}` },
    mcp: { name: `work_orchestrations_${operation}`, toolset: "work", description },
    handler: (value, context) => context.execute(operation, value),
  });
}
export const workOrchestrationsPrepare = action(batchPrepareInput, "prepare", "POST", "Prepare up to 50 Work tasks/Jira issues in the active profile. Resolves canonical tasks and full source context; never starts agents. Returns the concrete launch scope and blockers.");
export const workOrchestrationsStart = action(batchStartInput, "start", "POST", "Set each prepared item's mode/repository and review the returned exact scope before starting. A changed scope is saved without launch; call again at its returned revision with confirm=true after approval. Claims tasks atomically and uses immutable saved roles. Never merges, deploys or completes tasks. Retry the same batch after response loss.");
export const workOrchestrationsRead = action(batchReadInput, "read", "GET", "Read durable batches with canonical per-item phase, current step, active/queued/waiting state, bounded recent activity, source preview, runtime models, check/log references, independent review, PR/Jira receipts and gaps. The same read projection powers the live UI; no browser is required.");
export const workOrchestrationsControl = action(batchControlInput, "control", "POST", "Control a batch at its current profile/revision: pause/resume, retry one affected task, cancel, approve-plan/publication, refresh-source, acknowledge-source (exact sourceRevision and briefRevision), refresh-jira, or map-jira (taskId, jiraStage and transitionId). Read the returned source preview/mappings before acknowledgement/approval. Cancel interrupts only owned workers/checks when interruptOwned=true; pause stops new dispatch while existing work may finish. Never removes worktrees.");
