"use client";

import { useId, useState } from "react";
import { RotateCw } from "lucide-react";
import { mutate as mutateSWR } from "swr";
import Link from "@/lib/navigation";
import { useLive } from "@/lib/hooks/use-fetch";
import { FetchError } from "@/components/ui/FetchError";
import { SkeletonRows } from "@/components/ui/SkeletonRows";
import { ModelSelect, ProviderSelect } from "./ProviderModelSelects";

interface ProviderRow {
  id: string;
  label: string;
  ready: boolean;
  models: string[];
}

interface AgentDefaults {
  running: boolean;
  providers: ProviderRow[] | null;
  defaultProvider: string | null;
  defaultModels: Record<string, string>;
}

interface AgentChoice {
  provider: string;
  model: string;
}

export function PaseoAgentDefaults() {
  const titleId = useId();
  const { data, error: loadError, mutate } = useLive<AgentDefaults>("/api/paseo/managed", { refreshInterval: 0 });
  const [draft, setDraft] = useState<AgentChoice | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const ready = data?.providers?.filter((provider) => provider.ready) ?? [];
  const currentProvider = data?.defaultProvider ?? "";
  const choice = draft ?? { provider: currentProvider, model: data?.defaultModels?.[currentProvider] ?? "" };
  const selected = ready.find((provider) => provider.id === choice.provider);
  const models = selected?.models ?? [];
  const dirty = choice.provider !== currentProvider || choice.model !== (data?.defaultModels?.[choice.provider] ?? "");

  async function save() {
    setSaving(true);
    setError("");
    setSaved(false);
    try {
      const response = await fetch("/api/paseo/managed", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "default-provider", ...choice }),
      });
      const result = await response.json() as { error?: string };
      if (!response.ok) throw new Error(result.error ?? "Could not save agent defaults.");
      await Promise.all([mutate(), mutateSWR("/api/agent/connection")]);
      setDraft(null);
      setSaved(true);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not save agent defaults.");
    } finally {
      setSaving(false);
    }
  }

  return <section className="card p-5 space-y-3" aria-labelledby={titleId}>
    <h3 id={titleId} className="font-medium">Agents through Paseo</h3>
    <p className="text-sm text-text-muted">Choose from the providers and models available in Paseo. Background work uses these defaults unless a task or launch has its own choice.</p>
    {loadError ? <FetchError bare message={loadError.message} onRetry={() => void mutate()} /> : !data ? (
      <div aria-label="Loading agent defaults"><SkeletonRows count={2} height={40} /></div>
    ) : !ready.length ? (
      <p className="text-sm text-text-muted">{data.running ? "No agents are ready in Paseo." : "Connect Paseo to choose an agent and model."} <Link href="/agents?view=connection" className="text-accent underline">Check connection</Link></p>
    ) : <>
      <div className="grid gap-3 sm:grid-cols-2">
        <ProviderSelect label="Provider" value={choice.provider} disabled={saving}
          options={[
            ...(!selected ? [{ id: choice.provider, label: choice.provider || "Choose a provider", disabled: true }] : []),
            ...ready,
          ]}
          onChange={(provider) => {
            setDraft({ provider, model: data.defaultModels?.[provider] ?? "" });
            setSaved(false);
          }} />
        <ModelSelect label="Model" value={choice.model} models={models} disabled={saving || !selected} defaultOption="Provider default"
          onChange={(model) => {
            setDraft({ ...choice, model });
            setSaved(false);
          }} />
      </div>
      {!models.length && <p className="text-xs text-text-subtle">This provider hasn&apos;t reported a model list. Its own default will be used.</p>}
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className="btn btn-primary gap-2" disabled={saving || !dirty || !selected || Boolean(choice.model && !models.includes(choice.model))} onClick={() => void save()}>
          {saving && <RotateCw size={14} className="animate-spin" aria-hidden />}{saving ? "Saving…" : "Save agent defaults"}
        </button>
        {saved && <p className="text-xs text-success" role="status">Agent defaults saved.</p>}
      </div>
    </>}
    {error && <p className="tone-panel tone-panel--warning text-sm" role="alert">{error}</p>}
  </section>;
}
