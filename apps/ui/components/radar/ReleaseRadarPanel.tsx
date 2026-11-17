"use client";

/**
 * Where the estate disagrees with itself about a dependency's major version.
 *
 * A second panel on /radar rather than its own route: it answers the same shape
 * of question as capability drift — "what changed across my repos, and what
 * should I do about it" — and a separate page would split attention and
 * duplicate the scan controls for no gain.
 */
import { useState } from "react";
import { Boxes, ChevronRight } from "lucide-react";
import { useLive } from "@/lib/hooks/use-fetch";
import { AcknowledgeButton } from "./AcknowledgeButton";
import { FetchError, SkeletonRows } from "@/components";
import Link from "@/lib/navigation";
import { formatShortDate } from "@/lib/format-date";
import type { RepoInsightScope } from "@/components/repos/RepoScopeFilter";

interface LineUsage {
  line: string;
  repos: string[];
}

interface Advisory {
  id: string;
  name: string;
  latestLine: string;
  lines: LineUsage[];
  behindRepos: string[];
  spread: number;
  devOnly: boolean;
  repoCount: number;
}

interface ReleasePayload {
  advisories: Advisory[];
  acknowledged: Array<Advisory & { acknowledgedAt: string }>;
  acknowledgedCount: number;
  reposWithManifests: number;
  reposScanned: number;
  manifestsRead: number;
  scannedAt: string;
}

function AdvisoryRow({
  a,
  acknowledged = false,
  onChange,
}: {
  a: Advisory;
  acknowledged?: boolean;
  onChange: () => void;
}) {
  const [open, setOpen] = useState(false);

  return (
    <div
      className="card radar-card flex flex-col"
      style={{ padding: "10px 14px", opacity: acknowledged ? 0.6 : undefined }}
    >
      <div className="flex flex-wrap items-center gap-3">
        <Boxes size={14} className="shrink-0 text-accent" />
        <div className="flex-1 min-w-0">
          <div className="text-sm text-text flex items-center gap-2">
            <span className="font-mono">{a.name}</span>
            {a.devOnly && <span className="text-[10px] text-text-muted uppercase">dev</span>}
          </div>
          <div className="text-xs mt-0.5 text-text-subtle">
            {a.behindRepos.length} of {a.repoCount} repo{a.repoCount === 1 ? "" : "s"} below{" "}
            <span className="font-mono">v{a.latestLine}</span> · {a.lines.length} major version lines
          </div>
        </div>
        <div className="ml-auto flex w-full items-center justify-end gap-1 sm:w-auto">
        <button
          type="button"
          className="btn btn-ghost min-h-11 text-xs shrink-0 sm:min-h-8"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          aria-label={`${open ? "Hide" : "Show"} repos for ${a.name}`}
        >
          <ChevronRight
            size={13}
            style={{ transform: open ? "rotate(90deg)" : undefined, transition: "transform .15s" }}
          />
          Repos
        </button>
        <AcknowledgeButton
          kind="release"
          id={a.id}
          label={a.name}
          watermark={a.behindRepos.length}
          acknowledged={acknowledged}
          onDone={onChange}
        />
        </div>
      </div>

      {open && (
        <div className="mt-2 pl-6 flex flex-col gap-1">
          {a.lines.map((usage) => (
            <div key={usage.line} className="text-xs flex gap-2">
              {/* The newest line names the repo to copy the upgrade from — the
                  most useful thing on the row, so it is styled to stand out. */}
              <span
                className={`font-mono shrink-0 w-14 ${
                  usage.line === a.latestLine ? "text-success" : "text-text-muted"
                }`}
              >
                v{usage.line}
              </span>
              <span className="flex flex-wrap gap-x-3 text-text-subtle">{usage.repos.map((repo) => <Link key={repo} href={`/repos/${encodeURIComponent(repo)}`} className="inline-flex min-h-11 items-center text-accent hover:underline sm:min-h-8">{repo}</Link>)}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function ReleaseRadarPanel({ scope = "all" }: { scope?: RepoInsightScope } = {}) {
  const { data, error, mutate } = useLive<ReleasePayload>(`/api/radar/releases?scope=${scope}`, {
    refreshInterval: 0,
    revalidateOnFocus: false,
  });
  const [showAcknowledged, setShowAcknowledged] = useState(false);

  if (error) return <FetchError message={error.message} onRetry={() => void mutate()} />;
  if (!data) return <SkeletonRows count={3} height={44} variant="list" />;
  const { advisories, acknowledged } = data;

  return (
    <div className="flex flex-col gap-2 mt-2">
      <p className="text-xs text-text-subtle">
        {data.reposWithManifests} of {data.reposScanned} local repos contributed {data.manifestsRead} manifests
        {data.scannedAt ? ` · checked ${formatShortDate(Date.parse(data.scannedAt))}` : ""}.
        {" "}The highest major version used in these repos is the reference.
      </p>
      {advisories.length === 0 && acknowledged.length === 0 ? <p className="text-xs text-text-muted">
        {data.reposWithManifests === 0 ? "No supported dependency manifests found. Clone the repos locally to compare their declared versions." : "No major version differences detected in these manifests."}
      </p> : null}
      {advisories.length === 0 && acknowledged.length > 0 && (
        <div className="text-xs text-text-subtle px-1">Nothing new since you last looked.</div>
      )}

      {advisories.map((a) => (
        <AdvisoryRow key={a.id} a={a} onChange={() => void mutate()} />
      ))}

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
            acknowledged.map((a) => (
              <AdvisoryRow key={a.id} a={a} acknowledged onChange={() => void mutate()} />
            ))}
        </>
      )}
    </div>
  );
}
