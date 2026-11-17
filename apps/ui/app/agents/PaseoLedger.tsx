"use client";

import { useState } from "react";
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp } from "lucide-react";
import Link from "@/lib/navigation";
import { useLive } from "@/lib/hooks/use-fetch";
import { FetchError } from "@/components/ui/FetchError";
import { SkeletonRows } from "@/components/ui/SkeletonRows";
import type { PaseoUsageEntry, PaseoUsageLedger } from "../../../../packages/shared/paseo-plugins";
import type { ProviderUsage } from "../../../core/src/lib/agent-usage/types";
import { localCalendarDateISO } from "../../../../packages/shared/ui-lib/local/calendar-date";

const count = (value: number | null) => value === null ? "Not reported" : value.toLocaleString();
const money = (value: number) => new Intl.NumberFormat(undefined, { style: "currency", currency: "USD", maximumFractionDigits: 2 }).format(value);
const turns = (value: number) => `${value.toLocaleString()} ${value === 1 ? "turn" : "turns"}`;

function shiftDay(day: string, amount: number): string {
  const date = new Date(`${day}T12:00:00`);
  date.setDate(date.getDate() + amount);
  return localCalendarDateISO(date);
}

function usageUrl(start: Date, end: Date): string {
  return `/api/paseo/plugins?${new URLSearchParams({ view: "usage", since: start.toISOString(), until: end.toISOString() })}`;
}

function tokenCount(agents: PaseoUsageEntry["agents"]): number | null {
  const parts = agents.flatMap(agent => [agent.summary.input, agent.summary.cached, agent.summary.cacheWrite, agent.summary.output]).filter((value): value is number => value != null);
  return parts.length ? parts.reduce((total, value) => total + value, 0) : null;
}

function Billing({ agents, providers }: { agents: PaseoUsageEntry["agents"]; providers?: ProviderUsage[] }) {
  const byProvider = new Map<string, typeof agents>();
  for (const agent of agents) {
    const key = agent.provider === "opencode" && agent.model?.startsWith("opencode-go/") ? "opencode-go" : agent.provider ?? "Unknown provider";
    byProvider.set(key, [...(byProvider.get(key) ?? []), agent]);
  }
  return <>{[...byProvider].map(([id, rows]) => {
    const provider = providers?.find(item => item.id === id);
    const mode = provider?.billingMode ?? (provider?.plan === "API key" ? "api" : provider?.meters.length ? "subscription" : undefined);
    const label = provider?.name ?? id;
    if (rows.every(row => row.summary.turns === 0 && row.active)) return <span key={id}>{label} · In progress</span>;
    if (mode === "subscription") return <span key={id}>{label} · Subscription</span>;
    if (mode !== "api") return <span key={id}>{label} · {providers ? "Billing type not reported" : "Checking billing…"}</span>;
    const known = rows.flatMap(row => row.summary.effectiveCostUsd === null ? [] : [row.summary.effectiveCostUsd]);
    const partial = known.length < rows.length || rows.some(row => row.summary.partialCostTurns > 0 || row.summary.unpricedTurns > 0);
    const estimated = rows.some(row => row.summary.estimatedTurns > 0);
    return <span key={id}>{label} · {known.length ? `${money(known.reduce((sum, value) => sum + value, 0))}${partial ? " partial estimate" : estimated ? " estimated" : " reported"}` : "API cost not reported"}</span>;
  })}</>;
}

function UsageRow({ entry, providers }: { entry: PaseoUsageEntry; providers?: ProviderUsage[] }) {
  const models = [...new Set(entry.agents.flatMap(agent => agent.model ? [agent.model] : []))];
  const turnCount = entry.agents.reduce((sum, agent) => sum + agent.summary.turns, 0);
  const tokens = tokenCount(entry.agents);
  const partial = entry.agents.some(agent => agent.summary.incompleteTurns > 0 || agent.summary.unmeasuredTurns > 0);
  const href = entry.taskId ? `/work?task=${encodeURIComponent(entry.taskId)}${entry.taskProfile ? `&taskProfile=${encodeURIComponent(entry.taskProfile)}` : ""}` : `/agents?conversation=${encodeURIComponent(entry.agents[0].agentId)}`;
  const closed = !entry.taskId && entry.agents.every(agent => agent.title === null && !agent.active);
  return <li className="border-t border-border py-3 flex flex-col sm:flex-row sm:items-start gap-2 sm:gap-4 text-sm">
    <div className="flex-1 min-w-0">
      {closed ? <span>{entry.title}</span> : <Link className="text-accent break-words" href={href}>{entry.title}</Link>}
      <p className="text-xs text-text-subtle mt-1">{turns(turnCount)}{entry.agents.length > 1 ? ` · ${entry.agents.length} conversations` : ""}{entry.agents.some(agent => agent.active) ? " · Active" : ""}</p>
      {models.length > 0 && <p className="text-xs text-text-subtle break-words">{models.join(", ")}</p>}
    </div>
    <div className="sm:text-right sm:max-w-[45%] text-text-muted tabular-nums space-y-1 flex flex-col">
      <Billing agents={entry.agents} providers={providers} />
      <span className="text-xs text-text-subtle">{tokens === null ? turnCount === 0 && entry.agents.some(agent => agent.active) ? "Usage appears when the turn finishes" : "Tokens not reported" : `${count(tokens)} tokens${partial ? " recorded (partial)" : ""}`}</span>
    </div>
  </li>;
}

function PeriodTotal({ label, data, error, onRetry, providers }: { label: string; data?: PaseoUsageLedger; error?: Error; onRetry: () => void; providers?: ProviderUsage[] }) {
  const agents = data?.entries.flatMap(entry => entry.agents) ?? [];
  const tokens = tokenCount(agents);
  return <div className="tone-panel tone-panel--muted p-3 space-y-1 min-w-0">
    <h4 className="text-xs text-text-subtle">{label}</h4>
    {error ? <FetchError message={error.message} onRetry={onRetry} bare /> : !data ? <SkeletonRows count={2} height={20} /> : <>
      <p className="font-medium tabular-nums">{turns(data.totals.turns)}{tokens !== null ? ` · ${count(tokens)} tokens` : ""}</p>
      <div className="text-xs text-text-muted flex flex-col gap-1 tabular-nums"><Billing agents={agents} providers={providers} /></div>
    </>}
  </div>;
}

export function PaseoLedgerPanel({ providers }: { providers?: ProviderUsage[] }) {
  const today = localCalendarDateISO();
  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  // The ledger is long and secondary to the provider cards, so it starts closed.
  const [open, setOpen] = useState(false);
  const day = selectedDay ?? today;
  const start = new Date(`${day}T00:00:00`);
  const end = new Date(`${shiftDay(day, 1)}T00:00:00`);
  const weekStart = new Date(start);
  weekStart.setDate(weekStart.getDate() - (weekStart.getDay() + 6) % 7);
  const weekEnd = new Date(weekStart);
  weekEnd.setDate(weekEnd.getDate() + 7);
  const weekLast = new Date(weekEnd);
  weekLast.setDate(weekLast.getDate() - 1);
  const shortDate = (date: Date) => date.toLocaleDateString(undefined, { day: "numeric", month: "short" });
  const dayLabel = day === today ? "Today" : day === shiftDay(today, -1) ? "Yesterday" : start.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric" });
  const weekLabel = `Week · ${shortDate(weekStart)} – ${shortDate(weekLast)}`;
  const { data, error, mutate } = useLive<PaseoUsageLedger>(usageUrl(start, end), { refreshInterval: 15_000 });
  const week = useLive<PaseoUsageLedger>(usageUrl(weekStart, weekEnd), { refreshInterval: 15_000 });
  const allowances = providers?.filter(provider => provider.billingMode !== "api" && provider.meters.length > 0) ?? [];
  const closed = data?.entries.filter(entry => !entry.taskId && entry.agents.every(agent => agent.title === null && !agent.active)) ?? [];
  const visible = data?.entries.filter(entry => !closed.includes(entry)) ?? [];
  const dayTokens = tokenCount(data?.entries.flatMap(entry => entry.agents) ?? []);
  const summary = !data || error ? null : `${dayLabel} · ${data.entries.length.toLocaleString()} ${data.entries.length === 1 ? "entry" : "entries"} · ${turns(data.totals.turns)}${dayTokens !== null ? ` · ${count(dayTokens)} tokens` : ""}`;
  return <section className="card p-5 space-y-3">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        <h3 className="font-medium">Usage by task</h3>
        <p className="text-xs text-text-muted mt-1">
          {open ? "Daily totals across linked conversations. Other chats use their conversation title." : summary ?? (error ? "Daily totals across linked conversations." : <span className="skeleton" style={{ display: "inline-block", width: 180, height: 12, borderRadius: 6 }} aria-hidden />)}
        </p>
      </div>
      <div className="flex items-center gap-1 flex-wrap ml-auto">
        {open && <>
          <div className="flex items-center gap-1" aria-label="Usage date navigation">
            <button type="button" className="btn btn-ghost" style={{ padding: 6 }} aria-label="Previous day" onClick={() => setSelectedDay(shiftDay(day, -1))}><ChevronLeft size={16} aria-hidden /></button>
            <input type="date" className="input text-sm" style={{ width: 145, minWidth: 0 }} aria-label="Usage date" max={today} value={day} onChange={event => { if (event.target.value && event.target.validity.valid) setSelectedDay(event.target.value); }} />
            <button type="button" className="btn btn-ghost" style={{ padding: 6 }} aria-label="Next day" disabled={day >= today} onClick={() => setSelectedDay(shiftDay(day, 1))}><ChevronRight size={16} aria-hidden /></button>
            <button type="button" className="btn btn-ghost" style={{ padding: "6px 8px", fontSize: 12 }} disabled={day === today} onClick={() => setSelectedDay(null)}>Today</button>
          </div>
        </>}
        <button type="button" className="btn btn-ghost gap-1" style={{ padding: "6px 8px", fontSize: 12 }} aria-expanded={open} aria-controls="usage-ledger-body" onClick={() => setOpen(!open)}>
          {open ? <ChevronUp size={14} aria-hidden /> : <ChevronDown size={14} aria-hidden />}
          {open ? "Hide details" : "Show details"}
        </button>
      </div>
    </div>
    {!open && error && <Link className="text-sm text-accent" href="/agents?view=tools&tool=plugins">Plugin status</Link>}
    {open && <div id="usage-ledger-body" className="space-y-3">
      <div className="grid sm:grid-cols-2 gap-3">
        <PeriodTotal label={dayLabel} data={data} error={error} onRetry={() => void mutate()} providers={providers} />
        <PeriodTotal label={weekLabel} data={week.data} error={week.error} onRetry={() => void week.mutate()} providers={providers} />
      </div>
      {allowances.length > 0 && <div className="space-y-2">
        <h4 className="text-xs text-text-subtle">Account allowances used</h4>
        {allowances.map(provider => <div key={provider.id} className="flex flex-wrap justify-between gap-x-4 gap-y-1 text-sm"><span>{provider.name}</span><span className="tabular-nums text-text-muted">{provider.meters.map(meter => `${Math.round(meter.percent)}% ${meter.label}`).join(" · ")}</span></div>)}
      </div>}
      <p className="text-xs text-text-subtle">Days use your local time; turns count on the day they finish. Allowances are current and account-wide; per-task percentages aren&apos;t reported. API costs use the current sign-in. Recorded tokens and partial estimates may be incomplete.</p>
      {error ? <Link className="text-sm text-accent" href="/agents?view=tools&tool=plugins">Plugin status</Link> : !data ? <SkeletonRows count={3} height={48} /> : <>
        <p className="text-xs text-text-subtle">{dayLabel} · {data.entries.length.toLocaleString()} entries</p>
        <ul aria-label="Usage by task and conversation">{visible.map(entry => <UsageRow key={entry.id} entry={entry} providers={providers} />)}</ul>
        {closed.length > 0 && <details className="text-sm"><summary className="cursor-pointer text-text-muted">{closed.length} closed conversations without titles</summary><ul aria-label="Closed conversation usage" className="mt-2">{closed.map(entry => <UsageRow key={entry.id} entry={entry} providers={providers} />)}</ul></details>}
        {!data.entries.length && <p className="text-sm text-text-muted">No usage recorded for this day.{day === today ? " Usage appears as agents finish their next turns." : ""}</p>}
      </>}
    </div>}
  </section>;
}
