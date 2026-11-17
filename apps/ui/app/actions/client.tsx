"use client";

import { useState } from "react";
import { ScriptRunner } from "@/components/runs/ScriptRunner";
import { JobsManager } from "@/components/runs/JobsManager";
import { RunLogModal } from "@/components/runs/RunLogModal";
import { Clock, CheckCircle, XCircle } from "lucide-react";
import { EmptyState, FetchError, SkeletonRows } from "@/components";
import { useLive } from "@/lib/hooks/use-fetch";

interface RunEntry {
  runId: string;
  script: string;
  startedAt: number;
  finishedAt?: number;
  exitCode?: number;
}

function RunHistoryItem({ entry, onOpenLog }: { entry: RunEntry; onOpenLog: () => void }) {
  const started = new Date(entry.startedAt);
  const duration = entry.finishedAt
    ? Math.round((entry.finishedAt - entry.startedAt) / 1000)
    : null;
  const ok = entry.exitCode === 0;
  const running = !entry.finishedAt;
  const status = running ? "Running" : ok ? "Completed" : entry.exitCode === undefined ? "Interrupted" : `Failed · exit ${entry.exitCode}`;

  return (
    <button
      type="button"
      className="flex items-start justify-between gap-3 py-2 text-xs w-full text-left border-0 bg-transparent cursor-pointer rounded-sm"
      style={{ borderTop: "1px solid var(--border-muted)" }}
      onClick={onOpenLog}
      aria-label={`View log for ${entry.script}`}
    >
      <div className="flex items-start gap-2 min-w-0 flex-1">
        {running ? <Clock size={12} className="shrink-0 mt-0.5 text-accent" /> : ok ? (
          <CheckCircle size={12} className="shrink-0 mt-0.5 text-success" />
        ) : (
          <XCircle size={12} className="shrink-0 mt-0.5 text-danger" />
        )}
        <div><span className="block break-words leading-snug text-text">{entry.script.replaceAll("_", " ")}</span><span className="mt-1 block text-text-subtle">{status}</span></div>
      </div>
      <div className="flex shrink-0 flex-col items-end gap-0.5 sm:flex-row sm:items-center sm:gap-3 text-text-subtle">
        {duration !== null && <span>{duration}s</span>}
        <span>{started.toLocaleDateString()} {started.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>
      </div>
    </button>
  );
}

export default function ActionsPage() {
  const [tab, setTab] = useState<"run" | "scheduled" | "history">("run");
  const [scheduledVisited, setScheduledVisited] = useState(false);
  const history = useLive<RunEntry[]>(tab === "history" ? "/api/scripts/history" : null);
  const [logRunId, setLogRunId] = useState<string | null>(null);

  return (
    <div className="page-wrapper">
      <h1 className="page-title mb-1">Actions</h1>
      <p className="text-xs mb-4 text-text-muted">
        Run an action, manage schedules or inspect its output. One action at a time. For workspace health, see{" "}
        <a href="/status" className="underline text-accent">Status</a>.
      </p>
      <div className="hub-tabs mb-4" role="group" aria-label="Action views">
        {([ ["run", "Run an action"], ["scheduled", "Scheduled"], ["history", "History"] ] as const).map(([id, label]) => <button type="button" key={id} className={`hub-tab ${tab === id ? "active" : ""}`} aria-pressed={tab === id} onClick={() => { setTab(id); if (id === "scheduled") setScheduledVisited(true); }}>{label}</button>)}
      </div>
      <div hidden={tab !== "run"}><ScriptRunner /></div>
      {scheduledVisited ? <div hidden={tab !== "scheduled"}><JobsManager /></div> : null}
      {tab === "history" && <div>
        {history.error ? <FetchError message="Couldn’t load action history." onRetry={() => void history.mutate()} /> : history.isLoading ? <SkeletonRows count={4} /> : !history.data?.length ? <EmptyState title="No actions run yet" subtitle="Run an action to see its result and output here." /> : <>
          <div className="flex items-center justify-between mb-2">
            <div className="flex items-center gap-1.5 text-xs font-medium text-text-muted">
              <Clock size={12} /> Run History
            </div>
            <span className="text-xs text-text-subtle">
              Last {history.data.length} runs
            </span>
          </div>
          <div className="card" style={{ padding: "4px 12px" }}>
            {history.data.map((entry) => (
              <RunHistoryItem
                key={entry.runId}
                entry={entry}
                onOpenLog={() => setLogRunId(entry.runId)}
              />
            ))}
          </div>
        </>}
      </div>}

      <RunLogModal open={logRunId !== null} runId={logRunId} onClose={() => setLogRunId(null)} />
    </div>
  );
}
