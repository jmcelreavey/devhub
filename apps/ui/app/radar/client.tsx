"use client";

import { useId, useState, type ReactNode } from "react";
import { AcknowledgeButton } from "@/components/radar/AcknowledgeButton";
import { ReleaseRadarPanel } from "@/components/radar/ReleaseRadarPanel";
import { PersonalRadarNoteAction } from "@/components/radar/PersonalRadarNoteAction";
import { RepoScopeFilter, useRepoInsightScope, type RepoInsightScope } from "@/components/repos/RepoScopeFilter";
import {
  Activity,
  Boxes,
  CalendarDays,
  CheckCircle2,
  ChevronRight,
  Circle,
  Clock,
  Globe,
  GraduationCap,
  RefreshCw,
  CircleHelp,
  SquareArrowOutUpRight,
  TrendingUp,
} from "lucide-react";
import Link from "@/lib/navigation";
import { FetchError, PageHeader, SkeletonRows } from "@/components";
import {
  LabButton,
  LabSlot,
  useLab,
  useLabRecords,
  type LabRecordSummary,
} from "@/components/capability/LabInline";
import { openLabWorkspaceInCursor } from "@/lib/editor/open-in-cursor-client";
import { SimpleMarkdown } from "@/components/ui/SimpleMarkdown";
import { BootScreen, useBootGate } from "@/components/ui/BootScreen";
import { formatShortDate } from "@/lib/format-date";
import { useLive } from "@/lib/hooks/use-fetch";
import { useStoredState } from "@/lib/hooks/use-stored-state";
import { useToast } from "@/lib/hooks/use-toast";
import { AREA_LABEL, AREA_ORDER } from "@/lib/capability/labels";
import type {
  CapabilityDiff,
  CapabilitySnapshot,
  DiffEntry,
  DriftEntry,
} from "../../../../packages/shared/ui-lib/capability/types";

/** A drift row the user has already seen, carrying when and at what level. */
type AcknowledgedDrift = DriftEntry & {
  acknowledgedAt: string;
  acknowledgedAt_watermark: number;
};

/**
 * The API adds acknowledgement partitioning on top of the pure snapshot diff,
 * so this is CapabilityDiff plus the rows filtered out of it.
 */
type RadarDiff = CapabilityDiff & {
  acknowledged?: {
    added: DiffEntry[];
    spread: DiffEntry[];
    drift: AcknowledgedDrift[];
  };
  acknowledgedCount?: number;
};

interface RadarPayload {
  snapshot: CapabilitySnapshot | null;
  diff: RadarDiff | null;
  snapshots: { id: string; createdAt: string; repoCount: number }[];
  aiConfigured: boolean;
  ownedRepoCount: number;
  totalRepoCount: number;
}

function timeAgo(iso: string): string {
  const d = Date.parse(iso);
  if (Number.isNaN(d)) return "";
  return formatShortDate(d);
}

interface PersonalRadarPayload {
  path: string;
  exists: boolean;
  items: { ring: "adopt" | "trial" | "assess" | "hold"; text: string }[];
  markdown: string;
  ownedRepoAttention: {
    repo: { fullName: string };
    attention: { score: number; reasons: string[] };
  }[];
}

const RING_ORDER = ["adopt", "trial", "assess", "hold"] as const;
const RING_LABEL: Record<(typeof RING_ORDER)[number], string> = {
  adopt: "Adopt",
  trial: "Trial",
  assess: "Assess",
  hold: "Hold",
};

function PersonalRadarPanel() {
  const { data, error, mutate } = useLive<PersonalRadarPayload>("/api/radar/personal", { refreshInterval: 0 });
  if (error) return <FetchError message={error.message} onRetry={() => void mutate()} />;
  if (!data) return <SkeletonRows count={1} height={32} variant="list" />;
  return (
    <RadarDetails title="Your technology choices" description={data.exists ? `${data.items.length} saved decisions` : "Adopt, trial, assess and hold"}>
      {!data.exists ? <p className="text-xs text-text-muted">Keep your technology decisions in a personal radar note.</p> : null}
      {data.exists && <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {RING_ORDER.map((ring) => {
          const items = data.items.filter((i) => i.ring === ring);
          return (
            <div key={ring}>
              <div className="mb-1 text-[11px] font-semibold tracking-tight text-text-muted">
                {RING_LABEL[ring]}
              </div>
              {items.length === 0 ? (
                <p className="text-xs text-text-subtle">
                  —
                </p>
              ) : (
                <ul className="space-y-1 text-xs text-text-subtle">
                  {items.map((i) => (
                    <li key={i.text}>• {i.text}</li>
                  ))}
                </ul>
              )}
            </div>
          );
        })}
      </div>}
      <div className="mt-3"><PersonalRadarNoteAction exists={data.exists} /></div>
    </RadarDetails>
  );
}

function RadarDetails({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <details className="group border-t border-border py-3" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary aria-label={description ? `${title}: ${description}` : title} className="flex min-h-11 cursor-pointer list-none flex-wrap items-center gap-x-2 gap-y-1 text-sm font-medium text-text sm:min-h-8 [&::-webkit-details-marker]:hidden">
        <ChevronRight size={14} className="shrink-0 text-text-muted transition-transform group-open:rotate-90" aria-hidden />
        <h3 className="text-sm font-medium">{title}</h3>
        {description ? <span className="text-xs font-normal text-text-muted">{description}</span> : null}
      </summary>
      {open ? <div className="pt-3">{children}</div> : null}
    </details>
  );
}

/** Blip positions (percent of scope size) — spread across the rings. */
const SCOPE_BLIPS: [number, number][] = [
  [62, 28],
  [34, 56],
  [72, 64],
  [28, 34],
  [54, 74],
  [44, 20],
];

/**
 * The feature's signature mark: a pure-CSS radar scope with a rotating sweep
 * and pulsing blips (one per detected "thing", capped at the ring layout).
 */
function RadarScope({ size, blips = 4, scanning = false }: { size: number; blips?: number; scanning?: boolean }) {
  return (
    <div className="radar-scope" data-scanning={scanning} style={{ width: size, height: size }} aria-hidden>
      <div className="radar-scope-sweep" />
      {SCOPE_BLIPS.slice(0, Math.max(0, Math.min(blips, SCOPE_BLIPS.length))).map(([x, y], i) => (
        <span key={i} className="radar-scope-blip" style={{ left: `${x}%`, top: `${y}%` }} />
      ))}
    </div>
  );
}

export default function RadarClient({ embedded = false }: { embedded?: boolean } = {}) {
  const [scope, setScope] = useRepoInsightScope();
  const { data, isLoading, error, mutate } = useLive<RadarPayload>(`/api/capability/radar?scope=${scope}`, {
    refreshInterval: 0,
    revalidateOnFocus: false,
  });
  const boot = useBootGate(embedded || data !== undefined || !!error);
  const toast = useToast();

  const [scanning, setScanning] = useState(false);
  const [includeGithub, setIncludeGithub] = useStoredState("devhub:radar:include-github", false, (raw) => raw === "true", String);
  const [githubFilter, setGithubFilter] = useStoredState("devhub:radar:github-filter", "", (raw) => raw, String);

  async function runScan() {
    setScanning(true);
    try {
      const res = await fetch("/api/capability/scan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ includeGithub, githubFilter: githubFilter.trim() || undefined }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string; detail?: string };
        throw new Error(body.detail || body.error || `Scan failed (${res.status})`);
      }
      const result = (await res.json()) as {
        warnings?: string[];
        snapshot: CapabilitySnapshot;
        diff?: CapabilityDiff;
      };
      for (const w of result.warnings ?? []) toast.info(w);
      await mutate();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Scan failed");
    } finally {
      setScanning(false);
    }
  }

  const snapshot = data?.snapshot ?? null;
  const diff = data?.diff ?? null;
  const subtitle = snapshot ? (
    <>
      Last scan {timeAgo(snapshot.createdAt)} · {snapshot.repoCount} {scope === "owned" ? "owned " : ""}repo{snapshot.repoCount === 1 ? "" : "s"}
      {scope === "owned" && data && data.totalRepoCount > snapshot.repoCount ? ` · ${data.totalRepoCount - snapshot.repoCount} other repos hidden` : ""}
    </>
  ) : (
    <>How your engineering environment is evolving - scan repos, see what&apos;s new, learn why.</>
  );
  const badge = snapshot ? (
    <span className="flex items-center gap-2">
      <RadarScope size={22} blips={Math.min(Object.keys(snapshot.signals).length, 6)} scanning={scanning} />
      <span className="badge badge-muted">{Object.keys(snapshot.signals).length} signals</span>
    </span>
  ) : undefined;
  const scanAction = (
    <button type="button" className="btn btn-primary text-xs min-h-11 sm:min-h-8" onClick={() => void runScan()} disabled={scanning}>
      <RefreshCw size={13} className={scanning ? "animate-spin" : ""} />
      {scanning ? "Scanning…" : snapshot ? "Rescan" : "Run scan"}
    </button>
  );

  return (
    <div className={embedded ? undefined : "page-wrapper"}>
      {!embedded ? <BootScreen state={boot} /> : null}
      {embedded ? (
        <header className="page-header">
          <div className="min-w-0">
            <h2 className="page-title">Capability Radar</h2>
            <div className="text-xs mt-1 text-text-subtle">{subtitle}</div>
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2">{badge}{scanAction}</div>
        </header>
      ) : <PageHeader title="Capability Radar" subtitle={subtitle} badge={badge} actions={scanAction} />}

      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <RepoScopeFilter value={scope} onChange={setScope} ownedCount={data?.ownedRepoCount} allCount={data?.totalRepoCount} />
        <Link href="/repos?view=owned" className="inline-flex min-h-11 items-center text-xs text-text-muted hover:text-text sm:min-h-8">Manage owned repos</Link>
      </div>

      {isLoading && !data ? <SkeletonRows count={3} height={44} variant="list" /> : null}

      {scanning && <div className="radar-scanline mt-3" role="progressbar" aria-label="Scan in progress" />}

      {error ? (
        <FetchError message={error.message} onRetry={() => void mutate()} />
      ) : data && scope === "owned" && data.ownedRepoCount === 0 ? (
        <div className="py-8 text-sm text-text-muted">
          <p>Choose the repos you look after to keep this radar relevant.</p>
          <Link href="/repos?view=owned" className="btn btn-primary mt-3 text-xs">Add owned repos</Link>
        </div>
      ) : snapshot && scope === "owned" && snapshot.repoCount === 0 ? (
        <p className="py-8 text-sm text-text-muted">Your owned repos aren&apos;t in the latest scan. Clone them locally or include GitHub repos in Scan options, then rescan.</p>
      ) : !isLoading && !snapshot ? (
        <div className="card flex flex-col items-center gap-4 mt-4 px-6 py-10 text-center">
          <RadarScope size={96} blips={4} scanning={scanning} />
          <div>
            <div className="text-sm font-semibold text-text">
              Nothing on the radar yet
            </div>
            <p className="text-xs mt-1" style={{ color: "var(--text-subtle)", maxWidth: 420 }}>
              Run your first scan to map the technologies, patterns and concepts across your repos - then watch how
              they evolve week to week.
            </p>
          </div>
          <button type="button" className="btn btn-primary text-xs" onClick={() => void runScan()} disabled={scanning}>
            <RefreshCw size={13} className={scanning ? "animate-spin" : ""} />
            {scanning ? "Scanning…" : "Run first scan"}
          </button>
        </div>
      ) : snapshot ? (
        <div className="mt-2">
          {scope === "owned" && data && snapshot.repoCount < data.ownedRepoCount ? <p className="mb-4 text-xs text-text-muted">{data.ownedRepoCount - snapshot.repoCount} owned repo{data.ownedRepoCount - snapshot.repoCount === 1 ? " is" : "s are"} missing from this scan.</p> : null}
          <p className="mb-3 text-xs text-text-subtle">
            Scan coverage: {snapshot.source.local} local · {snapshot.source.github} GitHub repo{snapshot.source.github === 1 ? "" : "s"}.
            {diff?.comparison ? <> Compared with {timeAgo(diff.comparison.fromCreatedAt)}.</> : null}
            {diff?.comparison && (diff.comparison.addedRepoCount > 0 || diff.comparison.missingRepoCount > 0) ? (
              <> Coverage changed: {diff.comparison.addedRepoCount} repos added, {diff.comparison.missingRepoCount} previous repos not scanned. New coverage can reveal existing technologies.</>
            ) : null}
          </p>
          {diff && (diff.drift.length > 0 || (diff.acknowledged?.drift.length ?? 0) > 0) && (
            <RadarDetails title="Knowledge drift" description={`${diff.drift.length} signals to revisit`}>
              <DriftPanel
                drift={diff.drift}
                acknowledged={diff.acknowledged?.drift ?? []}
                aiConfigured={data?.aiConfigured ?? false}
                snapshot={snapshot}
                onChange={() => void mutate()}
              />
            </RadarDetails>
          )}
          {diff && <EvolutionFeed key={scope} diff={diff} scope={scope} aiConfigured={data?.aiConfigured ?? false} onChange={() => void mutate()} />}
          <RadarDetails title="Stack coverage" description={`${Object.keys(snapshot.signals).length} signals by area`}><Coverage snapshot={snapshot} /></RadarDetails>
          <RadarDetails title="Dependency versions" description="Compare versions across these repos"><ReleaseRadarPanel key={scope} scope={scope} /></RadarDetails>
          {scope === "all" ? <RadarDetails title="Scan summary" description="Across all scanned repos"><DigestSection includeGithub={includeGithub} githubFilter={githubFilter} scanning={scanning} onRunningChange={setScanning} onScan={() => void mutate()} /></RadarDetails> : null}
          <RadarDetails title="Learning labs" description="Saved labs across all repos"><LabsSection /></RadarDetails>
        </div>
      ) : null}

      <div className="mt-5">
        <Link href="/notes/area/radar" className="inline-flex min-h-11 items-center text-xs text-accent hover:underline sm:min-h-8">Saved Radar notes in Library</Link>
        <PersonalRadarPanel />
        <RadarDetails title="Scan options">
          <ScanControls includeGithub={includeGithub} setIncludeGithub={setIncludeGithub} githubFilter={githubFilter} setGithubFilter={setGithubFilter} disabled={scanning} />
        </RadarDetails>
      </div>
    </div>
  );
}

function ScanControls({
  includeGithub,
  setIncludeGithub,
  githubFilter,
  setGithubFilter,
  disabled,
}: {
  includeGithub: boolean;
  setIncludeGithub: (v: boolean) => void;
  githubFilter: string;
  setGithubFilter: (v: string) => void;
  disabled: boolean;
}) {
  return (
    <div className="card flex flex-wrap items-center gap-4 mt-3" style={{ padding: "10px 14px" }}>
      <label className="flex items-center gap-2 text-xs cursor-pointer text-text-muted">
        <input type="checkbox" checked={includeGithub} disabled={disabled} onChange={(e) => setIncludeGithub(e.target.checked)} />
        <Globe size={13} /> Also scan un-cloned GitHub repos
      </label>
      {includeGithub && (
        <input
          value={githubFilter}
          onChange={(e) => setGithubFilter(e.target.value)}
          placeholder="Filter by owner/org (optional)"
          aria-label="GitHub owner or organisation filter"
          disabled={disabled}
          className="input text-xs"
          style={{ maxWidth: 240 }}
        />
      )}
    </div>
  );
}

interface DigestPayload {
  latest: {
    id: string;
    headline: string;
    markdown: string;
    createdAt: string;
    source: string;
    fromCreatedAt?: string | null;
    warnings?: string[];
  } | null;
}

function DigestSection({ includeGithub, githubFilter, scanning, onRunningChange, onScan }: { includeGithub: boolean; githubFilter: string; scanning: boolean; onRunningChange: (running: boolean) => void; onScan: () => void }) {
  const { data, error, mutate } = useLive<DigestPayload>("/api/capability/digest", {
    refreshInterval: 0,
    revalidateOnFocus: false,
  });
  const [open, setOpen] = useState(false);
  const [running, setRunning] = useState(false);
  const toast = useToast();
  const latest = data?.latest ?? null;

  async function refresh() {
    setRunning(true);
    onRunningChange(true);
    try {
      const res = await fetch("/api/capability/digest", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ includeGithub, githubFilter: githubFilter.trim() || undefined }),
      });
      const body = (await res.json()) as { error?: string; warnings?: string[] };
      if (!res.ok) throw new Error(body.error || "Digest failed");
      setOpen(true);
      for (const warning of body.warnings ?? []) toast.info(warning);
      await mutate();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Digest failed");
    } finally {
      onScan();
      setRunning(false);
      onRunningChange(false);
    }
  }

  return (
    <section id="scan-summary" className="scroll-mt-4">
      <div className="flex items-center gap-2">
        <SectionTitle icon={<CalendarDays size={15} />} title="Scan summary">
          Generate runs a new scan and summarises changes since the previous scan.
        </SectionTitle>
        <button
          type="button"
          className="btn btn-ghost min-h-11 text-xs ml-auto shrink-0 sm:min-h-8"
          onClick={() => void refresh()}
          disabled={running || scanning}
        >
          <RefreshCw size={12} className={running ? "animate-spin" : ""} />
          {running ? "Running…" : "Generate"}
        </button>
      </div>
      {error ? <FetchError message={error.message} onRetry={() => void mutate()} /> : null}
      {!data && !error ? <SkeletonRows count={1} height={44} variant="list" /> : null}
      {data ? (
      <div className="card mt-2" style={{ padding: "12px 14px" }}>
        {latest ? (
          <>
            <button
              type="button"
              className="flex min-h-11 items-center gap-2 w-full text-left sm:min-h-8"
              onClick={() => setOpen((o) => !o)}
              aria-expanded={open}
            >
              <ChevronRight
                size={13}
                className="radar-chevron shrink-0 text-text-subtle"
                data-open={open}
                aria-hidden
              />
              <span className="text-sm font-medium flex-1 min-w-0 text-text">
                {latest.headline.replace(/^This week:/, "Scan summary:")}
              </span>
              <span className="text-[11px] shrink-0 text-text-subtle">
                {timeAgo(latest.createdAt)} · {open ? "hide" : "view"}
              </span>
            </button>
            {open && (
              <div
                className="lab-panel-enter border-t mt-3 pt-3 text-xs"
                style={{ borderColor: "var(--border)", color: "var(--text-muted)" }}
              >
                <p className="mb-3">{latest.fromCreatedAt ? `Compared with ${timeAgo(latest.fromCreatedAt)}.` : "Saved scan summary."}</p>
                {latest.warnings?.map((warning) => <p key={warning} className="mb-2 text-warning">{warning}</p>)}
                <SimpleMarkdown text={latest.markdown.replace(/^#[^\n]*\n+/, "")} compact />
              </div>
            )}
          </>
        ) : (
          <p className="text-xs text-text-subtle">
            No summary yet. Generate one after scanning, or set up a recurring scan in <Link href="/jobs" className="text-accent hover:underline">Jobs</Link>.
          </p>
        )}
      </div>
      ) : null}
    </section>
  );
}

interface RadarChange {
  entry: DiffEntry;
  tone: "new" | "spread" | "removed";
  acknowledged?: boolean;
}

function EvolutionFeed({ diff, scope, aiConfigured, onChange }: { diff: RadarDiff; scope: RepoInsightScope; aiConfigured: boolean; onChange: () => void }) {
  const { records } = useLabRecords();
  const [showAll, setShowAll] = useState(false);
  const [showAcknowledged, setShowAcknowledged] = useState(false);
  const changes: RadarChange[] = [
    ...diff.added.map((entry) => ({ entry, tone: "new" as const })),
    ...diff.spread.map((entry) => ({ entry, tone: "spread" as const })),
    ...diff.removed.map((entry) => ({ entry, tone: "removed" as const })),
  ];
  const acknowledged: RadarChange[] = [
    ...(diff.acknowledged?.added ?? []).map((entry) => ({ entry, tone: "new" as const, acknowledged: true })),
    ...(diff.acknowledged?.spread ?? []).map((entry) => ({ entry, tone: "spread" as const, acknowledged: true })),
  ];
  const visible = showAll ? changes : changes.slice(0, 6);
  const nothing = changes.length === 0;
  function renderChange({ entry, tone, acknowledged: seen }: RadarChange) {
    return <DeltaCard key={`${tone}-${entry.id}`} entry={entry} scope={scope} tone={tone} aiConfigured={aiConfigured}
      record={records.find((record) => record.signalId === entry.id && entry.repos.includes(record.repoName))}
      acknowledged={seen} onChange={onChange} />;
  }
  return (
    <section className="mb-6">
      <SectionTitle icon={<TrendingUp size={15} />} title="Changes since last scan">
        {diff.fromId ? `${changes.length} change${changes.length === 1 ? "" : "s"} detected` : "First scan — your starting point for future changes"}
      </SectionTitle>
      {nothing ? (
        <p className="text-xs mt-2 text-text-subtle">
          {acknowledged.length ? "All changes reviewed. You can show them again below." : diff.fromId ? "No changes detected since the last scan." : "This is your baseline. The next scan will show what changed."}
        </p>
      ) : (
        <div className="flex flex-col gap-2 mt-2">
          {visible.map(renderChange)}
          {changes.length > 6 ? (
            <button type="button" className="btn btn-ghost mt-1 self-start text-xs" aria-expanded={showAll} onClick={() => setShowAll((value) => !value)}>
              {showAll ? "Show fewer changes" : `Show all ${changes.length} changes`}
            </button>
          ) : null}
        </div>
      )}
      {acknowledged.length > 0 ? (
        <div className="mt-2 flex flex-col gap-2">
          <button type="button" className="btn btn-ghost min-h-11 self-start text-xs sm:min-h-8" aria-expanded={showAcknowledged} onClick={() => setShowAcknowledged((value) => !value)}>
            {showAcknowledged ? "Hide" : "Show"} {acknowledged.length} already seen
          </button>
          {showAcknowledged ? acknowledged.map(renderChange) : null}
        </div>
      ) : null}
    </section>
  );
}

const TONE_META = {
  new: { label: "NEWLY DETECTED", badgeClass: "radar-badge radar-badge-new" },
  spread: { label: "MORE REPOS", badgeClass: "radar-badge radar-badge-spread" },
  removed: { label: "NOT DETECTED", badgeClass: "radar-badge radar-badge-gone" },
} as const;

function DeltaCard({
  entry,
  scope,
  tone,
  aiConfigured,
  record,
  acknowledged = false,
  onChange,
}: {
  entry: DiffEntry;
  scope: RepoInsightScope;
  tone: "new" | "spread" | "removed";
  aiConfigured: boolean;
  record?: LabRecordSummary;
  acknowledged?: boolean;
  onChange: () => void;
}) {
  const [explanation, setExplanation] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState(false);
  const toast = useToast();
  const detailsId = useId();
  const labRepo = record?.repoName ?? entry.repos[0];
  const labState = useLab(entry.id, labRepo, !!record);

  async function explain() {
    setOpen(true);
    if (tone === "removed" || explanation || loading) return;
    setLoading(true);
    try {
      const res = await fetch("/api/capability/explain", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ deltaId: entry.id, scope }),
      });
      const body = (await res.json()) as { markdown?: string; error?: string };
      if (!res.ok) throw new Error(body.error || "Explain failed");
      setExplanation(body.markdown ?? "_No explanation available._");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Explain failed");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="card radar-card" style={{ padding: "12px 14px" }}>
      <div className="flex flex-wrap items-center gap-3">
        <span className={TONE_META[tone].badgeClass}>{TONE_META[tone].label}</span>
        <div className="flex-1 min-w-0">
          <div className="text-sm font-medium text-text">
            {entry.label}
          </div>
          <div className="text-xs mt-0.5 text-text-subtle">
            {AREA_LABEL[entry.area]} ·{" "}
            {tone === "spread"
              ? `${entry.fromRepoCount} → ${entry.toRepoCount} repos`
              : `${entry.repos.length} repo${entry.repos.length === 1 ? "" : "s"}`}
            {entry.repos.length > 0 && <> · {entry.repos.slice(0, 4).join(", ")}{entry.repos.length > 4 ? "…" : ""}</>}
          </div>
        </div>
          <div className="ml-auto flex w-full shrink-0 items-center justify-end gap-1 sm:w-auto">
            {tone !== "removed" ? <AcknowledgeButton kind="capability" id={entry.id} label={entry.label} watermark={entry.toRepoCount ?? entry.repos.length} acknowledged={acknowledged} onDone={onChange} /> : null}
            <button
              type="button"
              className="btn btn-ghost min-h-11 text-xs sm:min-h-8"
              aria-label={`${open ? "Hide" : "Show"} details for ${entry.label}`}
              aria-expanded={open}
              aria-controls={detailsId}
              onClick={() => (open ? setOpen(false) : void explain())}
            >
              <CircleHelp size={12} />
              {loading ? "Thinking…" : open ? "Hide details" : "Details"}
            </button>
          </div>
      </div>
      {open && (
        <div id={detailsId} className="lab-panel-enter border-t mt-3 pt-3 text-xs" style={{ borderColor: "var(--border)", color: "var(--text-muted)" }}>
          {entry.evidence.length > 0 ? <div className="mb-3">
            <h4 className="mb-1 font-medium text-text">{tone === "removed" ? "Evidence from the previous scan" : "Detected in"}</h4>
            <ul className="space-y-1 break-words font-mono text-xs">{entry.evidence.map((path) => <li key={path}>{path}</li>)}</ul>
          </div> : null}
          {tone === "removed" ? <p>Not detected when the previous repos were rescanned. Check the earlier evidence before treating this as a removal.</p> : <>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <span>Lab in {labRepo}</span>
            <LabButton onClick={() => void labState.toggle()} label={labState.label} done={labState.lab?.done ?? record?.done} loading={labState.loading} />
          </div>
          {loading ? (
            <span className="text-text-subtle">Gathering evidence…</span>
          ) : explanation ? (
            <>
              {!aiConfigured && (
                <p className="mb-2 text-[11px] text-text-subtle">
                  Showing commit evidence. AI explanations are unavailable.
                </p>
              )}
              <SimpleMarkdown text={explanation} compact />
            </>
          ) : null}
          </>}
        </div>
      )}
      <LabSlot state={labState} aiConfigured={aiConfigured} />
    </div>
  );
}

function Coverage({ snapshot }: { snapshot: CapabilitySnapshot }) {
  const rolls = Object.values(snapshot.signals);
  const maxRepos = Math.max(1, ...rolls.map((r) => r.repos.length));
  const byArea = AREA_ORDER.map((area) => ({
    area,
    items: rolls.filter((r) => r.area === area).sort((a, b) => b.repos.length - a.repos.length || b.count - a.count),
  })).filter((g) => g.items.length > 0);

  return (
    <section>
      <SectionTitle icon={<Boxes size={15} />} title="Stack coverage">
        What your repos depend on, by area
      </SectionTitle>
      <div className="flex flex-col gap-4 mt-2">
        {byArea.map((group) => (
          <div key={group.area}>
            <div className="text-[11px] font-medium tracking-tight mb-1.5 text-text-subtle">
              {AREA_LABEL[group.area]}
            </div>
            <div className="flex flex-col gap-1">
              {group.items.map((item) => (
                <details
                  key={item.id}
                  className="group"
                >
                  <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 sm:min-h-8 [&::-webkit-details-marker]:hidden">
                  <ChevronRight size={12} className="shrink-0 transition-transform group-open:rotate-90" aria-hidden />
                  <div className="text-xs w-24 sm:w-40 shrink-0 break-words text-text">
                    {item.label}
                  </div>
                  <div className="flex-1 h-3 rounded overflow-hidden bg-bg-muted" aria-hidden>
                    <div
                      className="radar-bar-fill"
                      style={{ width: `${(item.repos.length / maxRepos) * 100}%` }}
                    />
                  </div>
                  <div className="text-[11px] w-16 text-right shrink-0 text-text-subtle">
                    {item.repos.length} repo{item.repos.length === 1 ? "" : "s"}
                  </div>
                  </summary>
                  <ul className="mb-2 flex flex-wrap gap-x-3 pl-5 text-xs">
                    {item.repos.map((repo) => <li key={repo}><Link href={`/repos/${encodeURIComponent(repo)}`} className="inline-flex min-h-11 items-center text-accent hover:underline sm:min-h-8">{repo}</Link></li>)}
                  </ul>
                </details>
              ))}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

function DriftPanel({
  drift,
  acknowledged,
  aiConfigured,
  snapshot,
  onChange,
}: {
  drift: DriftEntry[];
  acknowledged: AcknowledgedDrift[];
  aiConfigured: boolean;
  snapshot: CapabilitySnapshot;
  onChange: () => void;
}) {
  const { records } = useLabRecords();
  const [showAcknowledged, setShowAcknowledged] = useState(false);

  return (
    <section>
      <SectionTitle icon={<Activity size={15} />} title="Knowledge drift">
        Old or unavailable authorship history. Review the signal or refresh your knowledge with a lab.
      </SectionTitle>
      <div className="flex flex-col gap-2 mt-2">
        {drift.map((d) => (
          <DriftRow
            key={d.id}
            d={d}
            aiConfigured={aiConfigured}
            record={records.find((record) => record.signalId === d.id && snapshot.signals[d.id]?.repos.includes(record.repoName))}
            repoName={snapshot.signals[d.id]?.repos[0]}
            onChange={onChange}
          />
        ))}

        {drift.length === 0 && acknowledged.length > 0 && (
          <div className="text-xs text-text-subtle px-1">
            Nothing new since you last looked.
          </div>
        )}

        {/* Acknowledged rows stay reachable. A surface that can hide things but
            not show them again teaches people not to press the hide button. */}
        {acknowledged.length > 0 && (
          <>
            <button
              type="button"
              className="btn btn-ghost min-h-11 text-xs self-start sm:min-h-8"
              aria-expanded={showAcknowledged}
              onClick={() => setShowAcknowledged((v) => !v)}
            >
              {showAcknowledged ? "Hide" : "Show"} {acknowledged.length} already seen
            </button>
            {showAcknowledged &&
              acknowledged.map((d) => (
                <DriftRow
                  key={d.id}
                  d={d}
                  aiConfigured={aiConfigured}
                  record={records.find((record) => record.signalId === d.id && snapshot.signals[d.id]?.repos.includes(record.repoName))}
                  repoName={snapshot.signals[d.id]?.repos[0]}
                  acknowledged
                  onChange={onChange}
                />
              ))}
          </>
        )}
      </div>
    </section>
  );
}

function DriftRow({
  d,
  aiConfigured,
  record,
  repoName,
  acknowledged = false,
  onChange,
}: {
  d: DriftEntry;
  aiConfigured: boolean;
  record?: LabRecordSummary;
  repoName?: string;
  acknowledged?: boolean;
  onChange: () => void;
}) {
  const labRepo = record?.repoName ?? repoName;
  const labState = useLab(d.id, labRepo, !!record);
  return (
    <div
      className="card radar-card flex flex-col"
      style={{ padding: "10px 14px", opacity: acknowledged ? 0.6 : undefined }}
    >
      <div className="flex flex-wrap items-center gap-3">
        <Clock size={14} className="shrink-0 text-warning" />
        <div className="flex-1 min-w-0">
          <div className="text-sm text-text">{d.label}</div>
          <div className="text-xs mt-0.5 text-text-subtle">
            {d.daysSinceMine === null
              ? "No recorded authorship available"
              : `${d.daysSinceMine} days since your last recorded change`}
            {d.repoDelta > 0 && <> · now in {d.repoDelta} more repo{d.repoDelta === 1 ? "" : "s"} ({d.repoCount} total)</>}
          </div>
          {labRepo ? <div className="mt-1 text-xs text-text-subtle">Lab in {labRepo}</div> : null}
        </div>
        <div className="ml-auto flex w-full flex-wrap items-center justify-end gap-1 sm:w-auto">
        <AcknowledgeButton
          kind="capability"
          id={d.id}
          label={d.label}
          watermark={d.repoCount}
          acknowledged={acknowledged}
          onDone={onChange}
        />
        </div>
        <LabButton
          onClick={() => void labState.toggle()}
          label={labState.label}
          done={labState.lab?.done ?? record?.done}
          loading={labState.loading}
        />
      </div>
      <LabSlot state={labState} aiConfigured={aiConfigured} />
    </div>
  );
}

/**
 * Every lab you've generated, in one place: open the note, jump into the
 * workspace, see what's done. Answers "which labs do I already have?" without
 * hunting through signals.
 */
function LabsSection() {
  const { records, error, isLoading, mutate } = useLabRecords();
  const toast = useToast();
  if (error) return <FetchError message={error.message} onRetry={() => void mutate()} />;
  if (isLoading) return <SkeletonRows count={2} height={44} variant="list" />;
  if (records.length === 0) return <p className="text-xs text-text-muted">No saved labs yet. Open a signal&apos;s details or Knowledge drift, then choose Build lab.</p>;

  return (
    <section>
      <SectionTitle icon={<GraduationCap size={15} />} title="Your labs">
        Saved labs across all repos. Open a lab to continue or use its workspace.
      </SectionTitle>
      <div className="flex flex-col gap-1.5 mt-2">
        {records.map((r) => (
          <div key={r.category} className="card radar-card flex items-center gap-3" style={{ padding: "8px 14px" }}>
            {r.done ? (
              <CheckCircle2 size={14} className="shrink-0 text-success" aria-label="Done" />
            ) : (
              <Circle size={14} className="shrink-0 text-text-subtle" aria-label="In progress" />
            )}
            <div className="flex-1 min-w-0">
              {/* Title opens the live experience (lab + tutor + workspace);
                  the panel's own "Learnings" link covers the static note. */}
              <Link
                href={`/repos/learn/${encodeURIComponent(r.repoName)}?lab=${encodeURIComponent(r.signalId)}`}
                className="text-sm hover:underline text-text"
              >
                {r.label} <span className="text-text-subtle">in {r.repoName}</span>
              </Link>
              <div className="text-[11px] text-text-subtle">
                {formatShortDate(Date.parse(r.generatedAt))}
                {r.source !== "ai" && " · evidence-only"}
                {r.done && r.completedAt && ` · completed ${formatShortDate(Date.parse(r.completedAt))}`}
              </div>
            </div>
            {r.hasWorkspace && (
              <button
                type="button"
                className="btn btn-ghost text-xs shrink-0"
                style={{ padding: "4px 8px" }}
                onClick={() => void openLabWorkspaceInCursor(r.category, toast)}
                title="Open the lab workspace in Cursor"
              >
                <SquareArrowOutUpRight size={12} /> Workspace
              </button>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}

function SectionTitle({ icon, title, children }: { icon: React.ReactNode; title: string; children?: React.ReactNode }) {
  return (
    <div>
      <h3 className="flex items-center gap-2 text-sm font-semibold text-text">
        <span className="text-accent">{icon}</span>
        {title}
      </h3>
      {children && (
        <div className="text-xs mt-0.5 text-text-subtle">
          {children}
        </div>
      )}
    </div>
  );
}
