/**
 * Unified oneshot text generation — routes through the shared AI provider
 * preference (Paseo sessions or HTTP API via Vercel AI SDK).
 */

import { generateText, streamText } from "ai";
import { generateTextViaPaseo } from "./paseo-runner";
import { applyEffort } from "../../../../../packages/shared/ui-lib/ai/effort";
import { getNotesAiCallOptions, getNotesAiModel, type ReasoningEffort } from "./provider";
import { startGenerationActivity, type AiActivityOptions } from "./activity";
import {
  isAiConfigured,
  resolveAiProvider,
  type AiProviderId,
} from "./preference";

export interface GenerateAiTextOptions {
  activity?: AiActivityOptions;
  prompt: string;
  system?: string;
  maxOutputTokens?: number;
  /** Override preference for this call only. */
  prefer?: AiProviderId | null;
  /** False: use only `prefer`, never substitute another provider (default true). */
  fallback?: boolean;
  /** Model for this call only; blank keeps the provider's configured default. */
  model?: string;
  /**
   * HTTP API on OpenAI only: `reasoning.effort` for this call.
   * Wins over `AI_REASONING_EFFORT`. Blank falls through to that env, then `low` for `gpt-*-luna`.
   */
  reasoningEffort?: ReasoningEffort | null;
  /**
   * Effort picker value. Blank sends nothing.
   * OpenAI maps it onto reasoning effort; GLM onto the thinking switch; Paseo onto its session settings.
   */
  effort?: string | null;
  /** Paseo generation timeout override (ignored for API). */
  timeoutMs?: number;
  /** Paseo only — give up after this long with no reply text at all. */
  idleTimeoutMs?: number;
  /** Abort in-flight generation when the caller disconnects. */
  abortSignal?: AbortSignal;
  /** Source directory recorded in activity; text sessions use an isolated temporary workspace. */
  cwd?: string | null;
  /** Image data URLs, when supported by the selected model. */
  images?: { dataUrl: string }[];
  /**
   * Called with reply text from the HTTP API or Paseo timeline.
   */
  onTextDelta?: (delta: string) => void;
}

export interface GenerateAiTextResult {
  text: string;
  provider: AiProviderId;
  finishReason?: string;
}

/**
 * Generate text via the resolved provider.
 * Throws when no provider is available or the call fails hard.
 */
export async function generateAiText(
  opts: GenerateAiTextOptions,
): Promise<GenerateAiTextResult> {
  opts.abortSignal?.throwIfAborted();
  const resolved = await resolveAiProvider({ prefer: opts.prefer, fallback: opts.model?.trim() ? false : opts.fallback });
  if (!resolved.provider) {
    throw new Error(resolved.setupHint ?? "No AI provider available.");
  }

  return generateWithProvider(resolved.provider, opts);
}

async function generateWithProvider(
  provider: AiProviderId,
  opts: GenerateAiTextOptions,
): Promise<GenerateAiTextResult> {
  if (provider === "api") {
    const model = getNotesAiModel({ ...opts.activity, cwd: opts.cwd ?? opts.activity?.cwd }, opts.model);
    if (!model) {
      throw new Error("AI_API_KEY is not set.");
    }
    // A blank model field uses AI_MODEL; effort must follow that resolved model too.
    const applied = applyEffort({ provider, model: typeof model === "string" ? model : model.modelId, effort: opts.effort });
    const callOptions = { ...getNotesAiCallOptions(applied.model ?? opts.model, opts.reasoningEffort ?? (applied.reasoningEffort as ReasoningEffort | undefined), applied.glmThinking), abortSignal: opts.abortSignal };
    const images = (opts.images ?? []).filter((img) => img.dataUrl.startsWith("data:image/"));
    const tokenOpts =
      opts.maxOutputTokens !== undefined ? { maxOutputTokens: opts.maxOutputTokens } : {};
    if (opts.onTextDelta && images.length === 0) {
      const stream = streamText({
        model,
        ...(opts.system ? { system: opts.system } : {}),
        prompt: opts.prompt,
        ...tokenOpts,
        ...callOptions,
        // Errors are rethrown from fullStream below; without a handler the SDK also logs them.
        onError: () => {},
      });
      let text = "";
      for await (const part of stream.fullStream) {
        if (part.type === "text-delta") {
          text += part.text;
          opts.onTextDelta(part.text);
        } else if (part.type === "error") {
          throw part.error instanceof Error ? part.error : new Error(String(part.error));
        }
      }
      // An aborted stream just ends, so a cancelled run must not look like a short reply.
      opts.abortSignal?.throwIfAborted();
      return { text: text.trim(), provider, finishReason: await stream.finishReason };
    }
    const result =
      images.length > 0
        ? await generateText({
            model,
            ...(opts.system ? { system: opts.system } : {}),
            messages: [
              {
                role: "user" as const,
                content: [
                  { type: "text" as const, text: opts.prompt },
                  ...images.map((img) => ({ type: "image" as const, image: img.dataUrl })),
                ],
              },
            ],
            ...tokenOpts,
            ...callOptions,
          })
        : opts.system
          ? await generateText({
              model,
              system: opts.system,
              prompt: opts.prompt,
              ...tokenOpts,
              ...callOptions,
            })
          : await generateText({
              model,
              prompt: opts.prompt,
              ...tokenOpts,
              ...callOptions,
            });
    return {
      text: result.text.trim(),
      provider,
      finishReason: result.finishReason,
    };
  }

  const fullPrompt = opts.system
    ? `${opts.system}\n\n${opts.prompt}`
    : opts.prompt;
  const activity = startGenerationActivity({
    provider,
    prompt: fullPrompt,
    context: { ...opts.activity, cwd: opts.cwd ?? opts.activity?.cwd },
    signal: opts.abortSignal,
  });
  try {
    const text = await generateTextViaPaseo(provider, opts);
    activity.append(text);
    activity.succeed();
    return { text, provider };
  } catch (err) {
    activity.fail(err);
    throw err;
  }
}

/** Compact a generation failure for UI — keep the real reason, drop the wall of CLI noise. */
export function formatGenerateError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.replace(/\s+/g, " ").trim().slice(0, 500) || "Generation failed.";
}

/** Soft wrapper — returns null when unconfigured or on failure. */
export async function tryGenerateAiText(
  opts: GenerateAiTextOptions,
): Promise<GenerateAiTextResult | null> {
  if (!(await isAiConfigured())) return null;
  try {
    const result = await generateAiText(opts);
    if (!result.text) return null;
    return result;
  } catch {
    return null;
  }
}
