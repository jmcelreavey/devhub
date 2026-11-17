"use client";

import { useState } from "react";
import { ModelSelect } from "@/components/agents/ProviderModelSelects";
import { EffortSelect } from "@/components/agents/EffortSelect";
import { FetchError } from "@/components/ui/FetchError";
import { SkeletonRows } from "@/components/ui/SkeletonRows";
import { useLive } from "@/lib/hooks/use-fetch";
import type { QaSettings } from "../../../core/src/lib/qa/schema";
import { postQa } from "../qa/api";
import styles from "./jev-routing.module.css";

interface RoutingPayload {
  settings: QaSettings;
  defaultModel: string;
  configured: { vision: boolean };
}

export function JevRouting() {
  const [open, setOpen] = useState(false);
  const { data, error, mutate } = useLive<RoutingPayload>(open ? "/api/qa?scope=settings" : null, { refreshInterval: 0 });
  const models = useLive<{ models: string[] }>(open ? "/api/qa?scope=models" : null, { refreshInterval: 300_000 });
  const [edits, setEdits] = useState<Partial<QaSettings>>({});
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState("");
  const [saved, setSaved] = useState(false);
  const settings = data ? { ...data.settings, ...edits } : undefined;
  const save = async () => {
    if (!settings) return;
    setSaving(true);
    setFailure("");
    setSaved(false);
    try {
      await postQa({ action: "settings", settings });
      await mutate();
      setEdits({});
      setSaved(true);
    } catch (error) {
      setFailure(error instanceof Error ? error.message : "Couldn't save QA routing.");
    } finally {
      setSaving(false);
    }
  };

  return <details className={styles.section} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>Model routing</summary>
    {open && (error && !data ? <FetchError message="Couldn't load QA routing." onRetry={() => void mutate()} /> : !settings ? <SkeletonRows count={3} height={48} /> : <div className={styles.form}>
      <p>DOM and desktop use Jev 1.13 text decisions. Canvas needs images. Low confidence or a failed action escalates to the selected vision model.</p>
      {(failure || error) && <p role="alert" className="tone-panel tone-panel--warning">{failure || "Couldn't refresh QA routing. Showing the last saved settings."}</p>}
      {models.error && <FetchError bare message="Couldn’t load vision models." onRetry={() => void models.mutate()} />}
      <ModelSelect label="Vision fallback model" value={settings.visionModel} models={models.data?.models ?? []} disabled={saving} defaultOption={data?.defaultModel ? "API default · " + data.defaultModel : "API default"} onChange={visionModel => { setEdits(previous => ({ ...previous, visionModel, visionEffort: "" })); setSaved(false); }} />
      <EffortSelect provider="api" model={settings.visionModel || data?.defaultModel || ""} value={settings.visionEffort} remember={false} disabled={saving} onChange={visionEffort => { setEdits(previous => ({ ...previous, visionEffort })); setSaved(false); }} />
      {!data?.configured.vision && <p role="status">Configure an HTTP AI provider in Setup to enable vision fallback.</p>}
      <label>Confidence threshold<select className="input" value={settings.minConfidence} disabled={saving} onChange={event => { setEdits(previous => ({ ...previous, minConfidence: Number(event.target.value) })); setSaved(false); }}>
        {[0.45, 0.65, 0.8, 0.9].map(value => <option key={value} value={value}>{Math.round(value * 100)}%</option>)}
      </select></label>
      <label className={styles.check}><input type="checkbox" checked={settings.experimentalImages} disabled={saving} onChange={event => { setEdits(previous => ({ ...previous, experimentalImages: event.target.checked })); setSaved(false); }} />Try Jev 1.14 images for canvas decisions</label>
      <p>Experimental and off by default. Sends canvas screenshots to TypeSafe before using the vision fallback. Assertions still decide every result.</p>
      <button type="button" className="btn btn-primary" disabled={saving || !Object.keys(edits).length} onClick={() => void save()}>{saving ? "Saving…" : "Save routing"}</button>
      {saved && <p role="status">QA routing saved.</p>}
    </div>)}
  </details>;
}
