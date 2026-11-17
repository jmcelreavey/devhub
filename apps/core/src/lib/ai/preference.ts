import type { AiProviderId } from "../../../../../packages/shared/ai/provider-id";
export { AI_PROVIDER_IDS } from "../../../../../packages/shared/ai/provider-id";
export type { AiProviderId } from "../../../../../packages/shared/ai/provider-id";

/**
 * Text generation follows the Paseo default unless HTTP API is selected.
 * Legacy ids remain usable for saved per-feature preferences, through Paseo.
 */

import { readDashboardEnvLocalFile, resolveEnvValue } from "../dashboard-env-local";
import { isNotesAiConfigured } from "../notes-ai/config";
import { listPaseoProviders } from "../paseo/providers";

/** Legacy settings accepted by the setup API. */
export type AgentLaunchCli = "cursor" | "chatgpt" | "antigravity" | "opencode";

export interface AiProviderAvailability {
  paseo: boolean;
  "cursor-cli": boolean;
  "chatgpt-cli": boolean;
  "antigravity-cli": boolean;
  opencode: boolean;
  api: boolean;
}

export interface ResolvedAiProvider {
  /** Ready provider, or null when nothing usable is installed/configured. */
  provider: AiProviderId | null;
  /** Explicit preference from env (null = auto). */
  configured: AiProviderId | null;
  availability: AiProviderAvailability;
  /** True when we could not use `configured` and fell back. */
  fallback: boolean;
  setupHint: string | null;
}

const FALLBACK_ORDER: AiProviderId[] = [
  "paseo",
  "api",
];

export function normalizeAiProvider(raw: string | undefined | null): AiProviderId | null {
  const v = raw?.trim().toLowerCase();
  if (!v) return null;
  if (v === "paseo") return "paseo";
  if (v === "cursor-cli" || v === "cursor") return "cursor-cli";
  if (v === "chatgpt-cli" || v === "chatgpt" || v === "codex") return "chatgpt-cli";
  if (v === "antigravity-cli" || v === "antigravity" || v === "agy") return "antigravity-cli";
  if (v === "opencode") return "opencode";
  if (v === "api" || v === "http" || v === "notes-ai") return "api";
  return null;
}

/** Map a provider id to the agent-launch CLI channel. */
export function toAgentLaunchCli(provider: AiProviderId): AgentLaunchCli {
  if (provider === "cursor-cli") return "cursor";
  if (provider === "chatgpt-cli") return "chatgpt";
  if (provider === "antigravity-cli") return "antigravity";
  return "opencode";
}

/** Existing global CLI choices migrate to the shared Paseo default on read. */
export function readConfiguredAiProvider(): AiProviderId | null {
  const { overrides } = readDashboardEnvLocalFile();
  const fromProvider = normalizeAiProvider(resolveEnvValue("DEVHUB_AI_PROVIDER", overrides));
  // Global CLI preferences now follow the same provider/model as coding agents.
  // Explicit per-call legacy ids still select their original provider via Paseo.
  return fromProvider === "api" ? "api" : "paseo";
}

export async function detectAiProviderAvailability(): Promise<AiProviderAvailability> {
  const providers = await listPaseoProviders().catch(() => []);
  const ready = (id: string) => providers.some((row) => row.id === id && row.ready);
  return {
    paseo: providers.some((row) => row.ready),
    "cursor-cli": ready("cursor"),
    "chatgpt-cli": ready("codex"),
    "antigravity-cli": ready("antigravity"),
    opencode: ready("opencode"),
    api: isNotesAiConfigured(),
  };
}

function setupHintFor(id: AiProviderId): string {
  return id === "api"
    ? "Set AI_API_KEY in apps/ui/.env.local (and optionally AI_BASE_URL / AI_MODEL), then pick HTTP API under Setup → AI Provider."
    : "Connect Paseo and choose a ready provider under Agents → Connection, then retry.";
}

/**
 * Resolve the provider to use right now.
 * Paseo supplies provider availability; DevHub never probes CLI installations.
 */
export async function resolveAiProvider(opts?: {
  prefer?: AiProviderId | null;
  /**
   * Default true. False means "this provider or nothing": no other provider is substituted when
   * the preferred one is missing, and with no preferred provider nothing is resolved.
   */
  fallback?: boolean;
}): Promise<ResolvedAiProvider> {
  const configured =
    opts?.prefer !== undefined ? opts.prefer : readConfiguredAiProvider();
  const availability = await detectAiProviderAvailability();

  const order: AiProviderId[] =
    opts?.fallback === false
      ? configured ? [configured] : []
      : configured
        ? [configured, ...FALLBACK_ORDER.filter((p) => p !== configured)]
        : FALLBACK_ORDER;

  for (const id of order) {
    if (!availability[id]) continue;
    const fallback = configured !== null && configured !== id;
    return {
      provider: id,
      configured,
      availability,
      fallback,
      setupHint: fallback && configured ? setupHintFor(configured) : null,
    };
  }

  return {
    provider: null,
    configured,
    availability,
    fallback: false,
    setupHint: configured
      ? setupHintFor(configured)
      : "Connect Paseo under Agents → Connection, or configure the HTTP API under Setup → AI Provider.",
  };
}

/** True when Paseo or the HTTP API is ready. */
export async function isAiConfigured(): Promise<boolean> {
  return (await resolveAiProvider()).provider !== null;
}

export function aiProviderLabel(id: AiProviderId): string {
  switch (id) {
    case "paseo":
      return "Paseo default";
    case "cursor-cli":
      return "Cursor CLI";
    case "chatgpt-cli":
      return "ChatGPT CLI";
    case "antigravity-cli":
      return "Antigravity CLI";
    case "opencode":
      return "OpenCode";
    case "api":
      return "HTTP API";
  }
}
