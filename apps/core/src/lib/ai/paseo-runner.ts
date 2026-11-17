import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { withPaseo } from "../paseo/client";
import { preferredPaseoModel } from "../paseo/managed";
import { defaultPaseoProvider, listPaseoProviders, thinkingOptionsForModel } from "../paseo/providers";
import { splitParameterizedModel } from "../paseo/launch";
import { paseoProjectId } from "../paseo/workspaces";
import { getRepoRoot } from "../content/dirs";
import { applyEffort } from "../../../../../packages/shared/ui-lib/ai/effort";
import { cliLimiter } from "./cli-limit";
import type { GenerateAiTextOptions } from "./generate";
import type { AiProviderId } from "./preference";

const LEGACY_PROVIDERS = {
  "cursor-cli": "cursor",
  "chatgpt-cli": "codex",
  "antigravity-cli": "antigravity",
  opencode: "opencode",
} as const;

/** Paseo owns binaries, authentication and wire formats; DevHub owns this bounded text request. */
export async function generateTextViaPaseo(provider: Exclude<AiProviderId, "api">, opts: GenerateAiTextOptions): Promise<string> {
  return cliLimiter.run(async () => {
    opts.abortSignal?.throwIfAborted();
    const rows = await listPaseoProviders();
    const selected = provider === "paseo" ? defaultPaseoProvider(rows) : LEGACY_PROVIDERS[provider];
    if (!selected || !rows.some((row) => row.id === selected && row.ready)) {
      throw new Error("No ready Paseo provider. Choose a provider under Agents → Connection, then retry.");
    }
    const model = opts.model?.trim() || preferredPaseoModel(selected);
    const applied = applyEffort({
      provider: selected, model, effort: opts.effort,
      availableModels: rows.find((row) => row.id === selected)?.models,
      thinkingOptions: thinkingOptionsForModel(rows, selected, model),
    });
    const parsed = splitParameterizedModel(applied.model ?? "");
    // Untrusted briefings must never inherit repository instructions or a writable checkout.
    const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "devhub-generation-"));
    try {
      return await withPaseo(async ({ api, daemon }) => {
        const { modes = [] } = await api.providers.listModes(selected, { cwd });
        const mode = modes.find((mode) => mode.id === "ask")
          ?? modes.find((mode) => mode.colorTier === "planning" || mode.id === "plan")
          ?? modes.find((mode) => mode.colorTier === "safe")
          ?? modes.find((mode) => mode.colorTier === "moderate");
        if (!mode) throw new Error(`${selected} has no permission-controlled mode for text generation. Choose another Paseo provider.`);
        const selection = `${selected}/${parsed.model || "default"}`;
        const { features = [] } = await api.providers.listFeatures({ provider: selection, modeId: mode.id, cwd });
        opts.abortSignal?.throwIfAborted();
        const projectId = await paseoProjectId({ api, daemon }, getRepoRoot());
        const workspace = await api.workspaces.create({ source: { kind: "directory", path: cwd, projectId } });
        try {
          opts.abortSignal?.throwIfAborted();
          const agent = await workspace.agents.create({
            title: opts.activity?.action || "DevHub text generation",
            config: {
              provider: selection,
              modeId: mode.id,
              thinkingOptionId: applied.thinkingOptionId ?? parsed.thinking,
              featureValues: {
                ...(features.some((feature) => feature.id === "auto_accept") ? { auto_accept: false } : {}),
                ...(parsed.fast !== undefined ? { fast: parsed.fast } : {}),
              },
              systemPrompt: ["Return only the requested text. Do not use tools, access files, run commands or ask questions.", opts.system].filter(Boolean).join("\n\n"),
              mcpServers: {},
            },
            labels: { source: "devhub-generation" },
          });
          const timeoutMs = opts.timeoutMs ?? 180_000;
          const idleController = new AbortController();
          const signal = AbortSignal.any([idleController.signal, ...(opts.abortSignal ? [opts.abortSignal] : []), AbortSignal.timeout(timeoutMs)]);
          let finished = false;
          let unsubscribe: (() => void) | undefined;
          let idleTimer: ReturnType<typeof setTimeout> | undefined;
          let abort: (() => void) | undefined;
          try {
            const subscription = agent.timeline.subscribe(({ event }) => {
              if (event.type === "error") {
                idleController.abort(new Error(event.error));
                return;
              }
              if (event.type === "timeline" && (event.item.type === "error" || (event.item.type === "notification" && event.item.level === "error"))) {
                idleController.abort(new Error(event.item.message));
                return;
              }
              if (event.type !== "timeline" || event.item.type !== "assistant_message") return;
              const delta = event.item.text;
              if (delta) {
                try { opts.onTextDelta?.(delta); }
                catch (error) { idleController.abort(error); }
              }
              if (idleTimer) clearTimeout(idleTimer);
            });
            unsubscribe = subscription;
            const run = async () => {
              await subscription.ready;
              signal.throwIfAborted();
              const images = (opts.images ?? []).map(({ dataUrl }) => {
                const match = /^data:(image\/[^;,]+);base64,([\s\S]+)$/.exec(dataUrl);
                if (!match) throw new Error("Paseo images must be base64 image data URLs.");
                return { mimeType: match[1], data: match[2] };
              });
              const budget = opts.maxOutputTokens ? `\n\nKeep the response under approximately ${opts.maxOutputTokens} tokens.` : "";
              await agent.send(opts.prompt + budget, images.length ? { images } : undefined);
              signal.throwIfAborted();
              const result = await agent.waitForFinish(timeoutMs);
              signal.throwIfAborted();
              if (result.status === "permission") throw new Error("Paseo requested tool permission during text generation. No permission was granted.");
              if (result.status !== "idle" || result.error || result.final?.lastError) throw new Error(result.error || result.final?.lastError || `Paseo generation ended with status: ${result.status}.`);
              const text = result.lastMessage?.trim();
              if (!text) throw new Error("Paseo returned an empty reply.");
              // Some ACP providers report transport failures as assistant text.
              if (/^Error: RetriableError:/.test(text)) throw new Error(text);
              finished = true;
              return text;
            };
            idleTimer = setTimeout(() => idleController.abort(new Error("Paseo generation produced no text before the idle timeout.")), opts.idleTimeoutMs ?? 90_000);
            signal.throwIfAborted();
            const interrupted = new Promise<never>((_, reject) => {
              abort = () => reject(signal.reason);
              signal.addEventListener("abort", abort, { once: true });
            });
            return await Promise.race([run(), interrupted]);
          } finally {
            if (abort) signal.removeEventListener("abort", abort);
            if (idleTimer) clearTimeout(idleTimer);
            unsubscribe?.();
            // Cancelling the RPC alone leaves the provider running in Paseo.
            if (!finished) await daemon.cancelAgent(agent.id).catch((error: unknown) => console.warn("[ai] Could not cancel Paseo generation:", error));
            await agent.archive().catch((error: unknown) => console.warn("[ai] Could not archive Paseo generation:", error));
          }
        } finally {
          await workspace.archive().then((result) => {
            if (result.error) throw new Error(result.error);
          }).catch((error: unknown) => console.warn("[ai] Could not archive Paseo generation workspace:", error));
        }
      });
    } finally {
      await fs.rm(cwd, { recursive: true, force: true });
    }
  }, opts.abortSignal);
}
