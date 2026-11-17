import { z } from "zod";
import { getStorage } from "../storage-server";
import { blocksToText } from "../../../../../packages/shared/markdown-convert";

const publicationDraftSchema = z.object({
  title: z.string().trim().min(1).max(240), body: z.string().trim().min(1).max(50000),
  commitMessage: z.string().trim().max(10000).regex(/^(feat|fix|docs|refactor|chore|test|perf|build|ci)(\([^\r\n]+\))?!?: [^\r\n]+(?:\r?\n\r?\n[\s\S]+)?$/)
    .refine((message) => message.split(/\r?\n/, 1)[0].length <= 240, "The conventional commit subject must be at most 240 characters."),
});

export const reviewReceiptSchema = z.object({
  kind: z.literal("batch-review"), batchId: z.string().uuid(), taskId: z.string(),
  fingerprint: z.string().min(1), verdict: z.enum(["pass", "changes-requested"]),
  findings: z.array(z.string().min(1).max(1000)).max(40),
  /** What the reviewer changed itself. Pass with fixes binds the review to the post-fix artifact. */
  fixed: z.array(z.string().min(1).max(1000)).max(40).default([]),
  publicationDraft: publicationDraftSchema.optional(),
}).refine((value) => value.verdict !== "pass" || value.findings.length === 0, "A passing review cannot have unresolved findings.");
export const decisionReceiptSchema = z.object({
  kind: z.literal("batch-decision"), batchId: z.string().uuid(), taskId: z.string(),
  key: z.string(), verdict: z.enum(["proceed", "wait"]), reason: z.string().min(1).max(2000),
  publicationDraft: publicationDraftSchema.optional(),
});
export function savedReceipt(notePath: string, startedAt?: number): unknown {
  const note = getStorage().read(notePath);
  if (!note || !Array.isArray(note.content)) throw new Error("The required saved receipt is missing.");
  if (startedAt && note.modified < startedAt) throw new Error("The saved receipt predates this worker. No previous verdict can replace its result.");
  const markdown = blocksToText(note.content);
  const json = markdown.match(/```(?:json)?\s*([\s\S]*?)```/)?.[1] ?? markdown;
  try { return JSON.parse(json.trim()); } catch { throw new Error("The saved receipt is malformed. No success has been inferred from the agent stopping."); }
}
export function requireHumanReview(notePath: string, startedAt: number) {
  const note = getStorage().read(notePath);
  if (!note || note.modified < startedAt || !Array.isArray(note.content)) throw new Error("Save the current human-readable review alongside its machine receipt.");
  const markdown = blocksToText(note.content);
  for (const heading of ["Standards", "Spec", "Links"]) {
    const section = markdown.split(new RegExp(`^## ${heading}\\s*$`, "m"))[1]?.split(/^## /m)[0]?.trim();
    if (!section) throw new Error(`The human-readable review needs a complete ## ${heading} section.`);
  }
}
