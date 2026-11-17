// Legacy ids remain valid for saved per-feature preferences; all agent execution uses Paseo.
export const AI_PROVIDER_IDS = ["paseo", "cursor-cli", "chatgpt-cli", "antigravity-cli", "opencode", "api"] as const;
export type AiProviderId = (typeof AI_PROVIDER_IDS)[number];
