import { z } from "zod";

/** Reviewed revisions: installation never follows a moving branch or npm tag. */
export const PASEO_PLUGINS = [
  { id: "paseo-asks", name: "Asks", group: "Decisions", description: "Durable questions and decisions from agents.", source: "https://github.com/fullstackhouse/paseo-asks.git", ref: "617c145c65c2947da5819bcb1be31add5438cb94", registry: "fullstackhouse/asks" },
  { id: "transcript-search", name: "Transcript Search", group: "Search", description: "Search active and archived conversations.", source: "npm:paseo-transcript-search@1.0.0", registry: "tomgrin10/transcript-search" },
  { id: "playwright-pulse", name: "Playwright Pulse", group: "Tests", description: "Live browser tests, screenshots and traces.", source: "npm:@stevecastaneda/paseo-playwright-pulse@1.5.1", registry: "stevecastaneda/playwright-pulse" },
  { id: "unit-test-pulse", name: "Unit Test Pulse", group: "Tests", description: "Live unit tests, failures and logs.", source: "https://github.com/mbranicky/unit-test-pulse.git", ref: "7c1eee7a807ce6fc61b585f8d12c0cb20c6ec050", registry: "mbranicky/unit-test-pulse" },
  { id: "devices", name: "Devices", group: "Devices", description: "iOS and Android devices, live views and workspace ownership.", source: "https://github.com/ZedObaia/paseo-plugins.git:plugins/devices", ref: "bbb7ca1069e86ea83bb2a4b3148bc2710f79a37a", registry: "zedobaia/devices" },
  { id: "token-ledger", name: "TokenLedger", group: "Usage", description: "Persistent per-turn tokens, cache usage and cost estimates.", source: "npm:paseo-token-ledger@0.8.3", registry: "stv1024/token-ledger" },
  { id: "ports", name: "Ports", group: "Services", description: "Discover workspace processes, containers and preview ports.", source: "https://github.com/ZedObaia/paseo-plugins.git:plugins/ports", ref: "90c46606857a87dafa45be080357ec59662ffc5e", registry: "zedobaia/ports" },
  { id: "paseo-sidechat", name: "Side Chat", group: "Chat", description: "Ask a side question with /btw, /side or /fork.", source: "https://github.com/Moyf/paseo-sidechat.git", ref: "e1ce6025d864a4f7768ca45e40110971b1f65e57", registry: "moyf/sidechat" },
  { id: "paseo-doc-viewer", name: "PDF and Office viewer", group: "Chat", description: "Open local documents in the workspace file viewer.", source: "https://github.com/nkwib/paseo-doc-viewer.git", ref: "0f39c81883aef30711e0c5bce4fb2d41a544de0d", registry: "nkwib/doc-viewer" },
  { id: "image-markup", name: "Image markup", group: "Chat", description: "Draw feedback on images in the embedded chat.", source: "npm:paseo-image-markup@0.1.0", registry: "961853266hyt/image-markup" },
  { id: "annotations", name: "Annotations", group: "Chat", description: "Attach feedback to messages, files and diffs.", source: "https://github.com/neunzig-zehn/paseo-annotations.git", ref: "b921586b52cc2f937cf7814efc83d106310824fe", registry: "neunzig-zehn/annotations" },
] as const;

export const paseoPluginId = z.enum(PASEO_PLUGINS.map(plugin => plugin.id));
export const paseoPluginReadInput = z.discriminatedUnion("view", [
  z.object({ view: z.literal("status") }),
  z.object({ view: z.literal("asks") }),
  z.object({ view: z.literal("usage"), since: z.iso.datetime().optional(), until: z.iso.datetime().optional() })
    .refine(input => !input.until || !!input.since && Date.parse(input.since) < Date.parse(input.until), "Choose a valid usage period."),
  z.object({ view: z.literal("transcripts"), query: z.string().trim().min(1).max(500) }),
  z.object({ view: z.literal("workspace"), workspaceId: z.string().min(1).max(128).optional() }),
]);
export const paseoPluginWriteInput = z.discriminatedUnion("action", [
  z.object({ action: z.literal("install"), id: paseoPluginId }),
  z.object({ action: z.literal("enable"), id: paseoPluginId }),
  z.object({ action: z.literal("disable"), id: paseoPluginId }),
  z.object({ action: z.literal("answer"), workspaceId: z.string().min(1).max(128), id: z.string().min(1).max(128), verb: z.enum(["action", "done", "drop", "reply"]), actionId: z.string().max(128).optional(), note: z.string().trim().max(10_000).optional() })
    .refine(input => input.verb !== "reply" || !!input.note, "Write a reply first.")
    .refine(input => input.verb !== "action" || !!input.actionId, "Choose an action first."),
  z.object({ action: z.literal("restore"), agentId: z.string().uuid() }),
]);
export type PaseoPluginWrite = z.infer<typeof paseoPluginWriteInput>;

export const paseoAskSchema = z.object({
  id: z.string(), workspaceId: z.string(), ownerAgentId: z.string(), kind: z.string(), title: z.string(), body: z.string().optional(),
  status: z.enum(["open", "in_progress", "done", "dropped"]), createdAt: z.string(), updatedAt: z.string(), orphaned: z.boolean().optional(),
  actions: z.array(z.object({ id: z.string(), label: z.string(), kind: z.enum(["send", "resolve", "open"]), url: z.string().optional(), recommended: z.boolean().optional() })),
});
export const paseoAsksSchema = z.object({ asks: z.array(paseoAskSchema), workspaceNames: z.record(z.string(), z.string()).optional() });
export type PaseoAsk = z.infer<typeof paseoAskSchema>;
export type PaseoAsks = z.infer<typeof paseoAsksSchema>;

export interface PaseoPluginStatus {
  id: string;
  status: "running" | "failed" | "disabled" | "missing";
  error?: string;
  revision?: string;
}
export interface PaseoPluginStatuses { plugins: PaseoPluginStatus[] }

export const usageSummarySchema = z.object({
  turns: z.number(), input: z.number().nullable(), cached: z.number().nullable(), cacheWrite: z.number().nullable().optional(), output: z.number().nullable(),
  effectiveCostUsd: z.number().nullable(), estimatedTurns: z.number(), unpricedTurns: z.number(),
  unmeasuredTurns: z.number(), incompleteTurns: z.number(), partialCostTurns: z.number(),
});
export const paseoLedgerSchema = z.object({ totals: usageSummarySchema, groups: z.array(z.object({
  workspaceId: z.string().nullable(), workspaceName: z.string().nullable(), agents: z.array(z.object({
    agentId: z.string(), title: z.string().nullable(), provider: z.string().nullable(), model: z.string().nullable(), active: z.boolean(), summary: usageSummarySchema,
  })),
})) });
export type PaseoLedger = z.infer<typeof paseoLedgerSchema>;

export interface PaseoUsageEntry {
  id: string;
  taskId: string | null;
  taskProfile?: string;
  title: string;
  agents: PaseoLedger["groups"][number]["agents"];
}
export interface PaseoUsageLedger extends PaseoLedger {
  entries: PaseoUsageEntry[];
}

export interface TranscriptResults {
  results: Array<{ agentId: string; title: string; workspace: string; archived: boolean; snippets: Array<{ lineNumber: number; role: string; before: string; match: string; after: string }> }>;
  searchedAgents: number;
  truncated: boolean;
  fallback?: string;
}

export interface PluginReading<T> { data?: T; error?: string }
export interface WorkspaceTools {
  workspaces: Array<{ id: string; name: string; directory: string }>;
  selectedId: string | null;
  ports: PluginReading<{ workspaces: Record<string, Array<{ id: string; port: number; name: string; detail: string; source: string; protocol: string }>>; error: string | null }>;
  devices: PluginReading<{ devices: Array<{ id: string; name: string; detail: string; state: string; agentTools: boolean }>; assignments: Array<{ workspaceId: string; workspaceName: string; deviceId: string }>; ios: { available: boolean; reason: string }; android: { available: boolean; reason: string } }>;
  playwright: PluginReading<{ run: { id: string; status: string; total: number; tests: Array<{ id: string; title: string; status: string; error?: { message: string }; attachments: Array<{ name: string; path: string }> }> } | null; reporter: { path: string; state: string } }>;
  unit: PluginReading<{ runs: Array<{ id: string; status: string; total: number; completed: number; failed: number; runner: string }>; helper: string | null; notices: string[] }>;
  nativeLease: { taskId: string; deviceId: string; state: string } | null;
}
