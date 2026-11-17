"use client";

import { batchConcurrency, type BatchItemActivity, type BatchView } from "@shared/ui-lib/storyboard/batches";
import "./batch-live-view.css";

const STATES: Array<{ state: BatchItemActivity["state"]; label: string }> = [
  { state: "active", label: "working" }, { state: "queued", label: "queued" },
  { state: "waiting", label: "need you" }, { state: "idle", label: "not running" }, { state: "complete", label: "done" },
];

/** Group progress uses execution receipts, never the scheduler's enabled state. */
export function BatchProgress({ batch, connected, unavailable, onRefresh }: {
  batch: BatchView; connected: boolean; unavailable: boolean; onRefresh: () => void;
}) {
  const activity = batch.activity;
  if (!activity) return <p role="status" className="text-sm text-text-muted">Activity unavailable. <button className="btn btn-ghost" onClick={onRefresh}>Refresh</button></p>;
  const items = Object.values(activity.items);
  const counts = STATES.map(({ state, label }) => ({ state, label, count: items.filter((item) => item.state === state).length }));
  const description = counts.filter(({ count }) => count).map(({ count, label }) => `${count} ${label}`).join(" · ");
  return <section className="batch-progress" aria-label="Batch progress">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <p className="text-sm" role="status">{description || "No tasks"}</p>
      <span className="flex items-center gap-2 text-xs text-text-muted">
        {unavailable ? "Connection lost · last saved state" : connected ? "Live" : "Reconnecting · polling every 5 seconds"}
        <button className="btn btn-ghost text-xs" onClick={onRefresh}>Refresh</button>
      </span>
    </div>
    <div className="batch-progress-bar" role="img" aria-label={description}>
      {counts.filter(({ count }) => count).map(({ state, label, count }) => <span key={state} data-state={state} style={{ flex: count }} title={`${count} ${label}`} />)}
    </div>
    <p className="text-xs text-text-muted">{activity.scheduler} · {activity.activeCount} tasks active · up to {batchConcurrency(batch)} workers</p>
  </section>;
}
