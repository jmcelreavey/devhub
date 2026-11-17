"use client";
import { useJiraTransition } from "@/lib/hooks/use-jira-transition";

/**
 * Compact hop-around chips for cards (tasks, calendar, PRs).
 * Shows linked notes + related entities with clear icons — always visible
 * when present, not buried in hover chrome.
 *
 * Dedupes against the host card: e.g. a task row with a JiraKeyChip should
 * not also show a jira entity chip for the same key, and companion notes
 * should not re-echo the full task title.
 */

import { useEffect, useMemo, useState, type CSSProperties, type MouseEvent } from "react";
import Link from "@/lib/navigation";
import { useRouter } from "@/lib/navigation";
import {
  Calendar,
  ExternalLink,
  FileText,
  FolderGit2,
  GitPullRequest,
  ListTodo,
  PenTool,
  Tag,
  Ticket,
  X,
} from "lucide-react";
import type { EntityKind, EntityRef } from "../../../packages/shared/ui-lib/entity-note";
import {
  canonicalizeEntityRef,
  defaultHrefForRef,
  entityKey,
  extractTags,
  mergeEntityRefs,
} from "../../../packages/shared/ui-lib/entity-note";
import { ContextMenu, useContextMenu, type ContextMenuGroup } from "@/components/shell/ContextMenu";
import { useTagMenuGroup } from "@/lib/hooks/use-tag-menu";
import { buildEntityRefMenuGroups } from "@/lib/entity-ref-menu";
import { openInBrowser } from "@/lib/desktop/bridge";
import { repoLinkMatches } from "../../../packages/shared/ui-lib/repos/repo-link-match";
import { repoColorIndex, shortRepoName } from "../../../packages/shared/ui-lib/repos/repo-chip";
import { JiraTransitionModal } from "@/components/jira/JiraTransitionModal";
import { copyTextAndToast } from "@/lib/pr-slack";
import { useToast } from "@/lib/hooks/use-toast";
import { RepoChipStatus } from "@/components/repos/RepoChipStatus";

interface EntityLinksPayload {
  notes: EntityRef[];
  related: EntityRef[];
  taskAliases?: Record<string, EntityRef>;
}

export const KIND_ICON: Record<EntityKind, typeof FileText> = {
  note: FileText,
  diagram: PenTool,
  task: ListTodo,
  calendar: Calendar,
  meeting: Calendar,
  pr: GitPullRequest,
  jira: Ticket,
  repo: FolderGit2,
  tag: Tag,
};

const NOTE_LABEL_MAX = 28;
const CHIP_LIMIT = 4;

/**
 * Read-only chips for links that belong to a whole list rather than one row —
 * a section header, not a card. No remove control: these stand for links held
 * by every row underneath, and one X could not sensibly unlink them all.
 */

function repoChipStyle(ref: EntityRef): CSSProperties | undefined {
  if (ref.kind !== "repo") return undefined;
  return { ["--repo-chip-tint" as string]: `var(--repo-color-${repoColorIndex(ref.id || ref.label || "")})` } as CSSProperties;
}

export function SharedEntityChips({
  refs,
  label,
  className,
  max,
}: {
  refs: readonly EntityRef[];
  /** Screen-reader name, e.g. "Shared by every backlog item". */
  label: string;
  className?: string;
  /** Show at most this many chips; the rest collapse into a "+N" chip. */
  max?: number;
}) {
  if (refs.length === 0) return null;
  const limit = max !== undefined && max >= 1 ? max : refs.length;
  const shown = refs.slice(0, limit);
  const rest = refs.slice(limit);
  return (
    <ul className={`entity-link-chips ${className ?? ""}`.trim()} aria-label={label}>
      {shown.map((ref) => {
        const Icon = KIND_ICON[ref.kind] ?? ExternalLink;
        const target = defaultHrefForRef(ref);
        const text = chipDisplayLabel(ref);
        const external = !!target && /^https?:\/\//i.test(target);
        const inner = (
          <>
            <Icon size={10} aria-hidden />
            <span>{text}</span>
            {ref.kind === "repo" ? <RepoChipStatus repoId={ref.id} /> : null}
            {external ? <ExternalLink size={9} aria-hidden className="entity-link-chip-out" /> : null}
          </>
        );
        return (
          <li key={entityKey(ref)} data-entity-chip="">
            {target ? (
              <Link
                href={target}
                className="entity-link-chip"
                data-entity-chip=""
                data-kind={ref.kind}
                data-repo-color={ref.kind === "repo" ? String(repoColorIndex(ref.id || ref.label || "")) : undefined}
                style={repoChipStyle(ref)}
                title={ref.label || text}
                {...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
              >
                {inner}
              </Link>
            ) : (
              <span
                className="entity-link-chip"
                data-entity-chip=""
                data-kind={ref.kind}
                data-repo-color={ref.kind === "repo" ? String(repoColorIndex(ref.id || ref.label || "")) : undefined}
                style={repoChipStyle(ref)}
              >
                {inner}
              </span>
            )}
          </li>
        );
      })}
      {rest.length > 0 ? (
        <li>
          <span
            className="entity-link-chip entity-link-chip-more"
            data-entity-chip=""
            title={rest.map((ref) => chipDisplayLabel(ref)).join(", ")}
            aria-label={`${rest.length} more: ${rest.map((ref) => chipDisplayLabel(ref)).join(", ")}`}
          >
            +{rest.length}
          </span>
        </li>
      ) : null}
    </ul>
  );
}

function normalizeLabel(s: string): string {
  return s.replace(/\s+/g, " ").trim().toLowerCase();
}

/** Strip a ticket key the host card already displays, then tidy whitespace. */
function stripKey(text: string, key: string | undefined): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!key) return clean;
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return clean.replace(new RegExp(`\\b${escaped}\\b`, "gi"), " ").replace(/\s+/g, " ").trim();
}

function resolveTaskAlias(ref: EntityRef, aliases: EntityLinksPayload["taskAliases"]): EntityRef {
  return ref.kind === "task" && aliases && Object.hasOwn(aliases, ref.id) ? aliases[ref.id] : ref;
}

function refKey(ref: EntityRef): string {
  return entityKey(ref);
}

/** Hide chips the host row already shows (title Jira pill, inline #tags, companion note glyph). */
export function isRedundantChip(
  ref: EntityRef,
  opts: {
    suppressJiraKey?: string;
    hostTags?: string[];
    hideCompanionNotes?: boolean;
    suppressRepo?: string;
    suppressKeys?: ReadonlySet<string>;
  },
): boolean {
  if (opts.suppressKeys?.has(entityKey(ref))) return true;
  if (opts.suppressRepo && ref.kind === "repo" && repoLinkMatches(ref.id, opts.suppressRepo, null)) {
    return true;
  }
  if (
    opts.suppressJiraKey &&
    ref.kind === "jira" &&
    ref.id.toUpperCase() === opts.suppressJiraKey.toUpperCase()
  ) {
    return true;
  }
  if (ref.kind === "tag") {
    const id = ref.id.replace(/^#/, "").toLowerCase();
    if ((opts.hostTags ?? []).some((t) => t.toLowerCase() === id)) return true;
  }
  if (opts.hideCompanionNotes && ref.kind === "note" && ref.id.startsWith("task-notes/")) {
    return true;
  }
  return false;
}


/** Short chip text — avoid repeating the host title / ticket key. */
export function chipDisplayLabel(
  ref: EntityRef,
  opts?: { suppressJiraKey?: string; hostLabel?: string },
): string {
  let label = stripKey(ref.label || ref.id || "", opts?.suppressJiraKey);

  if (ref.kind === "note") {
    // Companion task notes sit under the row title — never re-echo it / the key.
    if (ref.id.startsWith("task-notes/")) return "Note";
    if (!label || /^(task )?note$/i.test(label)) return "Note";
    if (opts?.hostLabel) {
      const host = normalizeLabel(stripKey(opts.hostLabel, opts.suppressJiraKey));
      // An echo of the host title (whole or leading fragment) adds nothing.
      if (host === normalizeLabel(label)) return "Note";
      if (label.length >= 12 && host.includes(normalizeLabel(label))) return "Note";
    }
    // Prefer a short basename over a long vault path echo.
    if (label.includes("/")) label = label.split("/").pop() || label;
    if (label.length > NOTE_LABEL_MAX) return `${label.slice(0, NOTE_LABEL_MAX - 1)}…`;
    return label || "Note";
  }

  if (ref.kind === "diagram") {
    if (label.includes("/")) label = label.split("/").pop() || label;
    if (label.length > NOTE_LABEL_MAX) return `${label.slice(0, NOTE_LABEL_MAX - 1)}…`;
    return label || "Diagram";
  }

  if (ref.kind === "repo") {
    return shortRepoName(label || ref.id) || "Repo";
  }

  if (
    ref.kind === "jira" &&
    opts?.suppressJiraKey &&
    ref.id.toUpperCase() === opts.suppressJiraKey.toUpperCase()
  ) {
    return opts.suppressJiraKey;
  }

  return label || ref.id;
}

export function EntityLinkChips({
  kind,
  id,
  date,
  label,
  href,
  meetingTitle,
  prRepo,
  prNumber,
  /** Extra refs known client-side (e.g. task.links) shown immediately. */
  seed,
  /** Hide canonical note links when the host already has a note action. */
  showNotes = true,
  /** When set, hide jira chips for this key (host already shows a copy badge). */
  suppressJiraKey,
  hostTags,
  hideCompanionNotes,
  /** When set, hide repo chips for this repo — the surface already is that repo. */
  suppressRepo,
  /** Links the surrounding list already shows once in its header. */
  suppressRefs,
  maxVisible = CHIP_LIMIT,
  onRemoveSeed,
  className,
  onHostContextMenu,
}: {
  kind: EntityKind;
  id: string;
  date?: string;
  label?: string;
  href?: string;
  meetingTitle?: string;
  prRepo?: string;
  prNumber?: number;
  seed?: EntityRef[];
  showNotes?: boolean;
  suppressJiraKey?: string;
  hostTags?: string[];
  hideCompanionNotes?: boolean;
  suppressRepo?: string;
  suppressRefs?: readonly EntityRef[];
  maxVisible?: number;
  onRemoveSeed?: (ref: EntityRef) => void | Promise<void>;
  className?: string;
  /** When set, tag chips delegate right-click to the host row menu (chip parity). */
  onHostContextMenu?: (e: MouseEvent, ref: EntityRef) => void;
}) {
  const suppressKey = (suppressRefs ?? []).map(refKey).join("|");
  const suppressKeys = useMemo(
    () => new Set(suppressKey ? suppressKey.split("|") : []),
    [suppressKey],
  );
  const seedKey = JSON.stringify(seed ?? []);
  const [data, setData] = useState<EntityLinksPayload | null>(
    seed?.length ? { notes: [], related: seed } : null,
  );
  // Display current task refs, but unlink the ID actually stored on the host.
  const storedSeeds = useMemo(() => new Map(
    (JSON.parse(seedKey) as EntityRef[]).map((ref) => {
      const resolved = resolveTaskAlias(ref, data?.taskAliases);
      return [refKey(canonicalizeEntityRef(resolved) ?? resolved), ref];
    }),
  ), [seedKey, data?.taskAliases]);
  const [expanded, setExpanded] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  const router = useRouter();
  const toast = useToast();
  const move = useJiraTransition();
  const [jiraStateKey, setJiraStateKey] = useState<string | null>(null);
  const chipMenu = useContextMenu<EntityRef>();
  const chipTarget = chipMenu.target;
  const { group: chipTagsGroup, modal: chipTagsModal } = useTagMenuGroup({
    kind: chipTarget && chipTarget.kind !== "tag" ? chipTarget.kind : null,
    id: chipTarget?.id ?? "",
    label: chipTarget?.label,
    enabled: chipTarget !== null,
  });

  useEffect(() => {
    let cancelled = false;
    const params = new URLSearchParams({ kind, id });
    if (date) params.set("date", date);
    if (label) params.set("label", label);
    if (href) params.set("href", href);
    if (meetingTitle) params.set("meetingTitle", meetingTitle);
    if (prRepo) params.set("prRepo", prRepo);
    if (prNumber != null) params.set("prNumber", String(prNumber));

    void fetch(`/api/entity-links?${params}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((json: EntityLinksPayload | null) => {
        if (cancelled || !json) return;
        setData({
          notes: json.notes ?? [],
          taskAliases: json.taskAliases,
          related: mergeEntityRefs(
            (JSON.parse(seedKey) as EntityRef[]).map((ref) =>
              resolveTaskAlias(ref, json.taskAliases)),
            json.related ?? [],
          ),
        });
      })
      .catch(() => {
        /* keep seed */
      });
    return () => {
      cancelled = true;
    };
  }, [kind, id, date, label, href, meetingTitle, prRepo, prNumber, seedKey]);

  const chips: EntityRef[] = [];
  const seen = new Set<string>();
  for (const ref of mergeEntityRefs(
    showNotes ? (data?.notes ?? []) : [],
    data?.related ?? [],
  )) {
    const key = refKey(ref);
    if (seen.has(key)) continue;
    if (ref.kind === "tag") continue;
    if (ref.kind === kind && ref.id === id) continue;
    if (isRedundantChip(ref, {
      suppressJiraKey,
      hostTags: hostTags ?? extractTags(label ?? ""),
      hideCompanionNotes,
      suppressRepo,
      suppressKeys,
    })) {
      continue;
    }
    seen.add(key);
    chips.push(ref);
  }

  if (chips.length === 0) return null;

  const limit = Math.max(1, maxVisible);
  const hidden = expanded ? 0 : Math.max(0, chips.length - limit);
  const visible = hidden > 0 ? chips.slice(0, limit) : chips;

  const removeSeed = async (ref: EntityRef) => {
    if (!onRemoveSeed || removing) return;
    const key = refKey(ref);
    setRemoving(key);
    const previous = data;
    setData((prev) =>
      prev
        ? {
            ...prev,
            related: prev.related.filter((r) => refKey(r) !== key),
          }
        : prev,
    );
    try {
      await onRemoveSeed(storedSeeds.get(key) ?? ref);
    } catch {
      setData(previous);
    } finally {
      setRemoving(null);
    }
  };

  const openRef = (ref: EntityRef) => {
    const dest = ref.href ?? defaultHrefForRef(ref);
    if (!dest) return;
    if (/^https?:\/\//i.test(dest)) {
      void openInBrowser(dest);
    } else {
      router.push(dest);
    }
  };
  const chipMenuGroups: ContextMenuGroup[] = chipTarget
    ? [
        ...buildEntityRefMenuGroups(chipTarget, {
          onOpen: openRef,
          onCopy: (value, label) => void copyTextAndToast(value, label, toast),
          onUpdateJiraState: (key) => setJiraStateKey(key),
        }),
        chipTagsGroup,
      ]
    : [];

  return (
    <>
    <ul className={`entity-link-chips ${className ?? ""}`.trim()} aria-label="Linked entities" style={{ flexWrap: "wrap", overflow: "visible" }}>
      {visible.map((ref) => {
        const Icon = KIND_ICON[ref.kind] ?? ExternalLink;
        const target = defaultHrefForRef(ref);
        const text = chipDisplayLabel(ref, { suppressJiraKey, hostLabel: label });
        const external = !!target && /^https?:\/\//i.test(target);
        const removable = !!onRemoveSeed && storedSeeds.has(refKey(ref));
        const inner = (
          <>
            <Icon size={10} aria-hidden />
            <span>{text}</span>
            {ref.kind === "repo" ? <RepoChipStatus repoId={ref.id} /> : null}
            {external ? <ExternalLink size={9} aria-hidden className="entity-link-chip-out" /> : null}
          </>
        );
        return (
          <li
            key={refKey(ref)}
            className={removable ? "entity-link-chip-item" : undefined}
            data-entity-chip=""
            onContextMenu={(e) => {
              if (ref.kind === "tag" && onHostContextMenu) {
                onHostContextMenu(e, ref);
                return;
              }
              chipMenu.openAt(e, ref);
            }}
          >
            {target ? (
              <Link
                href={target}
                className="entity-link-chip"
                data-entity-chip=""
                data-kind={ref.kind}
                data-repo-color={ref.kind === "repo" ? String(repoColorIndex(ref.id || ref.label || "")) : undefined}
                style={repoChipStyle(ref)}
                title={ref.label || text}
                // External chips must not navigate the app (or the desktop
                // shell) away from the page the user is working on.
                {...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
                onClick={(e) => e.stopPropagation()}
              >
                {inner}
              </Link>
            ) : (
              <span
                className="entity-link-chip"
                data-entity-chip=""
                data-kind={ref.kind}
                data-repo-color={ref.kind === "repo" ? String(repoColorIndex(ref.id || ref.label || "")) : undefined}
                style={repoChipStyle(ref)}
                title={ref.label || text}
              >
                {inner}
              </span>
            )}
            {removable ? (
              <button
                type="button"
                className="entity-link-chip-remove"
                aria-label={`Remove ${text} link`}
                disabled={removing === refKey(ref)}
                onClick={(e) => {
                  e.stopPropagation();
                  e.preventDefault();
                  void removeSeed(ref);
                }}
              >
                <X size={10} aria-hidden />
              </button>
            ) : null}
          </li>
        );
      })}
      {hidden > 0 ? (
        <li>
          <button
            type="button"
            className="entity-link-chip entity-link-chip-more"
            aria-label={`Show ${hidden} more linked ${hidden === 1 ? "entity" : "entities"}`}
            onClick={(e) => {
              e.stopPropagation();
              setExpanded(true);
            }}
          >
            +{hidden}
          </button>
        </li>
      ) : null}
    </ul>
    <ContextMenu
      open={chipTarget !== null}
      position={chipMenu.position}
      groups={chipMenuGroups}
      onClose={chipMenu.close}
      label={chipTarget ? `${chipTarget.label || chipTarget.id} actions` : "Linked entity actions"}
    />
    {chipTagsModal}
    <JiraTransitionModal
      open={jiraStateKey !== null}
      jiraKey={jiraStateKey ?? ""}
      title="Update Jira status"
      skipLabel="Cancel"
      onCancel={() => setJiraStateKey(null)}
      onConfirm={(transitionId, to) => {
        const key = jiraStateKey;
        setJiraStateKey(null);
        if (transitionId && key) void move(key, { transitionId }, { to });
      }}
    />
    </>
  );
}
