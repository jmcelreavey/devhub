"use client";

import { useState } from "react";
import type { PaseoUpdate } from "../../../core/src/lib/paseo/update";
import QRCode from "qrcode";
import { RotateCw, Smartphone } from "lucide-react";
import { useLive } from "@/lib/hooks/use-fetch";
import { SkeletonRows } from "@/components/ui/SkeletonRows";
import { FetchError } from "@/components/ui/FetchError";
import { useConfirm } from "@/components/shell/ConfirmDialog";
import { copyTextToClipboard } from "@/lib/clipboard";
import { ProviderError } from "@/components/agents/ProviderError";
import Link from "@/lib/navigation";
import { AgentCliUpdates } from "./AgentCliUpdates";
import { PaseoAgentDefaults } from "@/components/agents/PaseoAgentDefaults";

interface ProviderRow { id: string; label: string; ready: boolean; error?: string }
interface PaseoStatus {
  installed: boolean; running: boolean; version: string | null; web: string; relayEnabled: boolean;
  providers: ProviderRow[] | null; defaultProvider: string | null; authFailed: boolean; unitBinaryMissing?: string | null; restartPending?: boolean; error?: string;
  setupMessage?: string | null; setupDetail?: string | null; setupHref?: string | null; setupBlocked?: boolean;
}
async function post(body: Record<string, string>): Promise<Record<string, unknown>> {
  const response = await fetch("/api/paseo/managed", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Paseo did not respond.");
  return data;
}

/** Daemon health, default agent and phone access. */
export function PaseoConnection({ setup = false }: { setup?: boolean }) {
  const { data, error: loadError, mutate } = useLive<PaseoStatus>("/api/paseo/managed", {
    // The daemon can also restart independently of managed actions.
    refreshInterval: 15_000,
  });
  const { data: update, error: updateError, mutate: refreshUpdate } = useLive<PaseoUpdate>("/api/paseo/update", { /* Paseo releases change independently. */ refreshInterval: 60 * 60 * 1000 });
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState("");
  const [pairing, setPairing] = useState<{ url: string; qr: string }>();
  const confirm = useConfirm();

  async function act(action: string, extra: Record<string, string> = {}) {
    setBusy(action); setError("");
    try {
      const result = await post({ action, ...extra });
      if (action === "pair" && typeof result.url === "string") {
        setPairing({ url: result.url, qr: await QRCode.toDataURL(result.url, { margin: 1, width: 220 }) });
      }
      if (action === "unpair") setPairing(undefined);
      await Promise.all([mutate(), refreshUpdate()]);
    } catch (err) { setError(err instanceof Error ? err.message : "Paseo did not respond."); }
    finally { setBusy(undefined); }
  }

  /** Restart even when chats are active; the confirm names what stops. */
  async function forceRestart() {
    const ok = await confirm({
      title: "Force restart Paseo?",
      message: "Running agent chats stop immediately and their unfinished turns are lost. Chats, your password and settings are kept.",
      confirmLabel: "Force restart",
      variant: "danger",
    });
    if (ok) await act("force-restart");
  }

  const installable = !updateError && update?.canUpdate ? update.installable : undefined;
  const spinner = (action: string) => busy === action && <RotateCw size={14} className="animate-spin" />;
  if (!data && loadError) return <div className="max-w-xl p-6 mx-auto"><FetchError message={loadError.message} onRetry={() => void mutate()} /></div>;
  if (!data) return <div className="max-w-xl p-6 mx-auto"><SkeletonRows count={4} height={48} /></div>;

  return <div className={setup ? "space-y-4 mb-6" : "max-w-xl p-6 mx-auto space-y-5"}>
    <div>
      <h2 className="text-xl font-semibold">Paseo</h2>
      <p className="text-sm text-text-muted mt-2">Paseo runs your coding agents on this machine. {setup ? "Set it up here if you want agent chats, or skip it for now. An existing daemon is detected automatically." : "DevHub starts tasks in it and follows them to a result; the chats live in Paseo."}</p>
    </div>

    {loadError && <FetchError message={loadError.message} onRetry={() => void mutate()} />}
    <div className="card p-5 space-y-3">
      <div className="flex items-center gap-2">
        <span className={`tone-dot tone-dot--sm ${data.running ? "tone-dot--success" : "tone-dot--danger"}`} aria-hidden />
        <h3 className="font-medium">{data.running ? "Running" : data.installed ? "Stopped" : "Not set up"}</h3>
        {data.version && <span className="badge badge-muted">v{data.version}</span>}
        <span className="text-xs text-text-subtle ml-auto">{data.web}</span>
      </div>
      {data.authFailed && <p className="tone-panel tone-panel--warning text-sm">Paseo is already running, but DevHub could not connect. Enter its existing Agents password in <Link href="/setup" className="underline">Setup</Link>, then restart DevHub and retry. Reinstalling is not required.</p>}
      {data.unitBinaryMissing && <p className="tone-panel tone-panel--warning text-sm" role="alert">Paseo&apos;s service points at a Node runtime that no longer exists, so it will not start after a restart. Choose <strong>Reinstall</strong> to repair it; your password and chats are kept.</p>}
      {data.restartPending && <p className="tone-panel tone-panel--warning text-sm" role="status">Restart Paseo to apply the update. DevHub refreshed Paseo&apos;s service, but chats are running, so it was left alone. Force restart applies it now and stops those chats; your chats and password are kept.</p>}
      {!updateError && update?.latest && <p className="text-sm">Latest on npm: {update.latest}. {update.ageStatus === "too-new" ? "This release is less than 24 hours old and cannot be installed yet." : update.ageStatus === "unknown" ? "Its release age could not be verified." : update.available ? "It meets the 24-hour age check. Updating restarts Paseo; finish active chats first." : "No newer update meets the 24-hour age check."}</p>}
      {data.installed && !update && !updateError && <p className="text-sm text-text-muted">Checking latest on npm…</p>}
      {updateError && <p className="text-sm text-text-muted">Could not check for updates. Try again.</p>}
      {update?.error && <p className="text-sm text-text-muted">{update.error}</p>}
      <div className="flex gap-3 flex-wrap">
        {installable && <button type="button" className="btn btn-primary gap-2" disabled={Boolean(busy)} onClick={() => void act("update", { version: installable })}>{spinner("update")}Update to {installable}</button>}
        <button type="button" className={`btn ${data.installed ? "btn-ghost" : "btn-primary"} gap-2`} disabled={Boolean(busy) || Boolean(data.setupBlocked)} onClick={() => void act("setup")}>{spinner("setup")}{data.installed ? "Reinstall" : "Set up Paseo"}</button>
        {data.installed && <button type="button" className="btn btn-ghost gap-2" disabled={Boolean(busy)} onClick={() => void act("restart")}>{spinner("restart")}Restart</button>}
        {data.installed && <button type="button" className="btn btn-danger-ghost gap-2" disabled={Boolean(busy)} onClick={() => void forceRestart()} title="Restart even if chats are running">{spinner("force-restart")}Force restart</button>}
        {data.installed && <button type="button" className="btn btn-ghost gap-2" disabled={Boolean(busy)} onClick={() => void act("check-update")}>{spinner("check-update")}Check for updates</button>}
      </div>
      {!data.running && data.setupMessage ? (
        <div className="text-sm" role="status">
          <p>{data.setupMessage}</p>
          {data.setupHref ? <Link href={data.setupHref} className="btn btn-primary mt-3">Go to Setup → Tools</Link> : null}
          {data.setupDetail ? <details className="mt-3 text-xs text-text-muted"><summary>Developer detail</summary><p className="mt-1">{data.setupDetail}</p></details> : null}
        </div>
      ) : null}
      {(error || data.error) && <p className="tone-panel tone-panel--warning text-sm" role="alert">{error || data.error}</p>}
    </div>

    {update?.installed &&<p className="text-xs text-text-subtle">Updates are checked in Connection and hourly while it is open. The age check uses Safe-Chain 1.1.10&apos;s default, not a malware scan or custom policy. Your chats, providers and plugins are kept.</p>}

    {data.providers && <div className="card p-5 space-y-3">
      <h3 className="font-medium">Agents</h3>
      <ul className="space-y-1.5 text-sm">{data.providers.map((p) => <li key={p.id} className="flex items-start gap-2">
        <span className={`tone-dot tone-dot--sm mt-1.5 ${p.ready ? "tone-dot--success" : "tone-dot--warning"}`} aria-hidden />
        <div className="flex-1 min-w-0">{p.error ? <ProviderError provider={p.label} error={p.error} onRepaired={() => void mutate()} /> : p.label}</div>
      </li>)}</ul>
      <p className="text-xs text-text-subtle">Codex from the ChatGPT app follows the app&apos;s updates.</p>
    </div>}

    <PaseoAgentDefaults />

    <AgentCliUpdates />

    {data.installed && !setup && <div className="card p-5 space-y-3">
      <div className="flex items-center gap-2"><Smartphone size={16} /><h3 className="font-medium">Phone access</h3>{data.relayEnabled && <span className="badge badge-success">On</span>}</div>
      <p className="text-sm text-text-muted">Pairs the Paseo phone app through Paseo&apos;s relay. Traffic is end-to-end encrypted; the relay can&apos;t read it. Your code stays on this machine.</p>
      {pairing && <div className="flex gap-4 items-start">
        <img src={pairing.qr} alt="Pairing QR code" width={220} height={220} className="rounded bg-white" />
        <div className="text-sm space-y-2">
          <p>Scan with the Paseo app, or paste the link into it.</p>
          <p className="text-xs text-text-muted">Treat this like a password. Anyone with it can control your agents.</p>
          <button type="button" className="btn btn-ghost" onClick={() => void copyTextToClipboard(pairing.url).catch(() => setError("Could not copy the pairing link."))}>Copy pairing link</button>
        </div>
      </div>}
      <div className="flex gap-3">
        <button type="button" className="btn btn-primary gap-2" disabled={Boolean(busy) || !data.running} onClick={() => void act("pair")}>{spinner("pair")}{data.relayEnabled ? "Show pairing code" : "Pair a phone"}</button>
        {data.relayEnabled && <button type="button" className="btn btn-ghost gap-2" disabled={Boolean(busy)} onClick={() => void act("unpair")}>{spinner("unpair")}Turn off phone access</button>}
      </div>
    </div>}
  </div>;
}
