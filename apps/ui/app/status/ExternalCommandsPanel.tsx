"use client";

import { useEffect, useRef, useState } from "react";
import { Pause, Play } from "lucide-react";
import { FetchError } from "@/components/ui/FetchError";
import { SkeletonRows } from "@/components/ui/SkeletonRows";
import { useLive } from "@/lib/hooks/use-fetch";
import { useSecondTick } from "@/lib/tickers";

interface CommandCall {
  id: number;
  command: string;
  cwd?: string;
  label?: string;
  startedAt: number;
  timeoutMs?: number;
  runningMs?: number;
  durationMs?: number;
  finishedAt?: number;
  ok?: boolean;
  timedOut?: boolean;
}

interface ExecStatus {
  inFlight: CommandCall[];
  recent: CommandCall[];
}

function CommandRow({ call, now }: { call: CommandCall; now: number }) {
  const running = call.finishedAt === undefined;
  const duration = running ? (now ? Math.max(0, now - call.startedAt) : call.runningMs ?? 0) : call.durationMs ?? 0;
  const overdue = running && duration > (call.timeoutMs ?? Infinity);
  const failed = overdue || call.timedOut || call.ok === false;
  const status = overdue ? "Overdue" : running ? "Running" : call.timedOut ? "Timed out" : call.ok ? "Done" : "Failed";
  return (
    <li className="flex min-w-0 items-start gap-2 border-b border-border-muted py-2 text-xs last:border-0">
      <span className={`badge shrink-0 ${failed ? "badge-danger" : "badge-muted"}`}>{status}</span>
      <div className="min-w-0 flex-1">
        <code className="block whitespace-pre-wrap break-all leading-relaxed">{call.command}</code>
        {call.cwd || call.label ? <p className="mt-1 break-all text-[11px] text-text-subtle">{[call.label, call.cwd].filter(Boolean).join(" · ")}</p> : null}
      </div>
      <span className="shrink-0 tabular-nums text-text-subtle">{duration < 1000 ? `${Math.round(duration)}ms` : `${(duration / 1000).toFixed(1)}s`}</span>
    </li>
  );
}

export function ExternalCommandsPanel() {
  const [following, setFollowing] = useState(true);
  const [filter, setFilter] = useState<"all" | "slow" | "failed">("all");
  const [snapshot, setSnapshot] = useState<ExecStatus>();
  const query = useLive<ExecStatus>(following ? "/api/status/exec" : null);
  const tail = useRef<HTMLUListElement>(null);
  useEffect(() => { if (query.data) setSnapshot(query.data); }, [query.data]);
  const inFlight = snapshot?.inFlight ?? [];
  const recent = (snapshot?.recent ?? []).filter(call => filter === "all" || (filter === "failed" ? call.ok === false : (call.durationMs ?? 0) >= 1000 || call.timedOut));
  const now = useSecondTick(following && inFlight.length > 0);
  useEffect(() => {
    if (following && tail.current) tail.current.scrollTop = tail.current.scrollHeight;
  }, [snapshot, following, filter]);

  return (
    <section className="card min-w-0" aria-label="External commands">
      <div className="card-header flex flex-wrap items-center justify-between gap-2">
        <span>External commands <span className="text-text-subtle">· {inFlight.length} running</span></span>
        <button type="button" className="btn btn-ghost text-xs" aria-pressed={following} onClick={() => setFollowing(value => !value)}>
          {following ? <Pause size={12} aria-hidden /> : <Play size={12} aria-hidden />}
          {following ? "Pause tail" : "Resume tail"}
        </button>
      </div>
      <div className="card-body space-y-3">
        <p className="text-xs text-text-subtle">{following ? "Following commands while this view is open." : "Tail paused so you can inspect a command."} The last 200 commands stay available until DevHub restarts.</p>
        {query.error ? <FetchError message="Couldn’t follow external commands." onRetry={() => void query.mutate()} /> : null}
        {!snapshot && query.isLoading ? <SkeletonRows count={3} /> : null}
        {snapshot ? <>
          {inFlight.length ? <div><h3 className="text-xs font-medium">Running now</h3><ul>{inFlight.map(call => <CommandRow key={call.id} call={call} now={now} />)}</ul></div> : <p className="text-xs text-text-muted">Nothing running right now.</p>}
          <div className="flex items-center justify-between gap-3">
            <h3 className="text-xs font-medium">Recent commands</h3>
            <select className="input text-xs" aria-label="Filter recent commands" value={filter} onChange={event => setFilter(event.target.value as typeof filter)}>
              <option value="all">All commands</option><option value="slow">Slow or timed out</option><option value="failed">Failed</option>
            </select>
          </div>
          {recent.length ? <ul ref={tail} className="max-h-80 overflow-y-auto overscroll-contain" tabIndex={0} aria-label="Recent external commands" onWheel={() => setFollowing(false)} onTouchStart={() => setFollowing(false)} onKeyDown={event => { if (["ArrowUp", "PageUp", "Home"].includes(event.key)) setFollowing(false); }}>{[...recent].reverse().map(call => <CommandRow key={call.id} call={call} now={0} />)}</ul> : <p className="text-xs text-text-subtle">No matching commands yet.</p>}
        </> : null}
      </div>
    </section>
  );
}
