"use client";

import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { RefreshCw, Smartphone } from "lucide-react";
import { FetchError, SkeletonRows } from "@/components";
import { CopyButton } from "@/components/ui/CopyButton";
import { useLive } from "@/lib/hooks/use-fetch";
import { useSecondTick } from "@/lib/tickers";

interface PhoneStatus {
  enabled: boolean;
  active: boolean;
  paired: boolean;
  manageable: boolean;
  mode?: "lan" | "tailscale";
  requirePairing?: boolean;
  origin?: string;
  tailscale?: { available: boolean; connected: boolean; ip?: string; error?: string };
  addresses?: Array<{ name: string; address: string }>;
  error?: string;
}
interface Pairing { url: string; code: string; expiresAt: number; qr: string }
interface InstallPrompt extends Event { prompt(): Promise<void>; userChoice: Promise<{ outcome: string }> }

export function PhoneAccessCard() {
  const status = useLive<PhoneStatus>("/api/status/mobile", { refreshInterval: 0 });
  const [pending, setPending] = useState<string>();
  const [pairing, setPairing] = useState<Pairing>();
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [install, setInstall] = useState<InstallPrompt>();
  const now = useSecondTick(Boolean(pairing));
  const expired = Boolean(pairing && now && now >= pairing.expiresAt);
  useEffect(() => {
    const ready = (event: Event) => { event.preventDefault(); setInstall(event as InstallPrompt); };
    const installed = () => setInstall(undefined);
    window.addEventListener("beforeinstallprompt", ready); window.addEventListener("appinstalled", installed);
    return () => { window.removeEventListener("beforeinstallprompt", ready); window.removeEventListener("appinstalled", installed); };
  }, []);

  async function request(action: string, extra?: { mode?: "lan" | "tailscale"; requirePairing?: boolean }) {
    const response = await fetch("/api/status/mobile", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, ...extra }) });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Couldn’t change phone access.");
    return result;
  }
  async function pair() {
    const result = await request("pair") as Omit<Pairing, "qr">;
    const qr = await QRCode.toDataURL(result.url, { width: 240, margin: 2 });
    setPairing({ ...result, qr });
  }
  async function act(action: "enable" | "enable-lan" | "disable" | "pair" | "revoke" | "require-pairing", requirePairing?: boolean) {
    setPending(action); setError(""); setMessage("");
    try {
      if (action === "pair") await pair();
      else {
        const extra = action === "enable-lan" ? { mode: "lan" as const } : action === "enable" ? { mode: "tailscale" as const } : action === "require-pairing" ? { requirePairing } : undefined;
        await request(action === "enable-lan" ? "enable" : action, extra);
        setPairing(undefined);
        if (action === "enable" || (action === "require-pairing" && requirePairing)) await pair();
        if (action === "revoke") setMessage("All phones unpaired. Create a new code to pair again.");
      }
      await status.mutate();
    } catch (failure) { setError(failure instanceof Error ? failure.message : "Couldn’t change phone access."); }
    finally { setPending(undefined); }
  }
  const data = status.data;
  return <section className="card min-w-0" aria-label="Phone access">
    <div className="card-header flex items-center justify-between gap-3"><span className="flex items-center gap-2"><Smartphone size={14} aria-hidden />Phone access</span><button type="button" className="btn btn-ghost text-xs" onClick={() => void status.mutate()} disabled={Boolean(pending)} aria-label="Refresh phone access"><RefreshCw size={12} aria-hidden />Refresh</button></div>
    <div className="card-body space-y-4">
      {status.error ? <FetchError message={status.error.message} onRetry={() => void status.mutate()} /> : null}
      {!data && status.isLoading ? <SkeletonRows count={3} /> : null}
      {error || data?.error ? <p role="alert" className="tone-panel tone-panel--warning text-sm">{error || data?.error}</p> : null}
      {message ? <p role="status" className="text-sm text-text-muted">{message}</p> : null}
      {data ? <>
        <p className="text-sm text-text-muted">{data.paired ? "This phone is paired with your Mac." : data.mode === "lan" || !data.enabled ? "Open DevHub on your home Wi-Fi, then add it to your phone’s home screen." : "Open DevHub over private HTTPS, then add it to your phone’s home screen."} {data.mode === "lan" ? "This address is only reachable on your home network, and it can change if your Mac gets a new Wi-Fi IP. Anyone on that Wi-Fi can use DevHub unless you turn on pairing. Your Mac must be awake with DevHub running." : data.mode === "tailscale" ? "The address stays the same when the dashboard port or your Mac’s IP changes. Your Mac must be awake with DevHub and Tailscale running; connect Tailscale on your phone too." : "Home Wi-Fi access is only reachable on this network and does not require a pairing code unless you turn that on. Tailscale access is visible to your org tailnet, so leave it off unless you need it."}</p>
        {data.origin ? <div className="flex min-w-0 items-center gap-2 rounded-lg border border-border p-3"><code className="min-w-0 flex-1 break-all text-xs">{data.origin}</code><CopyButton text={data.origin} label="phone address" /></div> : null}
        {!data.enabled ? <div className="space-y-3"><p className="text-sm text-text-muted">Enable a home Wi-Fi address and pair your phone with a code. Other devices on this network still need a pairing code to access your workspace.</p><button type="button" className="btn btn-primary" disabled={Boolean(pending) || !data.manageable} onClick={() => void act("enable-lan")}>{pending === "enable-lan" ? "Enabling…" : "Enable on home Wi-Fi"}</button><button type="button" className="btn btn-ghost" disabled={Boolean(pending) || !data.manageable || !data.tailscale?.connected} onClick={() => void act("enable")}>{pending === "enable" ? "Enabling…" : "Enable via Tailscale"}</button><p className="text-xs text-text-subtle">Tailscale phone access is reachable by anyone on your org tailnet who can open the address, so it stays off unless you choose it. {data.tailscale?.connected ? "" : data.tailscale?.error || ""}</p>{!data.manageable ? <p className="text-xs text-text-subtle">Restart this checkout to load phone access, or manage it from the DevHub app on your computer.</p> : null}</div> : null}
        {data.enabled && !data.paired ? <>
          {data.mode === "lan" ? <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={Boolean(data.requirePairing)} disabled={Boolean(pending) || !data.manageable} onChange={event => void act("require-pairing", event.target.checked)} /> <span>Require pairing on home Wi-Fi <span className="text-text-muted">Off by default, so anyone on this network can open DevHub. Turn this on if you want a pairing code again.</span></span></label> : null}
          {data.requirePairing !== false && data.active && pairing && !expired ? <div className="flex flex-col items-start gap-5 sm:flex-row sm:items-center">
            {/* The QR is generated locally; its one-use token expires after five minutes. */}
            <img src={pairing.qr} width={240} height={240} className="max-w-full rounded-lg bg-white" alt="Scan to pair your phone with DevHub" />
            <div className="min-w-0 space-y-3"><h3 className="text-sm font-medium">Scan with your phone’s camera</h3><p className="text-sm text-text-muted">Or open the address above and enter this code:</p><div className="flex items-center gap-2"><code className="text-2xl tracking-widest">{pairing.code.slice(0, 4)} {pairing.code.slice(4)}</code><CopyButton text={pairing.code} label="pairing code" /></div><p className="text-xs text-text-subtle">One use · expires {new Date(pairing.expiresAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</p><CopyButton text={pairing.url} label="pairing link" showLabel /></div>
          </div> : data.requirePairing !== false ? <p className="text-sm text-text-muted">{expired ? "That pairing code expired. Create a fresh one below." : data.active ? "Create a pairing code to open this workspace on your phone." : "Phone access is enabled but this DevHub instance hasn’t attached. Enable it again to reconnect."}</p> : null}
          <div className="flex flex-wrap gap-2">{data.requirePairing !== false ? <button type="button" className="btn btn-primary" disabled={Boolean(pending)} onClick={() => void act(data.active ? "pair" : data.mode === "lan" ? "enable-lan" : "enable")}>{pending ? "Working…" : data.active ? "Create pairing code" : "Reconnect phone access"}</button> : null}{data.requirePairing !== false ? <button type="button" className="btn btn-ghost" disabled={Boolean(pending)} onClick={() => void act("revoke")}>Unpair all phones</button> : null}<button type="button" className="btn btn-ghost" disabled={Boolean(pending)} onClick={() => void act("disable")}>Disable phone access</button></div>
        </> : null}
        <div className="space-y-2 border-t border-border pt-4"><h3 className="text-sm font-medium">Install on your phone</h3>{install ? <button type="button" className="btn btn-primary" onClick={() => void install.prompt().then(() => install.userChoice).then(() => setInstall(undefined)).catch(() => setError("Use your browser menu to install DevHub."))}>Install DevHub</button> : null}<p className="text-sm text-text-muted">On iPhone, open the address in Safari, then Share → Add to Home Screen. On Android, use Install app or Add to Home screen in your browser menu.{data.requirePairing !== false ? " If the installed app asks to pair again, enter a fresh code; you can keep the same installation." : ""}</p></div>
        {data.addresses?.length ? <details className="text-xs text-text-muted"><summary className="cursor-pointer">Home network addresses on this Mac</summary><p className="mt-3">Home Wi-Fi phone access binds only to these addresses, never to Tailscale.</p><ul className="mt-2 space-y-1">{data.addresses.map(item => <li key={item.name + item.address} className="flex items-center gap-2"><span>{item.name}</span><code>{item.address}</code><CopyButton text={item.address} label={`${item.name} IP address`} /></li>)}</ul></details> : null}
      </> : null}
    </div>
  </section>;
}
