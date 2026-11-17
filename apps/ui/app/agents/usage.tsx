"use client";

import { useLive } from "@/lib/hooks/use-fetch";
import { useState } from "react";
import { RefreshCw } from "lucide-react";
import { SkeletonRows } from "@/components/ui/SkeletonRows";
import { FetchError } from "@/components/ui/FetchError";
import { formatRelative } from "@/lib/utils";
import { CopyButton } from "@/components/ui/CopyButton";
import { InlineCodeText } from "@/components/ui/InlineCodeText";
import type { ProviderUsage, UsageBalance, UsageMeter, UsageSpend } from "../../../core/src/lib/agent-usage/types";
import { PaseoLedgerPanel } from "./PaseoLedger";

// Fresh provider cards are cached for five minutes; loading cards poll until they settle.
const REFRESH_MS = 5 * 60_000;

export default function Usage() {
  const { data, error, mutate } = useLive<{ providers: ProviderUsage[] }>("/api/agent-usage", {
    // Provider usage changes independently. Poll quickly while any card is still loading.
    refreshInterval: (latest?: { providers: ProviderUsage[] }) => latest?.providers.some((provider) => provider.status === "loading" || provider.refreshing) ? 400 : REFRESH_MS,
    dedupingInterval: 200,
  });
  const [retrying, setRetrying] = useState<string>();
  const [retryError, setRetryError] = useState("");
  async function retry(id: string) {
    if (retrying) return;
    setRetrying(id); setRetryError("");
    try {
      const response = await fetch(`/api/agent-usage?refresh=${encodeURIComponent(id)}`, { signal: AbortSignal.timeout(60_000) });
      if (!response.ok) throw new Error("Could not refresh usage. Try again.");
      await mutate(await response.json(), { revalidate: false });
    } catch { setRetryError("Could not refresh usage. Try again."); }
    finally { setRetrying(undefined); }
  }
  return <div className="max-w-3xl mx-auto p-6 space-y-4">
    <div className="flex items-start justify-between gap-4 flex-wrap">
      <div className="flex-1 min-w-48">
        <h2 className="text-xl font-semibold">AI usage</h2>
        <p className="text-sm text-text-muted mt-1">Subscriptions and API credits read from this machine&apos;s sign-ins and saved keys. Updates every five minutes. Providers you don&apos;t use need no setup.</p>
      </div>
      <button type="button" className="btn btn-ghost shrink-0" disabled={retrying !== undefined} aria-busy={retrying === "all"} onClick={() => void retry("all")}>
        <RefreshCw size={14} className={retrying === "all" ? "animate-spin" : undefined} aria-hidden />
        {retrying === "all" ? "Refreshing…" : "Refresh usage"}
      </button>
    </div>
    {retryError && <p role="alert" className="text-sm text-danger">{retryError}</p>}
    <PaseoLedgerPanel providers={data?.providers} />
    {error ? <FetchError message="Could not load usage." onRetry={() => void mutate()} /> : !data ? <SkeletonRows count={5} height={96} /> : data.providers.map((provider) => <ProviderCard key={provider.id} provider={provider} retry={() => void retry(provider.id)} busy={retrying !== undefined} />)}
  </div>;
}

function ProviderCard({ provider, retry, busy }: { provider: ProviderUsage; retry: () => void; busy: boolean }) {
  const loading = provider.status === "loading";
  const muted = provider.status !== "ok" && !loading;
  return <section className="card p-5 space-y-3" aria-label={`${provider.name} usage`}>
    <header className="flex items-center gap-2">
      <h3 className={muted ? "font-medium text-text-muted" : "font-medium"}>{provider.name}</h3>
      {provider.plan && <span className="badge badge-muted">{provider.plan}</span>}
      {loading && <span className="badge badge-muted ml-auto">Loading</span>}
      {provider.status === "error" && <span className="badge badge-danger ml-auto">Couldn&apos;t load</span>}
      {provider.status === "unavailable" && <span className="badge badge-muted ml-auto">Not available</span>}
    </header>
    {provider.meters.map((meter) => <Meter key={meter.label} meter={meter} />)}
    {(provider.balance || provider.spend.length > 0) && <dl className="grid grid-cols-2 gap-x-6 gap-y-2 text-sm">
      {provider.balance && <BalanceRow balance={provider.balance} />}
      {provider.spend.map((spend) => <SpendRow key={`${spend.source}:${spend.label}`} spend={spend} />)}
    </dl>}
    {loading ? <p className="text-sm text-text-muted">{provider.summary ?? "Loading usage…"}</p> : muted ? <UnavailableBody provider={provider} retry={retry} busy={busy} /> : provider.message && <p className="text-xs text-text-subtle"><InlineCodeText text={provider.message} /></p>}
    {provider.refreshedAt && <p className="text-xs text-text-subtle">
      Last refreshed <time dateTime={provider.refreshedAt} title={new Date(provider.refreshedAt).toLocaleString()}>{new Date(provider.refreshedAt).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit" })}</time>
      {provider.refreshing && " · Updating…"}
    </p>}
  </section>;
}

/** Headline, the one command to run, and the long explanation behind Details. */
function UnavailableBody({ provider, retry, busy }: { provider: ProviderUsage; retry: () => void; busy: boolean }) {
  const headline = provider.summary ?? provider.message ?? "Usage isn't available.";
  const hasDetails = Boolean((provider.message && provider.summary) || provider.reason);
  return <div className="space-y-2">
    <p className={provider.status === "error" ? "text-sm text-danger" : "text-sm"}>{headline}</p>
    {provider.command && <div className="flex items-center gap-2"><code className="px-2 py-1 rounded bg-bg text-xs">{provider.command}</code><CopyButton text={provider.command} label={provider.command} /></div>}
    <div className="flex items-center gap-3 flex-wrap">
      {provider.retryable !== false && <button type="button" className="btn btn-ghost" disabled={busy} onClick={retry}>Retry {provider.name} usage</button>}
      {hasDetails && <details className="text-xs text-text-muted flex-1 min-w-0">
        <summary className="cursor-pointer">Details</summary>
        <div className="mt-2 space-y-1.5">
          {provider.reason && <p><span className="text-text-subtle">Reason: </span>{provider.reason}</p>}
          {provider.message && provider.summary && <p><InlineCodeText text={provider.message} copyCommands={!provider.command} /></p>}
        </div>
      </details>}
    </div>
  </div>;
}

function meterTone(percent: number): string {
  if (percent >= 90) return "var(--danger)";
  if (percent >= 75) return "var(--warning)";
  return "var(--accent)";
}

function Meter({ meter }: { meter: UsageMeter }) {
  const percent = Math.min(100, Math.max(0, meter.percent));
  return <div>
    <div className="flex items-baseline justify-between text-sm mb-1">
      <span>{meter.label}</span>
      <span className="text-text-muted tabular-nums">{Math.round(meter.percent)}%{meter.resetsAt && <span className="text-text-subtle"> · resets {formatRelative(Date.parse(meter.resetsAt))}</span>}</span>
    </div>
    <div className="h-1.5 rounded-full overflow-hidden bg-bg" role="meter" aria-label={meter.label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(percent)}>
      <div key={percent} className="graphite-meter-fill h-full rounded-full" style={{ width: `${percent}%`, background: meterTone(meter.percent) }} />
    </div>
  </div>;
}

function formatMoney(amount: number, currency: string): string {
  return new Intl.NumberFormat(undefined, { style: "currency", currency }).format(amount);
}

function BalanceRow({ balance }: { balance: UsageBalance }) {
  return <div>
    <dt className="text-text-muted text-xs">{balance.label}</dt>
    <dd className="tabular-nums font-medium mt-0.5">{formatMoney(balance.amount, balance.currency)}</dd>
  </div>;
}

function SpendRow({ spend }: { spend: UsageSpend }) {
  return <div>
    <dt className="text-text-muted text-xs flex items-center gap-1.5">{spend.label}<span className={spend.source === "billed" ? "badge badge-success" : "badge badge-muted"}>{spend.source === "billed" ? "Billed" : "Estimate"}</span></dt>
    <dd className="tabular-nums font-medium mt-0.5">{formatMoney(spend.amount, spend.currency)}{spend.limit !== undefined && <span className="text-text-subtle font-normal"> of {formatMoney(spend.limit, spend.currency)}</span>}</dd>
  </div>;
}
