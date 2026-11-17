import { z } from "zod";
import { defineAction } from "./define.ts";
import type { ActionResult } from "./result.ts";

export const taskWebpageInput = z.object({
  requestId: z.string().uuid(),
  taskId: z.string().regex(/^[a-zA-Z0-9_-]{1,200}$/),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  title: z.string().trim().min(1).max(160),
  html: z.string().min(1).max(2_000_000).refine((html) => /^\s*<!doctype html[\s>]/i.test(html) && /<html[\s>]/i.test(html) && /<\/html>\s*$/i.test(html), "Provide a complete HTML document with a doctype"),
}).refine((input) => new TextEncoder().encode(input.html).byteLength <= 2_000_000, { path: ["html"], message: "The report exceeds the 2 MB limit" }).strict();
export type TaskWebpageInput = z.infer<typeof taskWebpageInput>;
export interface TaskWebpageResult { url: string; downloadUrl: string; opened: boolean; openError?: string }
export type TaskWebpagePublishResult = ActionResult<TaskWebpageResult>;
export interface TaskWebpageContext { publish: (input: TaskWebpageInput) => Promise<TaskWebpagePublishResult> }
export const taskWebpagePublish = defineAction<typeof taskWebpageInput, TaskWebpageContext, TaskWebpagePublishResult>({
  input: taskWebpageInput,
  http: { method: "POST", path: "/api/tasks/webpage" },
  mcp: { reason: "Agents publish the finished HTML over the task-scoped HTTP endpoint supplied in their launch instructions." },
  handler: (input, context) => context.publish(input),
});
