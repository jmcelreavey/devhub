"use client";

import { useState, type ReactNode } from "react";
import Link, { useRouter, useSearchParams } from "@/lib/navigation";
import { useLive } from "@/lib/hooks/use-fetch";
import { FetchError } from "@/components/ui/FetchError";
import { SkeletonRows } from "@/components/ui/SkeletonRows";
import { SimpleMarkdown } from "@/components/ui/SimpleMarkdown";
import { CopyButton } from "@/components/ui/CopyButton";
import { apiPost } from "@/lib/api-client";
import { shellQuote } from "../../../../packages/shared/ui-lib/shell-quote";
import { PASEO_PLUGINS, paseoPluginWriteInput, type PaseoPluginWrite, type PaseoAsks, type PaseoPluginStatuses, type WorkspaceTools } from "../../../../packages/shared/paseo-plugins";

function usePluginAction(refresh: () => Promise<unknown>) {
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  async function run(input: PaseoPluginWrite) {
    setBusy(true); setError("");
    try { const result = await apiPost<typeof paseoPluginWriteInput, { notified?: boolean }>("/api/paseo/plugins", paseoPluginWriteInput, input, { signal: AbortSignal.timeout(300_000) }); await refresh(); return result; }
    catch (error) { setError(error instanceof Error ? error.message : "Could not update the plugin."); }
    finally { setBusy(false); }
  }
  return { busy, error, run };
}

export default function PaseoTools() {
  const params = useSearchParams();
  const tool = params.get("tool") ?? "asks";
  return <div className="page-wrapper space-y-4">
    <nav className="flex gap-2 flex-wrap" aria-label="Agent tools">
      {[["asks", "Decisions"], ["workspace", "Tests, devices and services"], ["plugins", "Plugins"]].map(([id, title]) => <Link key={id} href={`/agents?view=tools&tool=${id}`} className={`btn ${tool === id ? "btn-primary" : "btn-ghost"}`} aria-current={tool === id ? "page" : undefined}>{title}</Link>)}
    </nav>
    {tool === "workspace" ? <WorkspacePanel /> : tool === "plugins" ? <PluginPanel /> : <DecisionPanel />}
  </div>;
}

function PluginPanel() {
  const { data, error, mutate } = useLive<PaseoPluginStatuses>("/api/paseo/plugins", { refreshInterval: 15_000 });
  const action = usePluginAction(mutate);
  return <>
    <div><h2 className="text-xl font-semibold">Paseo plugins</h2><p className="text-sm text-text-muted mt-1">The selected tools run in Paseo and appear in Chats. New agents get their added tools. Installed revisions stay pinned until you choose an update in Paseo.</p></div>
    {action.error && <p role="alert" className="text-sm text-danger">{action.error}</p>}
    {error ? <FetchError message={error.message} onRetry={() => void mutate()} /> : !data ? <SkeletonRows count={5} height={96} /> : <div className="grid md:grid-cols-2 gap-3">{PASEO_PLUGINS.map(plugin => {
      const status = data.plugins.find(item => item.id === plugin.id);
      const state = status?.status ?? "missing";
      const operation: PaseoPluginWrite = state === "missing" ? { action: "install", id: plugin.id } : state === "running" ? { action: "disable", id: plugin.id } : { action: "enable", id: plugin.id };
      return <section key={plugin.id} className="card p-4 space-y-2">
        <header className="flex gap-2 items-center"><h3 className="font-medium">{plugin.name}</h3><span className={`badge ml-auto ${state === "running" ? "badge-success" : state === "failed" ? "badge-danger" : "badge-muted"}`}>{state === "missing" ? "Not installed" : state}</span></header>
        <p className="text-sm text-text-muted">{plugin.description}</p>
        {status?.error && <p className="text-sm text-danger">{status.error}</p>}
        <div className="flex items-center gap-3 text-xs"><span className="text-text-subtle">{plugin.group}{status?.revision ? ` · ${status.revision.slice(0, 12)}` : ""}</span><button type="button" className="btn btn-ghost ml-auto" disabled={action.busy} onClick={() => void action.run(operation)}>{action.busy ? "Working…" : state === "missing" ? "Install reviewed version" : state === "running" ? "Disable" : "Enable"}</button></div>
      </section>;
    })}</div>}
    <p className="text-xs text-text-subtle">Device controls and public port sharing stay in the workspace panels in Chats. Allowing device tools and sharing a service are separate actions there.</p>
  </>;
}

function DecisionPanel() {
  const { data, error, mutate } = useLive<PaseoAsks>("/api/paseo/plugins?view=asks", { refreshInterval: 15_000 });
  const action = usePluginAction(mutate);
  const [replies, setReplies] = useState<Record<string, string>>({}), [notice, setNotice] = useState("");
  async function answer(input: Omit<Extract<PaseoPluginWrite, { action: "answer" }>, "action">) {
    const result = await action.run({ action: "answer", ...input });
    if (result) setNotice(result.notified ? "Answer sent to the agent." : "Saved. Paseo will deliver the answer when the agent is ready, if it is still available.");
  }
  return <>
    <div><h2 className="text-xl font-semibold">Agent decisions</h2><p className="text-sm text-text-muted mt-1">Questions and review requests stay here until resolved. Answers wait for a running turn to finish.</p></div>
    {action.error && <p role="alert" className="text-sm text-danger">{action.error}</p>}
    {notice && <p role="status" className="text-sm text-text-muted">{notice}</p>}
    {error ? <FetchError message={error.message} onRetry={() => void mutate()} /> : !data ? <SkeletonRows count={3} height={112} /> : !data.asks.length ? <div className="card p-6"><h3 className="font-medium">No open decisions</h3><p className="text-sm text-text-muted mt-1">New agents can record what they need with Asks. <Link href="/agents?view=tools&tool=plugins" className="text-accent">Check plugin status</Link></p></div> : data.asks.map(ask => {
      const key = `${ask.workspaceId}:${ask.id}`;
      const input = { workspaceId: ask.workspaceId, id: ask.id };
      return <section key={key} id={`ask-${ask.id}`} className="card p-5 space-y-3">
        <div><p className="text-xs text-text-subtle mb-1">{data.workspaceNames?.[ask.workspaceId] ?? "Workspace"} · {ask.kind}{ask.orphaned ? " · Agent unavailable" : ""}</p><h3 className="font-medium">{ask.title}</h3></div>
        {ask.body && <SimpleMarkdown text={ask.body} />}
        <div className="flex flex-wrap gap-2">
          {ask.actions.map(button => button.kind === "open" ? /^https?:\/\//i.test(button.url ?? "") ? <a key={button.id} className="btn btn-ghost" href={button.url} target="_blank" rel="noreferrer">{button.label} ↗</a> : null : <button key={button.id} type="button" disabled={action.busy || ask.orphaned} className={`btn ${button.recommended ? "btn-primary" : "btn-ghost"}`} onClick={() => void answer({ ...input, verb: "action", actionId: button.id })}>{button.label}</button>)}
          <Link href={`/agents?conversation=${encodeURIComponent(ask.ownerAgentId)}`} className="btn btn-ghost">Open conversation</Link>
          <button type="button" className="btn btn-ghost" disabled={action.busy} onClick={() => void answer({ ...input, verb: "done" })}>Mark done</button>
          <button type="button" className="btn btn-ghost" disabled={action.busy} onClick={() => void answer({ ...input, verb: "drop" })}>Dismiss</button>
        </div>
        {!ask.orphaned && <form className="flex gap-2" onSubmit={event => { event.preventDefault(); void answer({ ...input, verb: "reply", note: replies[key] }); }}>
          <input className="input flex-1 min-w-0" aria-label={`Reply to ${ask.title}`} maxLength={10_000} value={replies[key] ?? ""} onChange={event => setReplies(previous => ({ ...previous, [key]: event.target.value }))} placeholder="Reply to the agent…" />
          <button type="submit" className="btn btn-primary" disabled={action.busy || !replies[key]?.trim()}>Send reply</button>
        </form>}
      </section>;
    })}
  </>;
}

function Reading({ title, error, children }: { title: string; error?: string; children: ReactNode }) {
  return <section className="card p-5 space-y-3"><h3 className="font-medium">{title}</h3>{error ? <p role="status" className="text-sm text-text-muted">{error} <Link className="text-accent" href="/agents?view=tools&tool=plugins">Plugin status</Link></p> : children}</section>;
}

function Command({ value }: { value: string }) {
  return <div className="flex gap-2 items-start"><code className="text-xs break-all flex-1 bg-bg rounded p-2">{value}</code><CopyButton text={value} label="command" /></div>;
}

function WorkspacePanel() {
  const router = useRouter();
  const params = useSearchParams();
  const workspace = params.get("workspace");
  const { data, error, mutate } = useLive<WorkspaceTools>(`/api/paseo/plugins?view=workspace${workspace ? `&workspaceId=${encodeURIComponent(workspace)}` : ""}`, { refreshInterval: 5_000 });
  if (error) return <FetchError message={error.message} onRetry={() => void mutate()} />;
  if (!data) return <SkeletonRows count={4} height={112} />;
  const ports = data.selectedId ? data.ports.data?.workspaces[data.selectedId] ?? [] : [];
  const playwright = data.playwright.data, unit = data.unit.data;
  return <>
    <div className="flex gap-3 items-center flex-wrap"><h2 className="text-xl font-semibold">Workspace tools</h2><label className="ml-auto text-sm">Workspace <select className="input ml-2 max-w-full" value={data.selectedId ?? ""} onChange={event => { const url = new URL(window.location.href); url.searchParams.set("workspace", event.target.value); router.push(url.pathname + url.search, { scroll: false }); }}>{data.workspaces.map(workspace => <option key={workspace.id} value={workspace.id}>{workspace.name}</option>)}</select></label></div>
    {!data.workspaces.length && <p className="text-sm text-text-muted">Open a workspace in Chats to see its tests and services.</p>}
    <div className="grid lg:grid-cols-2 gap-4">
      <Reading title="Browser tests" error={data.playwright.error}>
        {playwright?.run ? <><p className="text-sm">{playwright.run.status} · {playwright.run.tests.length}/{playwright.run.total} tests started</p>{playwright.run.tests.filter(test => ["failed", "timedOut", "interrupted"].includes(test.status)).slice(0, 8).map(test => <div key={test.id} className="text-sm"><p className="text-danger">{test.title}</p>{test.error && <p className="text-xs text-text-muted whitespace-pre-wrap">{test.error.message.slice(0, 1200)}</p>}{test.attachments.length > 0 && <p className="text-xs text-text-subtle">Artifacts: {test.attachments.map(artifact => artifact.name).join(", ")}. Open Playwright Pulse in Chats to view them.</p>}</div>)}</> : <p className="text-sm text-text-muted">No monitored browser test run yet.</p>}
        {playwright && <><p className="text-xs text-text-subtle">Reporter: {playwright.reporter.state}. Run from the workspace after its usual setup. This selects reporters for this invocation.</p>{playwright.reporter.state === "current" && <Command value={`npx playwright test --reporter=${shellQuote(`list,${playwright.reporter.path}`)}`} />}</>}
      </Reading>
      <Reading title="Unit tests" error={data.unit.error}>
        {unit?.runs.length ? unit.runs.slice(0, 5).map(run => <p key={run.id} className="text-sm">{run.runner} · {run.status} · {run.completed}/{run.total} completed · {run.failed} failed</p>) : <p className="text-sm text-text-muted">No monitored unit test run yet.</p>}
        {unit?.notices.map(notice => <p key={notice} className="text-xs text-text-muted">{notice}</p>)}
        {unit?.helper && <><p className="text-xs text-text-subtle">Run after the project&apos;s usual setup. Change vitest to the installed runner; the helper preserves its exit code.</p><Command value={`node ${shellQuote(unit.helper)} run --project . --runner vitest -- run`} /></>}
      </Reading>
      <Reading title="Devices" error={data.devices.error}>
        {data.nativeLease && <p className="tone-panel tone-panel--warning-banner text-sm">DevHub has reserved {data.nativeLease.deviceId} for <Link className="text-accent" href={`/work?task=${encodeURIComponent(data.nativeLease.taskId)}`}>a native verification run</Link>. Keep that device assigned until the run finishes.</p>}
        {data.devices.data?.devices.length ? data.devices.data.devices.map(device => <div key={device.id} className="text-sm"><p>{device.name} <span className="text-text-muted">· {device.state}</span></p><p className="text-xs text-text-subtle">{device.detail} · {data.devices.data?.assignments.find(assignment => assignment.deviceId === device.id)?.workspaceName ?? "Unassigned"}{device.agentTools ? " · Agent tools allowed" : ""}</p></div>) : <p className="text-sm text-text-muted">No devices found.</p>}
        {data.devices.data && [data.devices.data.ios, data.devices.data.android].filter(platform => !platform.available).map((platform, index) => <p key={index} className="text-xs text-text-muted">{platform.reason}</p>)}
        <p className="text-xs text-text-subtle">Open Devices in Chats for the live view and controls. Device tool access is allowed per device.</p>
      </Reading>
      <Reading title="Services and preview ports" error={data.ports.error ?? data.ports.data?.error ?? undefined}>
        {ports.length ? ports.map(port => <div key={port.id} className="text-sm"><p>{port.name} <span className="text-text-muted">· :{port.port} · {port.source} · {port.protocol}</span></p><p className="text-xs text-text-subtle break-all">{port.detail}</p></div>) : <p className="text-sm text-text-muted">No listening services attributed to this workspace.</p>}
        <p className="text-xs text-text-subtle">Open Ports in Chats for preview links. Public sharing requires a separate action there.</p>
      </Reading>
    </div>
    <p className="text-xs text-text-subtle">Open these panels from the workspace&apos;s + menu or Command Centre in <Link href="/agents" className="text-accent">Chats</Link>. <Link href="/qa" className="text-accent">QA</Link> keeps the task&apos;s verification receipts.</p>
  </>;
}
