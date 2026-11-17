"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "@/lib/navigation";
import {
  BrainCircuit,
  ChevronDown,
  ChevronRight,
  Database,
  GitCommitHorizontal,
  RefreshCw,
  Sparkles,
} from "lucide-react";
import { EmptyState, FetchError, LoadingLine } from "@/components";
import { useLive } from "@/lib/hooks/use-fetch";
import { useToast } from "@/lib/hooks/use-toast";
import { formatShortDate } from "@/lib/format-date";
import { useModifierKey } from "@/lib/hooks/use-modifier-key";
import type { SearchDateRange } from "@shared/search-date-range";
import {
  RECALL_EVENT_KINDS,
  RECALL_SOURCE_KINDS,
  type RecallEvent,
  type RecallEventKind,
  type RecallResult,
  type RecallSourceKind,
} from "../../../../packages/shared/ui-lib/recall/types";

interface IndexStatus {
  manifest: {
    builtAt: string;
    chunkCount: number;
    bySource: Record<string, number>;
    embedder: string;
    tookMs: number;
  } | null;
  stale: boolean;
  events: number;
}

const SOURCE_LABEL: Record<RecallSourceKind, string> = {
  note: "Note",
  learning: "Learning",
  doc: "Doc",
  task: "Tasks",
  event: "Event",
  diagram: "Diagram",
};

/**
 * Example queries, shown on the empty state.
 *
 * Not decoration — the failure mode of a search box over an unfamiliar corpus
 * is that people type one word, get nothing useful, and never come back. These
 * demonstrate the shape of query this ranks well on, which is the thing that
 * distinguishes recall from the ⌘K palette sitting next to it.
 */
const EXAMPLES = [
  "why did the desktop bundle end up bigger than planned",
  "how do we handle git hook failures",
  "what broke in the notes editor",
  "one-time share links",
];

function scoreBar(value: number, max: number): string {
  if (max <= 0) return "0%";
  return `${Math.min(100, Math.round((value / max) * 100))}%`;
}

function countedNoun(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

export default function RecallPage({ input, setInput, dates = {} }: { input: string; setInput: (value: string) => void; dates?: SearchDateRange }) {
  const { from, to } = dates;
  const modifier = useModifierKey();
  const [budget, setBudget] = useState(2000);
  const [alpha, setAlpha] = useState(0.5);
  const [kinds, setKinds] = useState<RecallSourceKind[]>([]);
  const [storedResult, setResult] = useState<(RecallResult & { requestKey: string }) | null>(null);
  const [storedError, setError] = useState<{ requestKey: string; message: string } | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<"index" | "ingest" | null>(null);
  const [eventKinds, setEventKinds] = useState<RecallEventKind[]>([]);
  const [refreshedIndexAt, setRefreshedIndexAt] = useState<string | null>(null);

  const toast = useToast();
  const {
    data: status,
    isLoading: statusLoading,
    error: statusError,
    mutate: mutateStatus,
  } = useLive<IndexStatus>("/api/recall/index");
  const eventsUrl =
    eventKinds.length > 0
      ? `/api/recall/events?limit=50&kinds=${eventKinds.join(",")}`
      : "/api/recall/events?limit=50";
  const {
    data: spine,
    isLoading: eventsLoading,
    error: eventsError,
    mutate: mutateEvents,
  } = useLive<{ events: RecallEvent[] }>(eventsUrl);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const requestRef = useRef(0);
  const scopeRef = useRef(0);
  const refreshedIndexRef = useRef<string | null>(null);
  const requestKey = JSON.stringify([input.trim(), budget, alpha, kinds, from, to]);
  const result = storedResult?.requestKey === requestKey ? storedResult : null;
  const error = storedError?.requestKey === requestKey ? storedError.message : null;
  const manifest = status?.manifest ?? null;
  const statusBehindResult = !!result?.indexBuiltAt && (!manifest || Date.parse(manifest.builtAt) < Date.parse(result.indexBuiltAt));
  const statusKnown = status !== undefined;

  useEffect(() => {
    if (!statusKnown || !statusBehindResult || !result?.indexBuiltAt) return;
    if (refreshedIndexRef.current === result.indexBuiltAt) return;
    const builtAt = result.indexBuiltAt;
    refreshedIndexRef.current = builtAt;
    void mutateStatus().then(
      () => setRefreshedIndexAt(builtAt),
      () => setRefreshedIndexAt(builtAt),
    );
  }, [statusKnown, statusBehindResult, result?.indexBuiltAt, mutateStatus]);

  const invalidate = useCallback(() => {
    scopeRef.current++;
    requestRef.current++;
  }, []);

  const run = useCallback(
    async (query: string, opts: { budget: number; alpha: number; kinds: RecallSourceKind[] }) => {
      const requestId = ++requestRef.current;
      const trimmedQuery = query.trim();
      const key = JSON.stringify([trimmedQuery, opts.budget, opts.alpha, opts.kinds, from, to]);
      if (!trimmedQuery) {
        setResult(null);
        setError(null);
        return;
      }
      setError(null);
      try {
        const params = new URLSearchParams({
          q: trimmedQuery,
          budget: String(opts.budget),
          alpha: String(opts.alpha),
        });
        if (opts.kinds.length > 0) params.set("kinds", opts.kinds.join(","));
        if (from) params.set("from", from);
        if (to) params.set("to", to);
        const res = await fetch(`/api/recall?${params}`);
        if (!res.ok) {
          const payload = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(payload.error ?? `Recall failed (${res.status})`);
        }
        const nextResult = (await res.json()) as RecallResult;
        if (requestId !== requestRef.current) return;
        setResult({ ...nextResult, requestKey: key });
      } catch (err) {
        if (requestId !== requestRef.current) return;
        setResult(null);
        setError({ requestKey: key, message: err instanceof Error ? err.message : "Recall failed" });
      }
    },
    [from, to],
  );

  // Re-running on control changes rather than requiring a second Enter: the
  // sliders are only meaningful *against* a result set, so making the user
  // re-submit to see their effect hides the thing they were adjusting.
  useEffect(() => {
    if (input.trim()) {
      debounceRef.current = setTimeout(() => void run(input, { budget, alpha, kinds }), 350);
    }
    return () => {
      invalidate();
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [input, budget, alpha, kinds, run, invalidate]);

  const post = useCallback(
    async (path: string, body: unknown, label: string, which: "index" | "ingest") => {
      const scope = scopeRef.current;
      setBusy(which);
      try {
        const res = await fetch(path, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        const payload = (await res.json().catch(() => ({}))) as {
          error?: string;
          manifest?: { chunkCount: number; tookMs: number };
          written?: number;
        };
        if (!res.ok) throw new Error(payload.error ?? `${label} failed (${res.status})`);
        toast.success(
          payload.manifest
            ? `${label}: ${payload.manifest.chunkCount} chunks in ${payload.manifest.tookMs}ms`
            : `${label}: ${payload.written ?? 0} new event(s)`,
        );
        await mutateStatus();
        await mutateEvents();
        if (scope === scopeRef.current && input.trim()) await run(input, { budget, alpha, kinds });
      } catch (err) {
        toast.error(err instanceof Error ? err.message : `${label} failed`);
      } finally {
        setBusy(null);
      }
    },
    [alpha, budget, input, kinds, mutateEvents, mutateStatus, run, toast],
  );

  const toggleKind = (kind: RecallSourceKind): void => {
    setKinds((prev) => (prev.includes(kind) ? prev.filter((k) => k !== kind) : [...prev, kind]));
  };

  const toggleEventKind = (kind: RecallEventKind): void => {
    setEventKinds((prev) => (prev.includes(kind) ? prev.filter((k) => k !== kind) : [...prev, kind]));
  };

  const toggleExpanded = (id: string): void => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const maxScore = result?.hits[0]?.score ?? 0;

  /**
   * "Still fetching" and "genuinely has no index" are different states and must
   * not share a label. Rendering `status?.manifest ?? null` alone told a user
   * with a perfectly good 1979-chunk index that nothing was built, every time
   * they loaded the page, for as long as the request took.
   */
  const indexUnavailable = (!!statusError && (!statusKnown || statusBehindResult)) ||
    (statusBehindResult && refreshedIndexAt === result?.indexBuiltAt && !statusLoading);
  const indexUnknown = !indexUnavailable && (statusLoading && !statusKnown || statusBehindResult);

  return (
    <div>
      <header className="flex flex-wrap items-start justify-between gap-3 mb-4">
        <div className="min-w-0">
          <h2 className="text-sm font-medium text-text">Recall</h2>
          <p className="text-xs text-text-subtle">Ranked, budgeted context across notes, docs, tasks and the event spine.</p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <span className="badge badge-muted">
            {indexUnavailable ? "unavailable" : indexUnknown ? "…" : manifest ? countedNoun(manifest.chunkCount, "chunk") : "no index"}
          </span>
          <button
            type="button"
            className="btn btn-ghost text-xs"
            style={{ padding: "4px 8px" }}
            disabled={busy !== null}
            onClick={() => void post("/api/recall/ingest", { allRepos: true }, "Ingest", "ingest")}
          >
            <GitCommitHorizontal size={12} className={busy === "ingest" ? "animate-spin" : ""} />
            Ingest git
          </button>
          <button
            type="button"
            className="btn btn-ghost text-xs"
            style={{ padding: "4px 8px" }}
            disabled={busy !== null}
            onClick={() => void post("/api/recall/index", { clear: true }, "Rebuild", "index")}
          >
            <RefreshCw size={12} className={busy === "index" ? "animate-spin" : ""} />
            Rebuild
          </button>
        </div>
      </header>

      <div className="card card-body mb-5 flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-text-subtle">
        <span className="flex items-center gap-1.5">
          <Database size={12} />
          {indexUnavailable
            ? "Index status unavailable."
            : indexUnknown
            ? "Checking index…"
            : manifest
              ? Object.entries(manifest.bySource)
                  .map(([kind, count]) => `${count} ${kind}`)
                  .join(" · ")
              : "Index not built yet — hit Rebuild."}
        </span>
        {indexUnavailable ? <button type="button" className="btn btn-ghost text-xs" onClick={() => void mutateStatus()}>Retry</button> : null}
        {!indexUnknown && !indexUnavailable && (
          <span className="flex items-center gap-1.5">
            <GitCommitHorizontal size={12} />
            {countedNoun(status?.events ?? 0, "event")}
          </span>
        )}
        {manifest && !indexUnknown && !indexUnavailable && (
          <span>
            built {formatShortDate(Date.parse(manifest.builtAt))}
            {status?.stale ? (
              <span className="text-warning"> · stale, sources changed</span>
            ) : null}
          </span>
        )}
      </div>

      <div className="card card-body mb-5 flex flex-wrap items-center gap-x-6 gap-y-3">
        <label className="flex items-center gap-2 text-xs text-text-subtle">
          <span className="whitespace-nowrap">Budget</span>
          <input
            type="range"
            min={400}
            max={8000}
            step={200}
            value={budget}
            onChange={(e) => setBudget(Number(e.target.value))}
            aria-label="Token budget"
          />
          <span className="font-mono text-[11px] w-12 text-text">{budget}</span>
        </label>

        <label className="flex items-center gap-2 text-xs text-text-subtle">
          <span className="whitespace-nowrap">Keyword ↔ Vector</span>
          <input
            type="range"
            min={0}
            max={1}
            step={0.1}
            value={alpha}
            onChange={(e) => setAlpha(Number(e.target.value))}
            aria-label="Lexical to vector balance"
          />
          <span className="font-mono text-[11px] w-8 text-text">{alpha.toFixed(1)}</span>
        </label>

        <div className="flex items-center gap-1.5 flex-wrap">
          {RECALL_SOURCE_KINDS.map((kind) => {
            const active = kinds.includes(kind);
            return (
              <button
                key={kind}
                type="button"
                onClick={() => toggleKind(kind)}
                className="badge"
                style={{
                  cursor: "pointer",
                  background: active ? "var(--accent-dim)" : "transparent",
                  color: active ? "var(--accent-text, var(--accent))" : "var(--text-subtle)",
                  border: "1px solid var(--border)",
                }}
                aria-pressed={active}
              >
                {SOURCE_LABEL[kind]}
              </button>
            );
          })}
        </div>
      </div>

      {error && input.trim() ? (
        <FetchError message={error} onRetry={() => void run(input, { budget, alpha, kinds })} />
      ) : input.trim() && !result ? (
        <LoadingLine message="Recalling…" />
      ) : !input.trim() || !result ? (
        <EmptyState
          icon={<BrainCircuit size={32} />}
          title="Ask it something"
          subtitle={`Whole questions rank better here than single keywords — this is not the ${modifier}K palette.`}
          action={
            <div className="flex flex-col gap-1.5 items-start">
              {EXAMPLES.map((example) => (
                <button
                  key={example}
                  type="button"
                  className="btn btn-ghost text-xs"
                  style={{ padding: "3px 10px" }}
                  onClick={() => setInput(example)}
                >
                  {example}
                </button>
              ))}
            </div>
          }
        />
      ) : result.hits.length === 0 ? (
        <EmptyState
          icon={<BrainCircuit size={32} />}
          title={`Nothing recalled for "${result.query}"`}
          subtitle={
            result.corpusSize === 0
              ? "The index is empty. Rebuild it, then try again."
              : `Searched ${countedNoun(result.corpusSize, "chunk")}. Try widening the source filters or nudging the slider toward Vector.`
          }
        />
      ) : (
        <>
          <div className="flex items-center gap-3 mb-4 text-xs text-text-subtle">
            <span>
              <strong className="text-text">{result.hits.length}</strong> of {countedNoun(result.corpusSize, "chunk")}
            </span>
            <span>
              <strong className="text-text">{result.totalTokens}</strong>/{result.budgetTokens} tokens
            </span>
            <span>{result.tookMs}ms</span>
            {result.truncated > 0 && <span>{result.truncated} over budget</span>}
            {result.duplicates > 0 && <span>{result.duplicates} near-duplicates hidden</span>}
          </div>

          {result.queryRefs.length > 0 && (
            <div className="flex items-center gap-1.5 flex-wrap mb-4 text-xs">
              <Sparkles size={12} className="text-accent" />
              <span className="text-text-subtle">Entities in query:</span>
              {result.queryRefs.map((ref) => (
                <span key={`${ref.kind}:${ref.id}`} className="badge badge-muted">
                  {ref.label}
                </span>
              ))}
            </div>
          )}

          <div className="flex flex-col gap-3">
            {result.hits.map((hit) => {
              const isOpen = expanded.has(hit.chunk.id);
              return (
                <div key={hit.chunk.id} className="card" style={{ padding: 0 }}>
                  <button
                    type="button"
                    onClick={() => toggleExpanded(hit.chunk.id)}
                    className="w-full text-left flex items-start gap-3 p-3.5 bg-transparent border-0 cursor-pointer text-inherit"
                  >
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 mb-1 flex-wrap">
                        <span className="badge badge-muted">{SOURCE_LABEL[hit.chunk.sourceKind]}</span>
                        <span className="text-sm font-medium text-text truncate">{hit.chunk.title}</span>
                      </div>
                      <div className="text-[11px] text-accent mb-1 font-mono truncate">
                        {hit.chunk.sourceId}
                      </div>
                      <div className="text-xs text-text-muted line-clamp-2">{hit.snippet}</div>

                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mt-2 text-[10px] text-text-subtle">
                        <span
                          className="inline-block h-1 rounded"
                          style={{
                            width: scoreBar(hit.score, maxScore),
                            minWidth: "8px",
                            maxWidth: "80px",
                            background: "var(--accent)",
                          }}
                          aria-hidden
                        />
                        <span className="font-mono">{hit.score.toFixed(3)}</span>
                        <span>kw {hit.signals.lexical.toFixed(2)}</span>
                        <span>vec {hit.signals.vector.toFixed(2)}</span>
                        <span>rec {hit.signals.recency.toFixed(2)}</span>
                        {hit.signals.entity > 0 && (
                          <span className="text-accent">ent {hit.signals.entity.toFixed(2)}</span>
                        )}
                        <span>{hit.tokens} tok</span>
                      </div>
                    </div>
                    {isOpen ? (
                      <ChevronDown size={14} className="text-text-subtle mt-1 shrink-0" />
                    ) : (
                      <ChevronRight size={14} className="text-text-subtle mt-1 shrink-0" />
                    )}
                  </button>

                  {isOpen && (
                    <div
                      className="border-t px-3.5 py-3"
                      style={{ borderColor: "var(--border)" }}
                    >
                      <pre className="text-xs whitespace-pre-wrap text-text-muted max-h-96 overflow-y-auto m-0 font-sans">
                        {hit.chunk.text}
                      </pre>
                      {hit.chunk.href && (
                        <div className="mt-3">
                          <Link
                            href={hit.chunk.href}
                            className="btn btn-ghost text-xs"
                            style={{ padding: "3px 8px" }}
                          >
                            Open source
                          </Link>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {result.relatedRefs.length > 0 && (
            <div className="card card-body mt-6 mb-2">
              <div className="text-xs text-text-subtle mb-2">
                Related entities — derived from co-occurrence, not hand-written links
              </div>
              <div className="flex items-center gap-1.5 flex-wrap">
                {result.relatedRefs.map((entry) => (
                  <span
                    key={`${entry.ref.kind}:${entry.ref.id}`}
                    className="badge badge-muted"
                    title={`weight ${entry.weight}`}
                  >
                    {entry.ref.label}
                  </span>
                ))}
              </div>
            </div>
          )}
        </>
      )}

      <EventSpine
        events={spine?.events ?? []}
        loading={eventsLoading && spine === undefined}
        error={eventsError?.message ?? null}
        onRetry={() => void mutateEvents()}
        activeKinds={eventKinds}
        onToggleKind={toggleEventKind}
      />
    </div>
  );
}

function formatEventTime(ts: string): string {
  const ms = Date.parse(ts);
  if (!Number.isFinite(ms)) return ts;
  return new Date(ms).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function EventSpine({
  events,
  loading,
  error,
  onRetry,
  activeKinds,
  onToggleKind,
}: {
  events: RecallEvent[];
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  activeKinds: RecallEventKind[];
  onToggleKind: (kind: RecallEventKind) => void;
}) {
  return (
    <section className="mt-10">
      <div className="flex items-baseline justify-between gap-3 mb-3 flex-wrap">
        <div>
          <div className="text-sm font-medium text-text">Event spine</div>
          <div className="text-xs text-text-subtle">
            Newest first. The durable log recall ranks over, not a search result.
          </div>
        </div>
        <div className="flex items-center gap-1.5 flex-wrap">
          {RECALL_EVENT_KINDS.map((kind) => {
            const active = activeKinds.includes(kind);
            return (
              <button
                key={kind}
                type="button"
                onClick={() => onToggleKind(kind)}
                className="badge"
                style={{
                  cursor: "pointer",
                  background: active ? "var(--accent-dim)" : "transparent",
                  color: active ? "var(--accent-text, var(--accent))" : "var(--text-subtle)",
                  border: "1px solid var(--border)",
                }}
                aria-pressed={active}
              >
                {kind}
              </button>
            );
          })}
        </div>
      </div>

      {loading ? (
        <LoadingLine message="Loading events…" />
      ) : error && events.length === 0 ? (
        <FetchError message={error} onRetry={onRetry} />
      ) : events.length === 0 ? (
        <EmptyState
          icon={<GitCommitHorizontal size={28} />}
          title="No events yet"
          subtitle="Ingest git, or record something with recall_remember. This list is the spine, not the index."
        />
      ) : (
        <div className="flex flex-col gap-2">
          {events.map((event) => (
            <div key={event.id} className="card card-body py-2.5 px-3.5">
              <div className="flex items-start gap-2.5">
                <span className="badge badge-muted shrink-0 mt-0.5">{event.kind}</span>
                <div className="min-w-0 flex-1">
                  {event.url ? (
                    <Link href={event.url} className="text-sm text-text hover:underline">
                      {event.title}
                    </Link>
                  ) : (
                    <div className="text-sm text-text">{event.title}</div>
                  )}
                  {event.body ? (
                    <div className="text-xs text-text-muted line-clamp-2 mt-0.5">{event.body}</div>
                  ) : null}
                  <div className="text-[11px] text-text-subtle mt-1 font-mono">
                    {event.source} · {formatEventTime(event.ts)}
                  </div>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
