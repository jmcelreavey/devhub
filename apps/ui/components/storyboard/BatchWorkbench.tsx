"use client";

import { TaskOutputChoice } from "../agents/TaskOutputChoice";
import { SourceContextPreview } from "./TaskSourceContext";
import { BatchProgress } from "./BatchLiveView";

import { createContext, useContext, useState, type ReactNode } from "react";
import Link, { useHistory, useSearchParams } from "@/lib/navigation";
import { openAgentHandoff, requestAgentRun } from "@/lib/agent-handoff";
import { openNoteHrefInPanel, wantsFullPage } from "@/lib/notes/open-in-panel";
import { useLive } from "@/lib/hooks/use-fetch";
import { ProviderSelect, ModelSelect } from "@/components/agents/ProviderModelSelects";
import { WorkingFolderField } from "@/components/agents/WorkingFolderField";
import type { BatchSelection, BatchSettings, BatchRole } from "@shared/actions/orchestration-batches";
import { batchConcurrency, batchJiraTransitionAllowed, defaultBatchJiraTransition, formatJiraTransitionChoice, type BatchView, type BatchMember } from "@shared/ui-lib/storyboard/batches";
import { batchSettingsSchema } from "@shared/actions/orchestration-batches";
import { useStoredState } from "@/lib/hooks/use-stored-state";
import { effortOptionsForModel } from "@shared/ui-lib/ai/effort";
import { X } from "lucide-react";
import { useConfirm } from "@/components/shell/ConfirmDialog";
import { formatRelative } from "@/lib/utils";
import type { Task } from "@shared/tasks/types";
import { randomUUID } from "@shared/random-uuid.ts";
import type { BatchRecoveryView } from "../../../core/src/lib/orchestration-batches/service";

const BATCH_STATE: Record<BatchView["state"], { label: string; badge: string }> = {
  prepared: { label: "Ready to start", badge: "badge-muted" },
  running: { label: "Auto enabled", badge: "badge-accent" },
  paused: { label: "Paused", badge: "badge-warning" },
  cancelled: { label: "Cancelled", badge: "badge-muted" },
  settled: { label: "Finished", badge: "badge-success" },
};
/** Saved-batch picker label: when, what and where it stands, instead of a raw timestamp and state id. */
export function batchLabel(batch: BatchView): string {
  const first = batch.members[0]?.title ?? "Empty batch";
  const name = first.length > 48 ? first.slice(0, 47) + "…" : first;
  return `${formatRelative(Date.parse(batch.createdAt))} · ${name}${batch.members.length > 1 ? ` +${batch.members.length - 1}` : ""} · ${BATCH_STATE[batch.state].label}`;
}

interface SelectionContext {
  profile: string; selecting: boolean; selected: BatchSelection[];
  setSelecting: (value: boolean) => void; toggle: (item: BatchSelection) => void;
  select: (items: BatchSelection[]) => void; clear: () => void;
  settings: BatchSettings; setSettings: (value: BatchSettings) => void; requestId: string;
}
const Selection = createContext<SelectionContext | null>(null);
const selectionKey = (item: BatchSelection) => item.kind + ":" + item.id;
export const useBatchSelection = () => useContext(Selection);
export function BatchSelectionProvider({ profile, children }: { profile: string; children: ReactNode }) {
  const [selecting, setSelecting] = useState(false);
  const [selected, saveSelected] = useState<BatchSelection[]>([]);
  const [settings, saveSettings] = useStoredState("devhub.batch.settings." + profile, defaultSettings, (raw) => { const value = batchSettingsSchema.safeParse(JSON.parse(raw)); return value.success ? value.data : undefined; }, JSON.stringify);
  const [requestId, setRequestId] = useStoredState("devhub.batch.request." + profile, randomUUID(), (raw) => /^[0-9a-f-]{36}$/.test(raw) ? raw : undefined, String);
  const setSelected = (items: BatchSelection[]) => { saveSelected(items); setRequestId(randomUUID()); };
  const select = (items: BatchSelection[]) => setSelected([...new Map([...selected, ...items].map((item) => [selectionKey(item), item])).values()].slice(0, 50));
  return <Selection.Provider value={{ profile, selecting, selected, setSelecting, select, settings, setSettings: (value) => { saveSettings(value); setRequestId(randomUUID()); }, requestId, clear: () => setSelected([]), toggle: (item) => setSelected(selected.some((value) => selectionKey(value) === selectionKey(item)) ? selected.filter((value) => selectionKey(value) !== selectionKey(item)) : selected.length < 50 ? [...selected, item] : selected) }}>{children}</Selection.Provider>;
}
export function BatchSelectionBar({ items, className = "my-3" }: { items: BatchSelection[]; /** Spacing when the bar stands alone; pass "" to sit inside another row. */ className?: string }) {
  const selection = useBatchSelection();
  // Nothing to pick and nothing picked: a lone Select button under an empty or failed list goes nowhere.
  if (!selection || !items.length && !selection.selected.length && !selection.selecting) return null;
  const visible = new Set(items.map(selectionKey));
  const hidden = selection.selected.filter((item) => !visible.has(selectionKey(item))).length;
  return <div className={`flex flex-wrap items-center gap-2 ${className}`} aria-label="Batch selection">
    <button type="button" className="btn btn-ghost" aria-pressed={selection.selecting} onClick={() => selection.setSelecting(!selection.selecting)}>{selection.selecting ? "Finish selecting" : "Select for batch"}</button>
    {selection.selecting && <button type="button" className="btn btn-ghost" disabled={!items.length} onClick={() => selection.select(items)}>Select all visible ({Math.min(items.length, 50)})</button>}
    {!!selection.selected.length && <span role="status">{selection.selected.length} selected{hidden ? ` · ${hidden} outside this view` : ""}{selection.selected.length === 50 ? " · limit reached" : ""}</span>}
    {!!selection.selected.length && <><Link className="btn btn-primary" href="/work?batch=new">Run batch ({selection.selected.length})</Link><button className="btn btn-ghost" onClick={selection.clear}>Clear</button></>}
  </div>;
}
export function BatchSelectBox({ item, label }: { item: BatchSelection; label: string }) {
  const selection = useBatchSelection();
  if (!selection) return null;
  const checked = selection.selected.some((value) => selectionKey(value) === selectionKey(item));
  if (!selection.selecting && !checked) return null;
  return <input type="checkbox" className="m-3 shrink-0" aria-label={"Select " + label} checked={checked} onChange={() => selection.toggle(item)} onPointerDown={(event) => event.stopPropagation()} />;
}
interface Provider { id: string; name: string; ready: boolean; models: string[]; thinking?: Record<string, Array<{ id: string; label: string }>> }
const defaultRole = (effort: string): BatchRole => ({ provider: "codex", model: "gpt-6.1-sol", effort });
const defaultSettings: BatchSettings = { roles: { orchestrator: defaultRole("high"), implementer: defaultRole("high"), reviewer: defaultRole("max") }, endpoint: "ready-pr", openCursor: false, agentJudgement: true, pauseAfterPlan: false, pauseBeforePublication: false, localBuilds: true, outputFormat: "notes" };
async function batchRequest(path: string, input: unknown): Promise<BatchRecoveryView> {
  const response = await fetch("/api/work/orchestrations/" + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input), signal: AbortSignal.timeout(180_000) });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? "Batch request failed.");
  return data as BatchRecoveryView;
}
function RolePicker({ label, value, providers, onChange }: { label: string; value: BatchRole; providers: Provider[]; onChange: (value: BatchRole) => void }) {
  const provider = providers.find((item) => item.id === value.provider);
  const options = effortOptionsForModel({ provider: value.provider, model: value.model, thinkingOptions: provider?.thinking?.[value.model], availableModels: provider?.models }) ?? [{ id: "none", label: "No effort control for this model" }];
  return <fieldset className="card card-body space-y-2 min-w-0"><legend className="font-medium px-1">{label}</legend>
    <ProviderSelect label="Provider" value={value.provider} options={providers.map((item) => ({ id: item.id, label: item.name, disabled: !item.ready }))} onChange={(provider) => onChange({ provider, model: "", effort: "" })} />
    <ModelSelect label="Model" value={value.model} models={provider?.models ?? []} defaultOption="Choose a live model" onChange={(model) => onChange({ ...value, model, effort: "" })} />
    <label className="text-sm block">Effort<select className="input mt-1 w-full" value={value.effort} onChange={(event) => onChange({ ...value, effort: event.target.value })}><option value="">Choose effort</option>{!options.some((item) => item.id === value.effort) && value.effort && <option value={value.effort} disabled>{value.effort} — unavailable</option>}{options.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label>
  </fieldset>;
}
function JiraMappings({ item, pending, update }: { item: BatchMember; pending: boolean; update: (action: string, stage?: string, transitionId?: string) => void }) {
  const [choices, setChoices] = useState<Record<string, string>>({});
  if (!item.jira) return null;
  return <details className="rounded-lg border border-border p-3"><summary className="cursor-pointer text-sm font-medium">Jira transition mappings</summary>
    <div className="mt-3 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-text-muted">Approve the destination status for each stage; an ended ticket stays in its current state.</p>
        <button type="button" className="btn btn-ghost text-xs" disabled={pending} onClick={() => update("refresh-jira")}>Refresh Jira choices</button>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        {(["kickoff", "publication"] as const).map((stage) => {
          const inferred = !item.jira![stage] && item.jira!.transitions ? defaultBatchJiraTransition(item.jira!.transitions, stage) : undefined;
          const savedChoice = item.jira![stage] ?? (inferred ? { id: inferred.id, to: inferred.to } : undefined);
          const selectedId = choices[stage] ?? savedChoice?.id ?? "";
          const unchanged = Boolean(savedChoice && selectedId === savedChoice.id && item.jira![stage]?.id === savedChoice.id);
          return <div key={stage} className="rounded-md border border-border bg-bg-elevated p-2.5 space-y-2">
            <label className="block text-xs font-medium text-text-secondary">
              {stage === "kickoff" ? "Implementation kickoff" : "Published PR"}
              <select className="input mt-1 w-full" value={selectedId} onChange={(event) => setChoices({ ...choices, [stage]: event.target.value })}>
                <option value="">Choose a live transition</option>
                {savedChoice && !item.jira!.transitions?.some((choice) => choice.id === savedChoice.id) && <option value={savedChoice.id} disabled>{savedChoice.to} (saved; currently unavailable)</option>}
                {item.jira!.transitions?.map((choice) => <option key={choice.id} value={choice.id} disabled={!batchJiraTransitionAllowed(choice)}>{formatJiraTransitionChoice(choice)}</option>)}
              </select>
            </label>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs text-text-muted">Saved: <strong className="font-medium text-text-secondary">{savedChoice?.to ?? "unresolved"}</strong></span>
              <button type="button" className="btn btn-ghost text-xs" disabled={pending || !selectedId || unchanged} onClick={() => update("map-jira", stage, selectedId)}>{unchanged ? "Saved" : "Save mapping"}</button>
            </div>
          </div>;
        })}
      </div>
    </div>
  </details>;
}
function formatMemberJiraSummary(item: BatchMember, mode: "implement" | "plan-only", endpoint: BatchSettings["endpoint"]): string {
  if (!item.jira) return "";
  if (mode === "plan-only") return ` · ${item.jira.key}: ${item.jira.status} (plan only — no Jira transitions)`;
  const kickoffTo = item.jira.kickoff?.to ?? (item.jira.transitions ? defaultBatchJiraTransition(item.jira.transitions, "kickoff")?.to : undefined) ?? "In Progress";
  const pubTo = item.jira.publication?.to ?? (item.jira.transitions ? defaultBatchJiraTransition(item.jira.transitions, "publication")?.to : undefined) ?? "Code Review";
  const stages: string[] = [item.jira.status];
  if (item.jira.status.trim().toLowerCase() !== kickoffTo.trim().toLowerCase()) stages.push(`${kickoffTo} at implementation`);
  if (endpoint === "ready-pr" && stages.at(-1)?.toLowerCase() !== pubTo.trim().toLowerCase()) stages.push(`${pubTo} after publication`);
  return stages.length === 1 ? ` · ${item.jira.key}: ${item.jira.status}` : ` · ${item.jira.key}: ${stages.join(" → ")}`;
}
export function BatchWorkbench({ children }: { children: (batch: BatchView, actions: (member: BatchMember) => ReactNode) => ReactNode }) {
  const selection = useBatchSelection()!;
  const confirm = useConfirm();
  const { settings, setSettings, requestId } = selection;
  const history = useHistory();
  const params = useSearchParams();
  const [batch, setBatch] = useState<BatchRecoveryView>();
  const [modes, setModes] = useState<Record<string, "implement" | "plan-only">>({});
  const [repos, setRepos] = useState<Record<string, string>>({});
  const [contextDraft, setContextDraft] = useState<string>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [interruptOwned, setInterruptOwned] = useState(false);
  const connection = useLive<{ connected: boolean; error?: string; agents: Provider[] }>(!batch ? "/api/agent/connection" : null, { refreshInterval: 15_000 });
  const saved = useLive<{ batches: BatchRecoveryView[] }>(selection.profile ? `/api/work/orchestrations?profile=${encodeURIComponent(selection.profile)}` : null, { refreshInterval: 5000, keepPreviousData: false });
  const current = batch ? saved.data?.batches.find((item) => item.id === batch.id) ?? batch : saved.data?.batches.find((item) => item.id === params.get("batch"));
  // Selections only carry ids; the task list (already cached by the Tasks tab) gives the draft readable names.
  const taskNames = useLive<{ tasks?: Task[] }>(!current && selection.selected.some((item) => item.kind === "task") ? "/api/tasks" : null, { refreshInterval: 0 });
  const pick = (source: "tasks" | "jira") => {
    selection.setSelecting(true);
    history.push(source === "tasks" ? "/work" : "/work?tab=jira", null);
  };
  const blockedReason = !selection.selected.length ? "Add at least one task or ticket to the scope." : connection.data && !connection.data.connected ? "Agents are offline, so there are no live models to run this." : "";
  const live = !!current && !["prepared", "settled", "cancelled"].includes(current.state);
  const openConversation = (item: BatchMember) => {
    if (!current) return;
    const worker = current.workers?.filter(worker => worker.taskId === item.taskId).sort((a, b) => b.updatedAt - a.updatedAt)[0];
    const decision = item.decisions?.findLast(decision => decision.verdict === "wait" && decision.reason === item.blocker);
    const runId = decision?.runId ?? worker?.id ?? item.actualRoles?.implementer?.runId;
    if (runId) { requestAgentRun(runId); return; }
    openAgentHandoff({
      title: "Open conversation", runTitle: item.title,
      prompt: "Help resolve this batch item's blocker and continue the work within its approved scope.",
      context: current.activity?.items[item.taskId]?.reason ?? item.blocker,
      cwd: item.artifact?.cwd ?? item.repo?.cwd, repoName: item.repo?.name, notePath: item.notePath,
      taskId: item.taskId, taskDate: item.date, provider: current.settings.roles.orchestrator.provider,
    });
  };
  const itemActions = (item: BatchMember, recovery = false) => {
    if (!current || !live || item.terminal) return null;
    const child = current.children[item.taskId];
    const retry = item.blocker || child?.auto?.waiting?.kind === "failure";
    const needsAttention = current.activity?.items[item.taskId]?.state === "waiting";
    const drift = current.briefDrift?.[item.taskId];
    const approvePlan = (current.settings.pauseAfterPlan || !current.settings.agentJudgement) && (!item.planApproved || current.activity?.items[item.taskId]?.waitingFor === "plan-approval") && child?.auto?.phase === "implement";
    const approvePublication = (current.settings.pauseBeforePublication || !current.settings.agentJudgement) && item.artifact && item.review?.verdict === "pass" && item.publicationApproved !== item.artifact.content;
    if (!retry && !needsAttention && !approvePlan && !approvePublication) return null;
    return <>
      {!recovery && <button type="button" className="btn btn-primary" onClick={() => openConversation(item)}>Open conversation</button>}
      {recovery && retry && (drift === "external" ? <button className="btn btn-ghost" disabled={pending} onClick={() => {
        const controls = document.getElementById("batch-item-controls");
        const source = document.getElementById("batch-item-source-" + item.taskId);
        if (controls instanceof HTMLDetailsElement) controls.open = true;
        if (source instanceof HTMLDetailsElement) { source.open = true; source.scrollIntoView({ block: "nearest" }); source.focus(); }
      }}>Review source and brief</button> : <button className="btn btn-ghost" disabled={pending} onClick={() => void control("retry", item.taskId)}>{drift === "plan-owned" ? "Acknowledge & retry" : "Try again"}</button>)}
      {approvePlan && <button className="btn btn-primary" disabled={pending} onClick={() => void control("approve-plan", item.taskId)}>Approve current plan</button>}
      {approvePublication && <button className="btn btn-primary" disabled={pending} onClick={() => void control("approve-publication", item.taskId)}>Approve publication</button>}
    </>;
  };
  async function cancelBatch() {
    if (!current) return;
    const ok = await confirm({ title: "Cancel this batch?", message: interruptOwned ? "No new work starts and this batch’s active workers are interrupted. Work already saved stays where it is." : "No new work starts. Active workers finish their current step. Work already saved stays where it is.", confirmLabel: "Cancel batch", cancelLabel: "Keep running", variant: "danger" });
    if (ok) void control("cancel");
  }
  const effectiveContext = current ? (contextDraft ?? current.settings.context ?? "") : (settings.context ?? "");
  const contextChanged = Boolean(current && contextDraft !== undefined && contextDraft.trim() !== (current.settings.context ?? "").trim());
  const changedScope = Boolean(contextChanged || current?.members.some((item) => (modes[item.taskId] ?? item.mode) !== item.mode || (repos[item.taskId] && ![item.repo?.name.toLowerCase(), item.repo?.destination.toLowerCase(), item.repo?.cwd.toLowerCase()].includes(repos[item.taskId].toLowerCase()))));
  const unresolvedRepoCount = current?.members.filter((item) => !item.repo && !repos[item.taskId]).length ?? 0;
  async function perform(work: () => Promise<BatchRecoveryView>) {
    setPending(true); setError("");
    try { const result = await work(); setBatch(result); history.replace(`/work?batch=${result.id}`, null); await saved.mutate(); } catch (error) { setError(error instanceof Error ? error.message : "Batch request failed."); } finally { setPending(false); }
  }
  const buildStartModes = (repoOverrides?: Record<string, string>, modeOverrides?: Record<string, "implement" | "plan-only">) => {
    if (!current) return [];
    const mergedRepos = { ...repos, ...repoOverrides };
    const mergedModes = { ...modes, ...modeOverrides };
    return current.members.map((item) => ({
      taskId: item.taskId,
      mode: mergedModes[item.taskId] ?? item.mode,
      ...(mergedRepos[item.taskId] ? { repo: mergedRepos[item.taskId] } : {}),
    }));
  };
  const applyScopeUpdate = (repoOverrides?: Record<string, string>, modeOverrides?: Record<string, "implement" | "plan-only">) => {
    if (!current || current.state !== "prepared") return;
    void perform(() => batchRequest("start", {
      profile: selection.profile,
      batchId: current.id,
      revision: current.revision,
      confirm: true,
      ...(contextDraft !== undefined ? { context: contextDraft } : {}),
      modes: buildStartModes(repoOverrides, modeOverrides),
    }));
  };
  const control = (action: string, taskId?: string, jiraStage?: string, transitionId?: string) => current && perform(() => batchRequest("control", { profile: selection.profile, batchId: current.id, revision: current.revision, action, taskId, jiraStage, transitionId, interruptOwned }));
  if (!current && params.get("batch") && params.get("batch") !== "new") return <p role={saved.error ? "alert" : "status"} className="text-sm text-text-muted">{saved.error ? "Couldn't load this batch." : saved.data ? "This batch isn't available in the active profile." : "Loading batch…"} <button className="btn btn-ghost" onClick={() => void saved.mutate()}>Refresh</button></p>;
  return <section className="card card-body my-4 space-y-4" aria-label="Work orchestration">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        <h2 className="font-medium">{current ? "Batch" : "New batch"}</h2>
        <p className="text-sm text-text-muted">Run several tasks through plan, build, review and PR on one approval.</p>
      </div>
      <div className="flex flex-wrap items-center gap-2 min-w-0 max-w-full">
        {current && <button className="btn btn-ghost" type="button" onClick={() => { setContextDraft(undefined); setBatch(undefined); history.replace("/work?batch=new", null); }}>New batch{selection.selected.length ? ` (${selection.selected.length})` : ""}</button>}
      </div>
    </div>
    <>
      {saved.error && <p role="alert">Couldn’t load saved batches. <button className="btn btn-ghost" onClick={() => void saved.mutate()}>Retry</button></p>}
      {error && <p role="alert" className="tone-panel tone-panel--warning">{error} Retrying is safe: it reuses the same batch.</p>}
      {!current ? <>
        <section className="batch-step" aria-labelledby="batch-step-scope">
          <h3 id="batch-step-scope" className="batch-step-title"><span>1</span>Scope<span className="text-xs font-normal text-text-muted">{selection.selected.length} of 50</span></h3>
          {selection.selected.length ? <>
            <ul className="batch-chips" aria-label="Selected work">{selection.selected.map((item) => {
              const name = item.kind === "jira" ? item.id : taskNames.data?.tasks?.find((task) => task.id === item.id)?.text ?? "Task";
              return <li key={item.kind + ":" + item.id}><span title={name}>{name}</span><button type="button" aria-label={"Remove " + name} onClick={() => selection.toggle(item)}><X size={12} aria-hidden /></button></li>;
            })}</ul>
            <div className="flex flex-wrap gap-2"><button type="button" className="btn btn-ghost text-xs" onClick={() => pick("tasks")}>Add tasks</button><button type="button" className="btn btn-ghost text-xs" onClick={() => pick("jira")}>Add Jira tickets</button><button type="button" className="btn btn-ghost text-xs" onClick={selection.clear}>Clear</button></div>
          </> : <>
            <p className="text-sm text-text-muted">Nothing selected yet. Tick the tasks or Jira tickets you want to run, then come back here.</p>
            <div className="flex flex-wrap gap-2"><button type="button" className="btn btn-primary" onClick={() => pick("tasks")}>Pick tasks</button><button type="button" className="btn btn-ghost" onClick={() => pick("jira")}>Pick Jira tickets</button></div>
          </>}
        </section>
        <section className="batch-step" aria-labelledby="batch-step-agents">
          <h3 id="batch-step-agents" className="batch-step-title"><span>2</span>Agents</h3>
          {connection.error || connection.data?.connected === false ? <p role="alert" className="tone-panel tone-panel--warning">{connection.data?.error ?? "Couldn’t load live models."}</p> : !connection.data ? <div className="skeleton h-24" aria-label="Loading live models" /> : null}
          <div className="grid gap-3 md:grid-cols-3">{(["orchestrator", "implementer", "reviewer"] as const).map((role) => <RolePicker key={role} label={role[0].toUpperCase() + role.slice(1)} value={settings.roles[role]} providers={connection.data?.agents ?? []} onChange={(choice) => setSettings({ ...settings, roles: { ...settings.roles, [role]: choice } })} />)}</div>
          <div><button className="btn btn-ghost text-xs" type="button" onClick={() => setSettings({ ...settings, roles: defaultSettings.roles })}>Reset to Sol high / max</button></div>
        </section>
        <section className="batch-step" aria-labelledby="batch-step-rules">
          <h3 id="batch-step-rules" className="batch-step-title"><span>3</span>Rules</h3>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <label className="block text-sm"><span className="font-medium text-text-secondary">Finish at</span><select className="input mt-1 w-full" value={settings.endpoint} onChange={(event) => setSettings({ ...settings, endpoint: event.target.value as BatchSettings["endpoint"] })}><option value="ready-pr">Published PR, Jira moved to Code Review</option><option value="ready-for-pr">Ready for PR, nothing pushed</option></select></label>
            <label className="block text-sm"><span className="font-medium text-text-secondary">Concurrent workers</span><select className="input mt-1 w-full" value={settings.concurrency ?? ""} onChange={(event) => setSettings({ ...settings, concurrency: event.target.value ? Number(event.target.value) : undefined })}><option value="">Auto — one per repository, up to 4</option>{[1, 2, 3, 4].map((count) => <option key={count} value={count}>{count}</option>)}</select></label>
            <WorkingFolderField
              label="Default repository (optional)"
              placeholder="None (use each task's linked repo)"
              allowClear
              compact
              cwd=""
              repoName={settings.defaultRepo}
              onChange={() => {}}
              onPick={(picked) => setSettings({ ...settings, defaultRepo: picked.name || undefined })}
            />
          </div>
          <div className="flex flex-wrap gap-x-4 gap-y-2">{([["pauseAfterPlan", "Pause after plan"], ["pauseBeforePublication", "Pause before publication"], ["agentJudgement", "Let agents make routine in-scope decisions"], ["localBuilds", "Allow local builds"], ["openCursor", "Open Cursor"]] as const).map(([key, label]) => <label key={key} className="text-sm"><input type="checkbox" checked={settings[key]} onChange={(event) => setSettings({ ...settings, [key]: event.target.checked })} /> {label}</label>)}</div>
          <TaskOutputChoice value={settings.outputFormat ?? "notes"} onChange={(outputFormat) => setSettings({ ...settings, outputFormat })} disabled={pending} />
          <label className="block text-sm">
            <span className="font-medium text-text-secondary">Additional context for orchestrator & workers (optional)</span>
            <textarea
              className="input mt-1 w-full min-h-20"
              rows={3}
              maxLength={4000}
              placeholder="Shared guidance, target branch/environment notes, testing instructions or constraints for every agent in this batch…"
              value={settings.context ?? ""}
              onChange={(event) => setSettings({ ...settings, context: event.target.value || undefined })}
            />
          </label>
        </section>
        <div className="batch-step">
          <div className="flex flex-wrap items-center gap-3">
            <button className="btn btn-primary" type="button" disabled={pending || !selection.selected.length || !connection.data?.connected} onClick={() => void perform(() => batchRequest("prepare", { profile: selection.profile, requestId, selections: selection.selected, settings }))}>{pending ? "Preparing…" : selection.selected.length ? `Prepare ${selection.selected.length} ${selection.selected.length === 1 ? "item" : "items"}` : "Prepare batch"}</button>
            <span className="text-sm text-text-muted" role="status">{blockedReason || "Nothing runs yet. Preparing resolves repositories, duplicates and Jira context for you to review."}</span>
          </div>
        </div>
      </> : <>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p role="status" className="flex flex-wrap items-center gap-2 text-sm"><span className={"badge " + BATCH_STATE[current.state].badge}>{BATCH_STATE[current.state].label}</span><span className="text-text-muted">{current.members.length} {current.members.length === 1 ? "item" : "items"} · started {formatRelative(Date.parse(current.createdAt))}{current.duplicates.length ? ` · ${current.duplicates.length} duplicate ${current.duplicates.length === 1 ? "selection" : "selections"} removed` : ""}{live && current.grant ? ` · approval expires ${formatRelative(Date.parse(current.grant.expiresAt))}` : ""}</span></p>
          {live && <div className="flex flex-wrap gap-3 items-center">
            <button className="btn btn-ghost" disabled={pending} onClick={() => void control(current.state === "paused" ? "resume" : "pause")}>{current.state === "paused" ? "Resume" : "Pause"}</button>
            <label className="text-xs text-text-muted"><input type="checkbox" checked={interruptOwned} onChange={(event) => setInterruptOwned(event.target.checked)} /> Interrupt active workers</label>
            <button className="btn btn-danger-ghost" disabled={pending} onClick={() => void cancelBatch()}>Cancel batch</button>
          </div>}
        </div>
        <BatchProgress batch={current} connected={saved.streamHealthy} unavailable={!!saved.error} onRefresh={() => void saved.mutate()} />
        {children(current, (member) => itemActions(member))}
        <details open={current.state === "prepared" ? true : undefined}><summary className="cursor-pointer text-sm font-medium">Batch setup and recovery</summary><div className="space-y-4 mt-3">
        <details open={current.state === "prepared" ? true : undefined}><summary>{current.state === "prepared" ? "What starting this batch approves" : "Launch scope"}</summary>
        <section className="tone-panel tone-panel--muted space-y-3 mt-3" aria-label="Saved launch scope">
          <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2 text-sm">
            <div><dt className="text-text-muted">Endpoint</dt><dd>{current.settings.endpoint === "ready-pr" ? "Publish a ready-for-review PR to each displayed repository destination, then apply its approved Jira review mapping." : "Stop ready for PR after checks and independent review. Leave changes uncommitted; no push, PR or Jira review transition."} Plan-only items stop in Planning after their reviewed plan.</dd></div>
            <div><dt className="text-text-muted">Concurrency</dt><dd>Up to {batchConcurrency(current)} concurrent workers in this batch{current.settings.concurrency ? "" : " (one per repository)"}, within the shared host capacity.</dd></div>
            <div><dt className="text-text-muted">Detailed output</dt><dd>{current.settings.outputFormat === "webpage" ? "Portable webpage, linked from the task note and opened in your browser." : "Notes"}</dd></div>
            <div><dt className="text-text-muted">Local builds</dt><dd>{current.settings.localBuilds ? "Allowed within the owned checkout. Native checks require the displayed device policy and the host’s serialized lease." : "Disabled. A required script that performs a build blocks the item; it is not silently skipped."}</dd></div>
            <div><dt className="text-text-muted">After-plan pause</dt><dd>{current.settings.pauseAfterPlan ? "On — save the plan, then wait for approval before implementation." : "Off — implementation can follow the saved plan."}{!current.settings.agentJudgement && " Agent judgement is off, so current-plan approval is still required."}</dd></div>
            <div><dt className="text-text-muted">Before-publication pause</dt><dd>{current.settings.pauseBeforePublication ? "On — checks and independent review may finish before waiting for artifact-bound approval; no commit, push or PR before approval." : "Off — the ready-PR endpoint may commit and publish after passing checks and independent review."}{!current.settings.agentJudgement && " Agent judgement is off, so publication approval is still required."}{current.settings.endpoint === "ready-for-pr" && " Publication is disabled by this endpoint regardless of this pause setting."}</dd></div>
            <div><dt className="text-text-muted">Local Git actions</dt><dd>Host fetch and isolated worktree preparation are allowed for the displayed base. {current.settings.endpoint === "ready-pr" ? "For implementation items, host staging and local commit are allowed only at the reviewed publication gate; push is limited to the owned task branch at the displayed destination." : "Staging, local commit and push are not granted."} Workers cannot commit or publish; plan-only items cannot publish.</dd></div>
            <div><dt className="text-text-muted">Cursor and decisions</dt><dd>Cursor {current.settings.openCursor ? "on for this task" : "off"}. Agent judgement {current.settings.agentJudgement ? "on for routine decisions within this scope" : "off; explicit decisions required"}.</dd></div>
            <div><dt className="text-text-muted">Verification and authority</dt><dd>Repository-required checks and a separate reviewer must cover the current artifact. Start grants this saved scope for 24 hours. No merge, default-branch push, deployment or Done transition.</dd></div>
          </dl>
          <dl className="space-y-1 text-sm">{(["orchestrator", "implementer", "reviewer"] as const).map((role) => <div key={role} className="flex flex-wrap gap-x-2"><dt className="text-text-muted capitalize">{role}</dt><dd className="break-words min-w-0">{current.settings.roles[role].provider} / {current.settings.roles[role].model} / {current.settings.roles[role].effort}</dd></div>)}</dl>
          {current.state === "prepared" ? (
            <div className="pt-2 border-t border-border space-y-2">
              <label className="block text-sm">
                <span className="font-medium text-text-secondary">Additional context for orchestrator & workers (optional)</span>
                <textarea
                  className="input mt-1 w-full min-h-20"
                  rows={3}
                  maxLength={4000}
                  placeholder="Shared guidance, target branch/environment notes, testing instructions or constraints for every agent in this batch…"
                  value={effectiveContext}
                  onChange={(event) => setContextDraft(event.target.value)}
                />
              </label>
            </div>
          ) : current.settings.context ? (
            <div className="pt-2 border-t border-border text-sm">
              <p className="text-text-muted">Additional context</p>
              <p className="mt-1 whitespace-pre-wrap break-words">{current.settings.context}</p>
            </div>
          ) : null}
          <p className="text-xs text-text-muted">Cost is unavailable where the runtime does not report it. Runtime permissions outside this scope still need approval.</p>
        </section></details>
        <details id="batch-item-controls" open={current.state === "prepared" ? true : undefined}><summary className="cursor-pointer font-medium">{current.state === "prepared" ? "Item configuration" : "Configuration and recovery"}</summary><div className="space-y-3 mt-3">{current.members.map((item) => <article id={"batch-item-" + item.taskId} tabIndex={-1} key={item.taskId} className="card card-body space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2 min-w-0">
              <Link className="font-medium text-accent hover:underline break-words" href={"/notes/" + item.notePath} onClick={(event) => {
                if (wantsFullPage(event)) return;
                if (openNoteHrefInPanel("/notes/" + item.notePath)) event.preventDefault();
              }}>{item.title}</Link>
              <span className={"badge " + (current.activity?.items[item.taskId]?.state === "waiting" ? "badge-warning" : "badge-muted")}>{item.terminal ? "Complete" : current.activity?.items[item.taskId]?.state === "waiting" ? "Needs attention" : current.activity?.items[item.taskId]?.phase ?? "Prepared"}</span>
            </div>
            {current.state === "prepared" ? (
              <label className="flex items-center gap-2 text-sm shrink-0">
                <span className="text-text-muted">Mode</span>
                <select className="input" style={{ width: "auto" }} value={modes[item.taskId] ?? item.mode} onChange={(event) => setModes({ ...modes, [item.taskId]: event.target.value as "implement" | "plan-only" })}>
                  <option value="implement">Implement</option>
                  <option value="plan-only">Plan only</option>
                </select>
              </label>
            ) : <span className="badge badge-muted">{item.mode === "plan-only" ? "Plan only" : "Implementation"}</span>}
          </div>
          {!item.terminal && (current.activity?.items[item.taskId]?.reason || item.blocker || current.children[item.taskId]?.auto?.waiting) && <div className="tone-panel tone-panel--warning space-y-2" role="status">
            <p className="font-medium">{current.activity?.items[item.taskId]?.waitingFor ? "Approval needed" : "What needs attention"}</p>
            <p className="text-sm break-words">{current.activity?.items[item.taskId]?.reason ?? item.blocker ?? current.children[item.taskId]?.auto?.waiting?.reason}</p>
            {current.briefDrift?.[item.taskId] === "external" && <p className="text-sm">Review the current task note and Jira context below, then acknowledge them before retrying.</p>}
            {itemActions(item, true) && <div className="flex flex-wrap gap-2">{itemActions(item, true)}</div>}
          </div>}
          <details id={"batch-item-source-" + item.taskId} tabIndex={-1} open={current.state === "prepared" ? true : undefined}>
            <summary className="cursor-pointer text-sm font-medium">Configuration and source</summary>
            <div className="mt-3 space-y-3">
          <p className="text-sm break-all text-text-secondary">{item.repo ? `${item.repo.name} · ${item.repo.destination} · ${item.repo.branch}@${item.repo.sha.slice(0, 12)}` : "Repository unresolved"}{formatMemberJiraSummary(item, modes[item.taskId] ?? item.mode, current.settings.endpoint)}</p>
          {item.repo && <p className="text-xs text-text-muted break-all">Repository path: {item.repo.cwd}</p>}
          {item.repo?.native && <p className="text-sm break-all">Native device/build slot: {item.repo.native.device.kind} · {item.repo.native.device.id}. Serialized across the host; check processes and build outputs are owned by this child. The selected device is retained after cleanup.</p>}
          {current.state === "prepared" && (
            <div className="rounded-lg border border-border bg-bg-elevated p-3 space-y-2">
              <WorkingFolderField
                label="Repository"
                compact
                cwd={item.repo?.cwd ?? ""}
                repoName={repos[item.taskId] ?? item.repo?.name}
                onChange={(picked) => {
                  if (picked.name && picked.name !== item.repo?.name) {
                    setRepos((prev) => ({ ...prev, [item.taskId]: picked.name }));
                  }
                }}
                onPick={(picked) => {
                  const nextRepos = { ...repos, [item.taskId]: picked.name };
                  setRepos(nextRepos);
                  applyScopeUpdate(nextRepos);
                }}
              />
              {current.members.length > 1 && (repos[item.taskId] || item.repo?.name) ? (
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <span className="text-xs text-text-muted">Using <strong className="font-medium text-text-secondary">{repos[item.taskId] || item.repo?.name}</strong> for this item.</span>
                  <button
                    type="button"
                    className="btn btn-ghost text-xs"
                    disabled={pending}
                    onClick={() => {
                      const repoName = repos[item.taskId] || item.repo?.name;
                      if (!repoName) return;
                      const allRepos = Object.fromEntries(current.members.map((member) => [member.taskId, repoName]));
                      setRepos(allRepos);
                      applyScopeUpdate(allRepos);
                    }}
                  >
                    Use {repos[item.taskId] || item.repo?.name} for all {current.members.length} items
                  </button>
                </div>
              ) : null}
            </div>
          )}
          {(item.jira || item.sourceRevision) && !item.terminal && <SourceContextPreview data={current.sourceContexts?.[item.taskId]} pending={pending} autoAcknowledgedOnStart={current.state === "prepared" && Boolean(item.sourceRevision && current.sourceContexts?.[item.taskId]?.snapshot?.revision === item.sourceRevision)} refresh={() => void saved.mutate()} update={(action) => void perform(() => batchRequest("control", { profile: selection.profile, batchId: current.id, revision: current.revision, action: action === "refresh" ? "refresh-source" : "acknowledge-source", taskId: item.taskId, sourceRevision: current.sourceContexts?.[item.taskId]?.snapshot?.revision, briefRevision: current.sourceContexts?.[item.taskId]?.briefRevision }))} />}
          {item.jira && !item.terminal && !["settled", "cancelled"].includes(current.state) && <JiraMappings item={item} pending={pending} update={(action, stage, id) => void control(action, item.taskId, stage, id)} />}
            </div>
          </details>
          {item.review && <p>Review: {item.review.verdict} · <Link className="text-accent" href={"/notes/" + item.review.notePath} onClick={(event) => {
            if (wantsFullPage(event)) return;
            if (openNoteHrefInPanel("/notes/" + item.review!.notePath)) event.preventDefault();
          }}>View independent review</Link></p>}
          {item.pr && <p><a className="text-accent" href={item.pr.url} target="_blank" rel="noreferrer">Ready PR</a> · checks: {item.pr.checks}</p>}
          {!!item.gaps.length && <ul className="text-sm text-text-muted">{item.gaps.map((gap) => <li key={gap}>{gap}</li>)}</ul>}
          {item.cleanup && <p className="text-sm text-text-muted">{item.cleanup}</p>}
          {item.dependencies.length > 0 && <p className="text-sm">Prerequisites: {item.dependencies.join(", ")}. Implementation waits for their reviewed artifacts.</p>}
          <details><summary className="cursor-pointer text-sm text-text-muted">Diagnostics</summary><div className="space-y-3 mt-3">
            <pre className="text-xs whitespace-pre-wrap break-all">{JSON.stringify({ blocker: item.blocker, waiting: current.children[item.taskId]?.auto?.waiting, sourceRevision: item.sourceRevision, briefRevision: item.briefRevision, planInput: item.planInput, artifact: item.artifact, actualRoles: item.actualRoles, verification: item.verification }, null, 2)}</pre>
          {!!current.workers?.some((worker) => worker.taskId === item.taskId) && <details><summary>Worker runs and usage</summary><ul className="space-y-2 text-sm">{current.workers.filter((worker) => worker.taskId === item.taskId).map((worker) => <li key={worker.id} className="break-words"><Link className="text-accent" href={"/agents?run=" + worker.id} onClick={(event) => {
            if (wantsFullPage(event)) return;
            event.preventDefault();
            requestAgentRun(worker.id);
          }}>{worker.action ?? "Worker"} · {worker.state}</Link> · {new Date(worker.updatedAt).toLocaleString()}<br />{worker.actualRuntime ? `${worker.actualRuntime.provider} / ${worker.actualRuntime.model} / ${worker.actualRuntime.effort}` : "Actual runtime not yet verified"} · {worker.inputTokens !== undefined || worker.outputTokens !== undefined ? `${worker.inputTokens ?? 0} input / ${worker.outputTokens ?? 0} output tokens` : "Tokens unavailable"} · {worker.costUsd !== undefined ? `$${worker.costUsd.toFixed(4)}` : "Cost unavailable"}{worker.error && <p role="status">{worker.error}</p>}</li>)}</ul></details>}
          </div></details>
        </article>)}</div></details>
        {current.state === "prepared" ? (
          <div className="space-y-2 pt-2">
            {error && <p role="alert" className="tone-panel tone-panel--warning">{error}</p>}
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                className="btn btn-primary"
                disabled={pending || (!changedScope && unresolvedRepoCount > 0)}
                onClick={() => void perform(() => batchRequest("start", {
                  profile: selection.profile,
                  batchId: current.id,
                  revision: current.revision,
                  confirm: true,
                  ...(contextDraft !== undefined ? { context: contextDraft } : {}),
                  modes: buildStartModes(),
                }))}
              >
                {pending ? "Saving scope…" : changedScope ? "Update and review scope" : "Approve scope and start"}
              </button>
              {unresolvedRepoCount > 0 && !changedScope ? (
                <span className="text-sm text-text-muted" role="status">
                  Select a repository for {unresolvedRepoCount === 1 ? "1 item" : `${unresolvedRepoCount} items`} above to enable Start.
                </span>
              ) : changedScope ? (
                <span className="text-sm text-text-muted" role="status">
                  Save your scope changes, then click Approve scope and start.
                </span>
              ) : (
                <span className="text-sm text-text-muted" role="status">
                  Scope is resolved and ready to launch.
                </span>
              )}
            </div>
          </div>
        ) : null}
        {!!current.skillFollowups?.length && <details>
          <summary className="cursor-pointer text-sm font-medium">Skill proposals ({current.skillFollowups.length})</summary>
          <p className="text-sm text-text-muted mt-2">Review each proposed improvement after its run finishes successfully.</p>
          <ul className="space-y-3 mt-3">{current.skillFollowups.map((proposal) => <li key={proposal.id} className="rounded-lg border border-border p-3 space-y-2 min-w-0">
            <p className="font-medium break-words">{proposal.skill}</p>
            <p className="text-sm break-words">{proposal.reason}</p>
            {proposal.waiting && <p className="text-xs text-text-muted">Waiting for this run to finish successfully before approval.</p>}
            {proposal.unavailable && <p className="text-sm text-text-muted break-words">{proposal.unavailable}</p>}
            <div className="flex flex-wrap gap-2"><Link className="btn btn-ghost text-xs" href="/skills/proposals">Review proposals</Link><Link className="btn btn-ghost text-xs" href={"/agents?run=" + proposal.runId}>View proposing run</Link></div>
          </li>)}</ul>
        </details>}
        {!!current.activity?.recent.length && <section aria-label="Recent progress" className="space-y-3">
          <h3 className="text-sm font-medium">Recent progress</h3>
          <ol className="space-y-3 text-sm">{current.activity.recent.slice(0, 6).map((event, index) => <li key={index} className="flex flex-wrap gap-x-3 gap-y-1">
            <time className="text-xs text-text-muted shrink-0" dateTime={event.at}>{formatRelative(Date.parse(event.at))}</time><span className="min-w-0 break-words">{event.text}</span>
          </li>)}</ol>
        </section>}
        <details><summary className="cursor-pointer text-sm text-text-muted">Diagnostics and receipts</summary><div className="space-y-3 mt-3">
          <p className="text-xs text-text-muted">Saved decisions and operation outcomes for debugging interrupted work.</p>
          <pre className="text-xs whitespace-pre-wrap break-all">{JSON.stringify({ events: current.events, members: current.members.map((item) => ({ taskId: item.taskId, decisions: item.decisions, operations: item.operations })) }, null, 2)}</pre>
        </div></details>
        </div></details>
      </>}
    </>
  </section>;
}
