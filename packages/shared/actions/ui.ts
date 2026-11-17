import { z } from "zod";
import { defineAction } from "./define.ts";
import type { UiContextRead } from "../ui-lib/ui-context/snapshot.ts";

export const internalNavigationHref = z.string().trim().min(1).max(4_096)
  .refine((href) => href.startsWith("/") && !href.startsWith("//"), "Must be an internal DevHub path");
export const desktopNavigationInput = z.object({ href: internalNavigationHref, newTab: z.literal(true) });
export const uiOpenInput = z.object({
  href: z.string().trim().min(1).max(4_096)
    .refine((href) => href.startsWith("/") && !href.startsWith("//"), "Must be an internal DevHub path starting with /")
    .refine((href) => !href.startsWith("/api/"), "DevHub pages only — /api/ routes are not pages")
    .describe("Internal DevHub path to open, e.g. /notes/discovery/example or /work"),
  title: z.string().max(80).optional().describe("Unused today; reserved for a future tab-title override"),
}).meta({ additionalProperties: false });

export interface UiOpenContext {
  open: (href: string) => Promise<{ delivered: number; suppressed?: boolean; href: string }>;
}
export const uiOpen = defineAction<typeof uiOpenInput, UiOpenContext, { delivered: number; suppressed?: boolean; href: string }>({
  input: uiOpenInput,
  http: { reason: "Agent page-link resolution is narrower than the authenticated browser navigation channel; it does not grant browser navigation intent." },
  mcp: {
    name: "ui_open", toolset: "ui",
    description: "Resolve a DevHub page link for the user. Agent calls never change the selected page, chat or focus. Accepts internal hrefs such as /notes/<path>, /repos/<name>, /work, /agents, /skills, /search and /db?connection=<id from db_connections>. Return the resulting link with your answer.",
  },
  handler: ({ href }, context) => context.open(href),
});

interface DesktopNavigationContext {
  publish: (input: z.output<typeof desktopNavigationInput>) => unknown;
}
export const desktopNavigation = defineAction<typeof desktopNavigationInput, DesktopNavigationContext, unknown>({
  input: desktopNavigationInput,
  http: { method: "POST", path: "/api/desktop/navigation" },
  mcp: { reason: "The local browser navigation channel requires dashboard auth and browser intent. Agents use ui_open and receive a suppressed link." },
  handler: (input, context) => context.publish(input),
});

export const desktopNavigationStream = defineAction({
  input: z.object({}),
  http: { method: "GET", path: "/api/desktop/navigation" },
  mcp: { reason: "Authenticated SSE subscription for desktop clients; not an agent action." },
  handler: (_input, context: { subscribe: () => unknown }) => context.subscribe(),
});

const optionalName = z.string().trim().min(1).max(300).optional();

export const uiNoteRefInput = z.object({ path: z.string().trim().min(1).max(512), title: optionalName }).optional();
export const uiTaskRefInput = z.object({ id: z.string().trim().min(1).max(128).optional(), title: optionalName, ticket: z.string().trim().min(1).max(64).optional() }).optional();
export const uiPrRefInput = z.object({ repo: z.string().trim().min(1).max(200).optional(), number: z.number().int().positive().optional(), title: optionalName }).optional();
export const uiThreadRefInput = z.object({ id: z.string().trim().min(1).max(128), title: optionalName }).optional();

export const uiContextSnapshotInput = z.object({
  clientId: z.string().trim().min(1).max(128),
  windowId: z.string().trim().min(1).max(128).optional(),
  ts: z.number().int().positive(),
  route: z.string().trim().min(1).max(2_048),
  view: z.string().trim().min(1).max(128).optional(),
  title: z.string().trim().min(1).max(200).optional(),
  selected: z.object({
    note: uiNoteRefInput,
    task: uiTaskRefInput,
    pr: uiPrRefInput,
    thread: uiThreadRefInput,
  }).optional(),
  panels: z.array(z.string().trim().min(1).max(64)).max(20).optional(),
  selectedText: z.string().max(16_384).optional(),
  heading: z.string().trim().min(1).max(300).optional(),
  digest: z.string().max(32_768).optional(),
}).meta({ additionalProperties: false });

export const UI_CONTEXT_DETAIL = ["default", "full"] as const;
export const uiContextGetInput = z.object({
  detail: z.enum(UI_CONTEXT_DETAIL).optional().describe(
    'Use "full" for a longer visible-text digest. The default is a compact snapshot plus a 2–4KB digest. Selected text is always included and is not trimmed to fit the digest.',
  ),
}).meta({ additionalProperties: false });

export interface UiContextPublishContext {
  publish: (snapshot: z.output<typeof uiContextSnapshotInput>) => unknown;
}
export const uiContextPublish = defineAction<typeof uiContextSnapshotInput, UiContextPublishContext, unknown>({
  input: uiContextSnapshotInput,
  http: { method: "POST", path: "/api/desktop/ui-context" },
  mcp: { reason: "The UI client publishes its own context; agents read it with ui_context_get." },
  handler: (input, context) => context.publish(input),
});

export interface UiContextGetContext {
  read: (detail: "default" | "full") => UiContextRead | Promise<UiContextRead>;
}
export const uiContextGet = defineAction<typeof uiContextGetInput, UiContextGetContext, UiContextRead>({
  input: uiContextGetInput,
  http: { method: "GET", path: "/api/desktop/ui-context" },
  mcp: {
    name: "ui_context_get",
    toolset: "ui",
    description:
      "Read what the user is currently looking at in the DevHub UI: the view, selected task/PR/note, selected text, and a compact text digest of the visible page. Call this when the user says \"this\", \"here\", or \"these notes\". Use detail=\"full\" only when the default digest is not enough. Follow up with notes_* or prs_* using the returned paths and ids.",
  },
  handler: (input, context) => context.read(input.detail ?? "default"),
});

export const uiScreenshotInput = z.object({}).meta({ additionalProperties: false });
export type UiScreenshotSuccess = { mimeType: "image/jpeg" | "image/png"; data: string; width: number; height: number; bytes: number };
export type UiScreenshotFailure = { error: string; status: 409 };
export type UiScreenshotResult = UiScreenshotSuccess | UiScreenshotFailure;
export interface UiScreenshotContext {
  capture: () => Promise<UiScreenshotResult>;
}
export const uiScreenshot = defineAction<typeof uiScreenshotInput, UiScreenshotContext, UiScreenshotResult>({
  input: uiScreenshotInput,
  http: { method: "POST", path: "/api/desktop/screenshot" },
  mcp: {
    name: "ui_screenshot",
    toolset: "ui",
    description:
      "Capture the active DevHub window on demand and return a JPEG of what is on screen (about 1280px wide, under 300KB). Never called automatically. Use only when a visual look is needed; prefer ui_context_get for text context. Returns an error if no DevHub window is active.",
  },
  handler: (_input, context) => context.capture(),
});

export const uiScreenshotFulfillInput = z.object({
  requestId: z.string().trim().min(1).max(128),
  mimeType: z.enum(["image/jpeg", "image/png"]),
  data: z.string().min(1).max(560_000),
  width: z.number().int().positive().max(4_096),
  height: z.number().int().positive().max(4_096),
}).meta({ additionalProperties: false });

export type UiScreenshotFulfillResult = { ok: true } | { error: string; status: 409 };
export interface UiScreenshotFulfillContext {
  fulfill: (payload: z.output<typeof uiScreenshotFulfillInput>) => UiScreenshotFulfillResult;
}
export const uiScreenshotFulfill = defineAction<typeof uiScreenshotFulfillInput, UiScreenshotFulfillContext, UiScreenshotFulfillResult>({
  input: uiScreenshotFulfillInput,
  http: { method: "POST", path: "/api/desktop/screenshot-result" },
  mcp: { reason: "Only the DevHub window that was asked to capture may submit the image." },
  handler: (input, context) => context.fulfill(input),
});
