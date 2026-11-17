import type { PaseoAgent } from "@getpaseo/client";
import { effortOptionsForModel } from "../../../../../packages/shared/ui-lib/ai/effort";

export function observedBatchRuntime(agent: PaseoAgent) {
  const provider = agent.runtimeInfo?.provider ?? agent.provider;
  const model = agent.runtimeInfo?.model ?? agent.model ?? "unknown";
  const effort = agent.effectiveThinkingOptionId ?? agent.runtimeInfo?.thinkingOptionId ??
    (effortOptionsForModel({ provider, model }) === null ? "none" : "unknown");
  return { provider, model, effort, verifiedAt: new Date().toISOString() };
}
