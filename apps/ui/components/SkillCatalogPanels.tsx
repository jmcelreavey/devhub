"use client";

import { useState, type CSSProperties } from "react";
import Link from "@/lib/navigation";
import { useClientMounted } from "@/lib/hooks/use-client-mounted";
import {
  SKILL_SOURCE_FILTER_OPTIONS,
  type AiToolsMeta,
  type SkillListItem,
  type SkillSourceFilter,
} from "../../../packages/shared/ui-lib/skills/api-types";
import {
  localCatalogStatusLabel,
  type ManagedCatalogRow,
} from "@/lib/managed/catalog-rows";

export function SkillUpstreamBanner(props: {
  aiTools: AiToolsMeta | null;
  lastCommit: string | null;
  refreshing?: boolean;
  onChange?: () => Promise<void>;
}) {
  const { aiTools, lastCommit, refreshing } = props;
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  if (!aiTools) return null;

  async function toggle() {
    if (!aiTools) return;
    setSaving(true); setError(""); setMessage("");
    try {
      const response = await fetch("/api/skills/upstream", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ enabled: !aiTools.syncEnabled }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Couldn’t change the upstream source.");
      setMessage(result.enabled ? "Enabled. Sync skills to restore upstream copies to your tools." : `${result.archived} unchanged copies archived.${result.preserved.length ? ` ${result.preserved.length} edited or separately managed copies kept.` : ""}`);
      await props.onChange?.();
    } catch (failure) { setError(failure instanceof Error ? failure.message : "Couldn’t change the upstream source."); }
    finally { setSaving(false); }
  }

  const control = props.onChange ? <div className="mb-2 flex flex-wrap items-center gap-2 text-xs"><span className="font-medium">ai-tools upstream</span><span className="badge badge-muted">{aiTools.syncEnabled ? "Enabled" : "Disabled"}</span><button type="button" className="btn btn-ghost text-xs" disabled={saving || refreshing} onClick={() => void toggle()}>{saving ? "Saving…" : aiTools.syncEnabled ? "Disable upstream skills" : "Enable upstream skills"}</button>{message ? <span role="status" className="text-text-muted">{message}</span> : null}{error ? <span role="alert" className="text-danger">{error}</span> : null}</div> : null;

  if (!aiTools.syncEnabled) {
    return (
      <div>{control}<p className="text-xs mb-2 text-text-muted">Upstream skills are parked. Shared skills, vendor skills and enabled plugins still sync. Enable and sync to restore upstream copies.</p></div>
    );
  }

  if (!aiTools.available) {
    if (!aiTools.configured) {
      return (
        <div>{control}<p className="text-xs mb-2" style={{ color: "var(--text-subtle)", lineHeight: 1.5 }}>
          Optional: link an ai-tools checkout by setting <code>AI_TOOLS_ROOT</code>. DevHub works without it.
        </p></div>
      );
    }
    return (
      <div>{control}<p className="text-xs mb-2" style={{ color: "var(--text-muted)", lineHeight: 1.5 }}>
        ai-tools not found at <code>{aiTools.root}</code> - clone the repo or set{" "}
        <code>AI_TOOLS_ROOT</code>. Only DevHub skills will sync until then.
      </p></div>
    );
  }

  return (
    <div>{control}<p className="text-xs mb-2" style={{ color: "var(--text-subtle)", lineHeight: 1.5 }}>
      Upstream: <code>{aiTools.path ?? aiTools.root}</code>
      {refreshing ? (
        <> · fetching latest skills…</>
      ) : lastCommit ? (
        <>
          {" "}
          · <code>{lastCommit}</code>
        </>
      ) : null}
    </p><p className="mb-3 text-xs text-text-subtle">Disabling archives unchanged upstream copies from local tools. Edited copies are kept.</p></div>
  );
}

export function CatalogSourceFilterBar<T extends string>(props: {
  ariaLabel: string;
  options: ReadonlyArray<{ id: T; label: string }>;
  counts: Record<T, number> & { all: number };
  filter: T;
  onFilterChange: (filter: T) => void;
  loading?: boolean;
}) {
  const mounted = useClientMounted();
  const countLabel = (id: T) => {
    if (!mounted) return "-";
    if (props.loading && props.counts.all === 0 && id !== ("all" as T)) return "…";
    return String(props.counts[id]);
  };

  return (
    <div className="flex gap-1 flex-wrap" role="group" aria-label={props.ariaLabel}>
      {props.options.map(({ id, label }) => (
        <button
          key={id}
          type="button"
          className={`btn btn-ghost text-xs ${props.filter === id ? "active" : ""}`}
          aria-pressed={props.filter === id}
          disabled={props.loading && props.counts.all === 0}
          onClick={() => props.onFilterChange(id)}
        >
          {label} ({countLabel(id)})
        </button>
      ))}
    </div>
  );
}

export function SkillSourceFilterBar(props: {
  counts: Record<SkillSourceFilter, number>;
  filter: SkillSourceFilter;
  onFilterChange: (filter: SkillSourceFilter) => void;
  loading?: boolean;
}) {
  return (
    <CatalogSourceFilterBar
      ariaLabel="Filter skills by source"
      options={SKILL_SOURCE_FILTER_OPTIONS}
      counts={props.counts}
      filter={props.filter}
      onFilterChange={props.onFilterChange}
      loading={props.loading}
    />
  );
}

export function SkillRowBadges(props: {
  source?: SkillListItem["source"];
  overridesUpstream?: boolean;
}) {
  return (
    <>
      {props.source === "ai-tools" && (
        <span className="badge badge-muted" style={{ fontSize: "9px", padding: "1px 5px" }}>
          ai-tools
        </span>
      )}
      {props.source === "devhub" && (
        <span className="badge badge-muted" style={{ fontSize: "9px", padding: "1px 5px" }}>
          DevHub
        </span>
      )}
      {props.source?.startsWith("plugin:") && (
        <Link
          href={`/plugins?plugin=${encodeURIComponent(props.source.slice("plugin:".length))}`}
          className="badge badge-muted"
          style={{ fontSize: "9px", padding: "1px 5px" }}
          aria-label={`Manage plugin ${props.source.slice("plugin:".length)}`}
          title={`Contributed by the ${props.source.slice("plugin:".length)} plugin (read-only)`}
        >
          {props.source.slice("plugin:".length)}
        </Link>
      )}
      {props.overridesUpstream && (
        <span
          style={{
            fontSize: "9px",
            padding: "1px 5px",
            borderRadius: "3px",
            background: "var(--bg-elevated)",
            color: "var(--text-muted)",
            fontWeight: 500,
          }}
          title="DevHub copy replaces the same-named ai-tools skill on sync"
        >
          overrides ai-tools
        </span>
      )}
    </>
  );
}

const migrationBadgeStyle: CSSProperties = {
  fontSize: "9px",
  padding: "1px 5px",
  borderRadius: "3px",
  background: "var(--accent-dim)",
  color: "var(--accent-text, var(--accent))",
  fontWeight: 600,
};

export function ManagedRowBadges(props: { row: ManagedCatalogRow }) {
  const { row } = props;
  if (row.kind === "local-only") {
    return (
      <>
        <span className="badge badge-muted" style={{ fontSize: "9px", padding: "1px 5px" }}>
          local only
        </span>
        <span style={migrationBadgeStyle}>{localCatalogStatusLabel(row.candidate.status)}</span>
      </>
    );
  }
  const skillItem = "source" in row.item ? row.item : null;
  return (
    <>
      {skillItem ? (
        <SkillRowBadges source={skillItem.source} overridesUpstream={skillItem.overridesUpstream} />
      ) : (
        <span className="badge badge-muted" style={{ fontSize: "9px", padding: "1px 5px" }}>
          DevHub
        </span>
      )}
      {row.localCandidate ? (
        <span style={migrationBadgeStyle} title="Local copy differs from catalog">
          {localCatalogStatusLabel(row.localCandidate.status)}
        </span>
      ) : null}
    </>
  );
}

const AGENT_FILTER_OPTIONS = [
  { id: "all" as const, label: "All" },
  { id: "local" as const, label: "Local" },
];

export function AgentLocalFilterBar(props: {
  counts: { all: number; local: number };
  filter: "all" | "local";
  onFilterChange: (filter: "all" | "local") => void;
  loading?: boolean;
}) {
  return (
    <CatalogSourceFilterBar
      ariaLabel="Filter agents by source"
      options={AGENT_FILTER_OPTIONS}
      counts={props.counts}
      filter={props.filter}
      onFilterChange={props.onFilterChange}
      loading={props.loading}
    />
  );
}
