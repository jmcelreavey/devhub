"use client";

import { useMemo, useState } from "react";
import { ChevronLeft, ChevronRight, ExternalLink } from "lucide-react";
import { FetchError, SkeletonRows } from "@/components";
import { DailyRepCard } from "@/components/DailyRepCard";
import { useLive } from "@/lib/hooks/use-fetch";
import { localCalendarDateISO } from "../../../../packages/shared/ui-lib/local/calendar-date";
import { jiraBrowseUrl } from "@/lib/utils";
import { openInBrowser } from "@/lib/desktop/bridge";
import type { WeeklyReview } from "@shared/tasks/weekly";
import { BootScreen, useBootGate } from "@/components/ui/BootScreen";

function shiftISODate(iso: string, deltaDays: number): string {
  const d = new Date(`${iso}T00:00:00`);
  d.setDate(d.getDate() + deltaDays);
  return localCalendarDateISO(d);
}

function shortDate(iso: string): string {
  return new Date(`${iso}T00:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

function weekdayLabel(iso: string): string {
  return new Date(`${iso}T00:00:00`).toLocaleDateString("en-US", { weekday: "short" });
}

const STATS: { key: keyof WeeklyReview["totals"]; label: string; color: string }[] = [
  { key: "completed", label: "Completed", color: "var(--success)" },
  { key: "created", label: "Created", color: "var(--text)" },
  { key: "abandoned", label: "Abandoned", color: "var(--text-subtle)" },
  { key: "moved", label: "Rolled over", color: "var(--accent-text, var(--accent))" },
];

export default function ReviewPage({ embedded = false }: { embedded?: boolean } = {}) {
  const today = localCalendarDateISO();
  const [end, setEnd] = useState(today);
  const { data, error, isLoading } = useLive<WeeklyReview>(`/api/tasks/weekly?end=${end}`);
  const boot = useBootGate(embedded || data !== undefined || !!error);

  const maxCreated = useMemo(
    () => Math.max(1, ...(data?.days ?? []).map((d) => d.created)),
    [data],
  );

  const isThisWeek = end === today;
  const Heading = embedded ? "h2" : "h1";

  return (
    <div className={embedded ? undefined : "page-wrapper"}>
      {!embedded && <BootScreen state={boot} />}
      <div
        className="page-header"
        style={{ alignItems: "flex-end", marginBottom: embedded ? "var(--space-4)" : "var(--space-8)", gap: "var(--space-4)" }}
      >
        <div>
          {/* In Work the tab names the page, so the week it covers becomes the heading. */}
          {embedded ? (
            <Heading className="text-base font-semibold">{data ? `${shortDate(data.start)} – ${shortDate(data.end)}` : "Last 7 days"}</Heading>
          ) : (
            <>
              <Heading className="page-title" style={{ fontFamily: "var(--font-display)" }}>
                Weekly review
              </Heading>
              <div className="text-xs mt-1 text-text-subtle">
                {data ? `${shortDate(data.start)} – ${shortDate(data.end)}` : "Last 7 days"}
              </div>
            </>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            className="btn btn-ghost"
            style={{ fontSize: 12, padding: "4px 10px" }}
            onClick={() => setEnd((e) => shiftISODate(e, -7))}
            aria-label="Previous week"
          >
            <ChevronLeft size={12} aria-hidden /> Prev
          </button>
          <button
            type="button"
            className="btn btn-ghost"
            style={{ fontSize: 12, padding: "4px 10px" }}
            disabled={isThisWeek}
            onClick={() => setEnd(today)}
          >
            This week
          </button>
          <button
            type="button"
            className="btn btn-ghost"
            style={{ fontSize: 12, padding: "4px 10px" }}
            disabled={isThisWeek}
            onClick={() => setEnd((e) => shiftISODate(e, 7))}
            aria-label="Next week"
          >
            Next <ChevronRight size={12} aria-hidden />
          </button>
        </div>
      </div>

      {error && <FetchError message="Couldn't load weekly review." />}
      {isLoading && !data && <SkeletonRows count={5} height={40} variant="list" />}

      {/* Work has a Daily rep tab right beside this one. */}
      {!embedded ? <DailyRepCard /> : null}

      {data && (
        <>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 mb-4">
            {STATS.map((s) => (
              <div key={s.key} className="card card-body">
                <div className="text-2xl font-mono tabular-nums" style={{ color: s.color }}>
                  {data.totals[s.key]}
                </div>
                <div className="text-xs text-text-subtle">{s.label}</div>
              </div>
            ))}
          </div>

          <div className="mb-4 py-1">
            <div className="text-xs font-medium mb-3 text-text-muted">
              Throughput
            </div>
            <div className="space-y-2">
              {data.days.map((d) => (
                <div key={d.date} className="flex items-center gap-3">
                  <span className="w-10 shrink-0 text-xs font-mono" style={{ color: "var(--text-subtle)", fontFamily: "var(--font-mono)" }}>
                    {weekdayLabel(d.date)}
                  </span>
                  <div className="flex-1 h-3 rounded-full overflow-hidden" style={{ background: "var(--bg-elevated)" }}>
                    <div
                      className="h-full origin-left transition-transform duration-300"
                      style={{
                        width: "100%",
                        transform: `scaleX(${Math.min(1, d.completed / maxCreated)})`,
                        background: "var(--success)",
                        borderRadius: 9,
                      }}
                    />
                  </div>
                  <span className="w-16 shrink-0 text-right text-xs tabular-nums" style={{ color: "var(--text-subtle)", fontFamily: "var(--font-mono)" }}>
                    {d.completed}/{d.created}
                  </span>
                </div>
              ))}
            </div>
          </div>

          <div className="card card-body">
            <div className="text-xs font-medium mb-3 text-text-muted">
              What slipped <span className="text-text-subtle">· rolled over 3+ days</span>
            </div>
            {data.slipped.length === 0 ? (
              <p className="text-sm text-text-subtle">
                Nothing chronically slipping this week. Nice.
              </p>
            ) : (
              <div className="space-y-2">
                {data.slipped.map((s, i) => (
                  <div key={i} className="flex items-center gap-2">
                    <span className="badge badge-muted shrink-0">{s.movedCount}d</span>
                    {s.jiraKey && (
                      <button
                        type="button"
                        onClick={() => void openInBrowser(jiraBrowseUrl(s.jiraKey!))}
                        className="shrink-0 font-mono text-xs px-1.5 py-0.5 rounded inline-flex items-center gap-1"
                        style={{ background: "var(--accent-dim)", color: "var(--accent-text, var(--accent))" }}
                      >
                        {s.jiraKey}
                        <ExternalLink size={10} aria-hidden />
                      </button>
                    )}
                    <span className="text-sm min-w-0 break-words text-text">
                      {s.text}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
