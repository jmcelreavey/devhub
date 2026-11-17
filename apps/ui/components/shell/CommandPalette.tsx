"use client";

import { useWorkspaceTabs } from "@/components/shell/WorkspaceTabs";
import { SEARCH_QUERY_INPUT_ATTRS } from "@/components/ui/SearchInput";
import { navigateToAgents,openAgentHandoff } from "@/lib/agent-handoff";
import { openInteractiveAgentSession } from "@/lib/agent/job";
import { copyTextToClipboard } from "@/lib/clipboard";
import { filterVisiblePaletteCommands,uniqueById, type PaletteScope } from "@/lib/navigation/command-palette-score";
import { copyContextPackToClipboard } from "@/lib/context-pack/client";
import { openInBrowser } from "@/lib/desktop/bridge";
import { openReleaseNotes } from "@/lib/release-notes";
import { isDiagramStoragePath,toDiagramRoutePath } from "../../../../packages/shared/ui-lib/diagrams/utils";
import type { DocSearchHit } from "../../../core/src/lib/docs/doc-search-types";
import { clearFocusSession,readFocusSession,writeFocusSession } from "@/lib/focus-session-storage";
import { usePluginNav } from "@/lib/hooks/use-plugin-nav";
import { useSetupStatus } from "@/lib/hooks/use-setup-status";
import { useIsMobile } from "@/lib/hooks/use-is-mobile";
import { useShortcutLabel } from "@/lib/hooks/use-modifier-key";
import { useToast } from "@/lib/hooks/use-toast";
import { NAV_ITEMS,filterNavBySetup,matchesNavRoute,navDestinationFor } from "../../../../packages/shared/ui-lib/navigation/nav";
import { SkeletonRows } from "@/components/ui/SkeletonRows";
import styles from "./CommandPalette.module.css";
import { usePaletteRowPress } from "@/lib/navigation/palette-row-press";
import { clearRouteUsage,summariseRouteUsage } from "@/lib/navigation/route-usage";
import { buildSearchUrl } from "@/lib/search-ui";
import { copyStandupMarkdownToClipboard } from "@/lib/standup/clipboard";
import { saveStandupAsDailyNote } from "@/lib/standup/daily-note";
import { taskDetailHref } from "../../../../packages/shared/ui-lib/storyboard/task-detail";
import { openTerminal,openTerminalTranscript } from "@/lib/terminal-launch";
import { flattenTreeFiles } from "@/lib/tree-utils";
import { toggleDensity,toggleMotion } from "@/lib/ui-prefs";
import { applyThemeSelection, getThemeSelectionFromDom } from "@/lib/themes/presets";
import { useAvailableThemePresets } from "@/components/themes/useAvailableThemePresets";
import {
BookOpen,
CheckCircle2,
ChevronRight,
Circle,
Compass,
FileText,
FolderGit2,
ListTodo,
PenTool,
Search,
X,
ArrowUpRight,
CornerDownLeft,
Clock,
Ticket as TicketIcon,
} from "lucide-react";
import { usePathname,useRouter,useSearchParams } from "@/lib/navigation";
import { useCallback,useEffect,useMemo,useRef,useState,type MouseEvent } from "react";

type CommandKind =
  | "nav"
  | "note"
  | "task"
  | "ticket"
  | "action"
  | "diagram"
  | "content"
  | "repo";

/** Words that find the plugin commands without cluttering their labels. */
const PLUGIN_KEYWORDS = "plugin extension team tools company GitHub URL";

interface Command {
  id: string;
  kind: CommandKind;
  label: string;
  detail?: string;
  hint?: string;
  /** Searched but not shown. */
  keywords?: string;
  /** In-app destination — Shift+Enter / Shift+click opens this in a new workspace tab. */
  href?: string;
  perform: () => void | Promise<void>;
}

interface NoteFile {
  path: string;
  name: string;
}

interface TaskItem {
  id: string;
  text: string;
  done: boolean;
  jiraKey?: string;
  abandonedAt?: string;
  movedAt?: string;
}

interface TicketItem {
  key: string;
  summary: string;
  status: string;
  url: string;
}

/** Just enough of a repo to offer it as a destination. */
interface RepoEntry {
  name: string;
  path: string;
  branch: string | null;
  dirtyCount: number;
  unpushedCount: number;
}

/** Named repo group, from ~/.config/devhub/projects.json. */
interface ProjectEntry {
  id: string;
  label: string;
  repos: string[];
}

const PALETTE_SOURCE_COUNT = 5;

function paletteSourceList<T>(data: unknown, key: string): T[] {
  if (!data || typeof data !== "object" || !Array.isArray((data as Record<string, unknown>)[key])) {
    throw new Error("Invalid source response");
  }
  return (data as Record<string, T[]>)[key];
}

export function CommandPalette({ open, onClose }: { open: boolean; onClose: () => void }) {
  const pluginNav = usePluginNav();
  const { destinations } = pluginNav;
  const themePresets = useAvailableThemePresets();
  const shortcutLabel = useShortcutLabel();
  const [query, setQuery] = useState("");
  const [notes, setNotes] = useState<NoteFile[]>([]);
  const [diagrams, setDiagrams] = useState<NoteFile[]>([]);
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const [tickets, setTickets] = useState<TicketItem[]>([]);
  const [repos, setRepos] = useState<RepoEntry[]>([]);
  const [projects, setProjects] = useState<ProjectEntry[]>([]);
  const [contentResults, setContentResults] = useState<Command[]>([]);
  const [highlightIdx, setHighlightIdx] = useState(0);
  const [scope, setScope] = useState<PaletteScope>("all");
  const usesContent = scope === "all" || scope === "content" || scope === "note";
  const [contentLoading, setContentLoading] = useState(false);
  const [contentError, setContentError] = useState(false);
  const [searchAttempt, setSearchAttempt] = useState(0);
  const [contentQuery, setContentQuery] = useState("");
  const [sourceErrors, setSourceErrors] = useState<string[]>([]);
  const [sourceAttempt, setSourceAttempt] = useState(0);
  const [pendingSources, setPendingSources] = useState(PALETTE_SOURCE_COUNT);
  const panelRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const router = useRouter();
  const tabs = useWorkspaceTabs();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const currentHref = searchParams.size ? `${pathname}?${searchParams}` : pathname;
  const history = tabs.history;
  const toast = useToast();
  const inputRef = useRef<HTMLInputElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);
  const contentSearchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isMobile = useIsMobile();
  const setup = useSetupStatus();

  // Load index data when opened. The `open` change drives a remount via `key`,
  // so we don't need to clear state here — but we do need to load fresh data.
  useEffect(() => {
    if (!open) return;
    previousFocus.current = document.activeElement as HTMLElement | null;
    const focusTimer = setTimeout(() => inputRef.current?.focus(), 0);
    return () => {
      clearTimeout(focusTimer);
      previousFocus.current?.focus?.();
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 60_000);
    let cancelled = false;
    let remaining = PALETTE_SOURCE_COUNT;
    const loadSource = async (name: string, url: string, apply: (data: unknown) => void, clear: () => void) => {
      try {
        const response = await fetch(url, { signal: controller.signal });
        if (!response.ok) throw new Error("Source unavailable");
        const data: unknown = await response.json();
        if (cancelled) return;
        apply(data);
        setSourceErrors((errors) => errors.filter((error) => error !== name));
      } catch {
        if (!cancelled) {
          clear();
          setSourceErrors((errors) => errors.includes(name) ? errors : [...errors, name]);
        }
      } finally {
        remaining -= 1;
        if (!remaining) clearTimeout(timeout);
        if (!cancelled) setPendingSources((count) => Math.max(0, count - 1));
      }
    };
    void loadSource("Notes", "/api/tree", (data) => {
      if (!Array.isArray(data)) throw new Error("Invalid tree response");
      const files = flattenTreeFiles(data);
      setNotes(files.filter((file) => !isDiagramStoragePath(file.path)));
      setDiagrams(files.filter((file) => isDiagramStoragePath(file.path)));
    }, () => { setNotes([]); setDiagrams([]); });
    void loadSource("Tasks", "/api/tasks", (data) => setTasks(paletteSourceList<TaskItem>(data, "tasks")), () => setTasks([]));
    void loadSource("Jira", "/api/jira/tickets", (data) => setTickets(paletteSourceList<TicketItem>(data, "tickets")), () => setTickets([]));
    void loadSource("Repos", "/api/repos", (data) => setRepos(paletteSourceList<RepoEntry>(data, "repos")), () => setRepos([]));
    void loadSource("Projects", "/api/projects", (data) => setProjects(paletteSourceList<ProjectEntry>(data, "projects")), () => setProjects([]));
    return () => {
      cancelled = true;
      clearTimeout(timeout);
      controller.abort();
    };
  }, [open, sourceAttempt]);

  // Esc to close
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  // Debounced content search — fires when query >= 2 chars
  useEffect(() => {
    if (contentSearchTimer.current) clearTimeout(contentSearchTimer.current);
    if (!open || !usesContent || query.trim().length < 2) {
      setContentResults([]);
      setContentLoading(false);
      setContentError(false);
      return;
    }
    const controller = new AbortController();
    setContentLoading(true);
    setContentError(false);
    const readSource = async (url: string) => {
      const response = await fetch(url, { signal: controller.signal });
      if (!response.ok) throw new Error("Search unavailable");
      return response.json();
    };
    contentSearchTimer.current = setTimeout(() => {
      Promise.all([
        readSource(buildSearchUrl(query, { mode: "auto" })).catch(() => {
          if (!controller.signal.aborted) setContentError(true);
          return { files: [] };
        }),
        // Docs use their own index rather than the generic vault grep: it knows
        // titles and headings, so a hit can name the page and jump to the
        // section instead of dropping you at the top of a 300-line reference.
        readSource(`/api/docs/search?q=${encodeURIComponent(query)}&limit=8`)
          .catch(() => { if (!controller.signal.aborted) setContentError(true); return { results: [] }; }),
        // Terminal transcripts (R6). Every line is redacted server-side before
        // it gets here — see apps/core/src/local/terminal/search.ts. Failure is non-fatal: a
        // missing log dir shouldn't take notes and docs results down with it.
        readSource(`/api/terminal/search?q=${encodeURIComponent(query)}&limit=8`)
          .catch(() => { if (!controller.signal.aborted) setContentError(true); return { matches: [] }; }),
      ])
        .then(([notesData, docsData, terminalData]) => {
          if (controller.signal.aborted) return;
          const noteCmds: Command[] = (notesData.files ?? []).map(
            (f: { path: string; matches: { text: string }[]; tags?: string[] }) => {
              const cleanPath = f.path.replace(/\.(?:json|md)$/, "");
              const href = isDiagramStoragePath(f.path)
                ? toDiagramRoutePath(f.path)
                : `/notes/${cleanPath}`;
              const tagBit = f.tags?.length ? `  ${f.tags.map((t) => `#${t}`).join(" ")}` : "";
              return {
                id: `content:notes:${f.path}`,
                kind: "content" as CommandKind,
                label: cleanPath,
                detail: `${f.matches[0]?.text ?? ""}${tagBit}`,
                hint: "note",
                href,
                perform: () => router.push(href),
              };
            },
          );
          const docCmds: Command[] = (docsData.results ?? []).map((hit: DocSearchHit) => {
            const best = hit.matches[0];
            return {
              id: `content:docs:${hit.slug}`,
              kind: "content" as CommandKind,
              label: hit.title,
              // Prefer the matched section over the doc description — the
              // question the palette is answering is "where is this mentioned".
              detail: best ? `${best.heading} — ${best.snippet}` : (hit.description ?? hit.slug),
              hint: "doc",
              href: best?.href ?? hit.href,
              perform: () => router.push(best?.href ?? hit.href),
            };
          });
          /*
            "What was that command I ran on Tuesday" — open the historical
            transcript at the matched line. Sessions are usually closed, so this
            is a read-only viewer (copy lives in the modal footer).
          */
          const terminalCmds: Command[] = (terminalData.matches ?? [])
            .slice(0, 8)
            .map((m: { sessionId: string; line: number; text: string; modifiedAt?: number }) => ({
              id: `content:terminal:${m.sessionId}:${m.line}`,
              kind: "content" as CommandKind,
              label: m.text.trim().slice(0, 120) || "(blank line)",
              detail: `session ${m.sessionId.slice(0, 8)} · line ${m.line}`,
              hint: "Open",
              perform: () => {
                openTerminalTranscript({
                  sessionId: m.sessionId,
                  line: m.line,
                  modifiedAt: m.modifiedAt,
                });
              },
            }));

          const byId = new Map<string, Command>();
          for (const cmd of [...noteCmds, ...docCmds, ...terminalCmds]) {
            if (!byId.has(cmd.id)) byId.set(cmd.id, cmd);
          }
          setContentResults([...byId.values()]);
          setContentQuery(query);
        })
        .catch(() => {
          if (controller.signal.aborted) return;
          setContentResults([]);
          setContentError(true);
        })
        .finally(() => {
          if (controller.signal.aborted) return;
          setContentQuery(query);
          setContentLoading(false);
        });
    }, 200);
    return () => {
      controller.abort();
      if (contentSearchTimer.current) clearTimeout(contentSearchTimer.current);
    };
  }, [open, query, router, searchAttempt, usesContent]);

  const commands = useMemo<Command[]>(() => {
    const navCmds: Command[] = filterNavBySetup(destinations, setup ?? null).map((item) => ({
      id: `nav:${item.href}`,
      kind: "nav",
      label: `Go to ${item.label}`,
      hint: item.href,
      keywords: item.href === "/plugins" ? PLUGIN_KEYWORDS : item.keywords,
      href: item.href,
      perform: () => router.push(item.href),
    }));
    // "Go to Plugins" comes from the navigation data above.
    const pluginCmds: Command[] = [
      {
        id: "plugin:add",
        kind: "nav",
        label: "Add a plugin from GitHub",
        hint: "/plugins?add=1",
        keywords: PLUGIN_KEYWORDS,
        href: "/plugins?add=1",
        perform: () => router.push("/plugins?add=1"),
      },
      {
        id: "plugin:docs",
        kind: "nav",
        label: "Open plugin documentation",
        hint: "/docs/contributing/creating-plugins",
        keywords: `${PLUGIN_KEYWORDS} creating a plugin`,
        href: "/docs/contributing/creating-plugins",
        perform: () => router.push("/docs/contributing/creating-plugins"),
      },
    ];

    const noteCmds: Command[] = notes.map((n) => {
      const href = `/notes/${n.path.replace(/\.(?:json|md)$/, "")}`;
      return {
        id: `note:${n.path}`,
        kind: "note",
        label: n.name,
        detail: n.path.replace(/\.(?:json|md)$/, ""),
        href,
        perform: () => router.push(href),
      };
    });

    /**
     * Repos as destinations. The detail line carries branch and dirty state so
     * the palette answers "which of these is the one I was working in" without
     * a round trip to /repos.
     */
    const repoCmds: Command[] = repos.map((r) => {
      const state = [
        r.branch,
        r.dirtyCount > 0 ? `${r.dirtyCount} changed` : null,
        r.unpushedCount > 0 ? `${r.unpushedCount} unpushed` : null,
      ]
        .filter(Boolean)
        .join(" · ");
      return {
        id: `repo:${r.name}`,
        kind: "repo",
        label: r.name,
        detail: state || undefined,
        hint: "repo",
        href: `/repos/${encodeURIComponent(r.name)}`,
        perform: () => router.push(`/repos/${encodeURIComponent(r.name)}`),
      };
    });

    // One command per project, landing on /repos pre-filtered to members —
    // the palette doesn't need to enumerate what the filtered grid shows.
    const projectCmds: Command[] = projects.map((p) => ({
      id: `project:${p.id}`,
      kind: "nav" as const,
      label: `Open project ${p.label}`,
      detail: p.repos.join(" · "),
      hint: "project",
      href: `/repos?project=${encodeURIComponent(p.id)}`,
      perform: () => router.push(`/repos?project=${encodeURIComponent(p.id)}`),
    }));

    const terminalHereCmds: Command[] = repos.map((r) => ({
      id: `terminal-here:${r.name}`,
      kind: "action" as const,
      label: `Terminal here · ${r.name}`,
      detail: r.path?.replace(/^\/Users\/[^/]+/, "~") || r.name,
      hint: "terminal",
      perform: () => {
        onClose();
        // Focus existing tab by cwd/label, or open a new shell tab.
        openTerminal({ cwd: r.path, label: r.name, kind: "shell", repoName: r.name });
      },
    }));

    const diagramCmds: Command[] = diagrams.map((d) => {
      const href = toDiagramRoutePath(d.path);
      return {
        id: `diagram:${d.path}`,
        kind: "diagram",
        label: d.name,
        detail: d.path.replace(/\.(?:json|md)$/, ""),
        href,
        perform: () => router.push(href),
      };
    });

    const taskCmds: Command[] = tasks
      .filter((t) => !t.done && !t.abandonedAt && !t.movedAt)
      .map((t) => {
        const href = taskDetailHref("/work", "", t.id);
        return {
          id: `task:${t.id}`,
          kind: "task",
          label: t.text,
          detail: t.jiraKey,
          hint: "Open task",
          href,
          perform: () => router.push(href),
        };
      });

    const ticketCmds: Command[] = tickets.map((t) => ({
      id: `ticket:${t.key}`,
      kind: "ticket",
      label: t.summary,
      detail: t.key,
      hint: t.status,
      perform: () => {
        void openInBrowser(t.url);
      },
    }));

    const actionCmds: Command[] = [
      ...themePresets.map((preset) => ({
        id: `action:theme-${preset.id}`,
        kind: "action" as const,
        label: `Use ${preset.label} theme`,
        detail: preset.description,
        hint: "Appearance",
        perform: () => applyThemeSelection({ mode: getThemeSelectionFromDom().mode, preset: preset.id }),
      })),
      /*
        Focus sessions had persistence, a chime, a top-bar readout and presets —
        but the only way to start one was to find and click that readout. The
        store is trivial to drive, so the palette can do it: ⌘K, "45", enter.
      */
      ...[25, 45, 90].map((mins) => ({
        id: `action:focus-${mins}`,
        kind: "action" as CommandKind,
        label: `Start ${mins}m focus session`,
        hint: mins === 25 ? "Pomodoro" : mins === 45 ? "Deep work" : "Long block",
        perform: () => {
          if (readFocusSession()) {
            toast.error("A focus session is already running.");
            return;
          }
          const totalMs = mins * 60_000;
          writeFocusSession({ endsAt: Date.now() + totalMs, totalMs });
          toast.success(`${mins}m focus started.`);
        },
      })),
      {
        id: "action:focus-stop",
        kind: "action",
        label: "Stop focus session",
        hint: "Focus",
        perform: () => {
          if (!readFocusSession()) {
            toast.error("No focus session running.");
            return;
          }
          clearFocusSession();
          toast.success("Focus stopped.");
        },
      },
      {
        id: "action:route-usage",
        kind: "action",
        label: "Show route usage (which pages do I actually open?)",
        hint: "Copied",
        perform: async () => {
          // Answers the "merge, delete or promote?" question about the twelve
          // routes that only exist behind this palette. Copied rather than
          // rendered — it's a one-off decision aid, not a screen worth building.
          const summary = summariseRouteUsage(destinations.map((d) => d.href));
          try {
            await copyTextToClipboard(summary);
            toast.success("Route usage copied.");
          } catch {
            toast.error("Couldn't copy route usage.");
          }
        },
      },
      {
        id: "action:route-usage-reset",
        kind: "action",
        label: "Reset route usage counters",
        hint: "Local",
        perform: () => {
          clearRouteUsage();
          toast.success("Route usage cleared — counting again from now.");
        },
      },
      {
        id: "action:whats-new",
        kind: "action",
        label: "What's new",
        hint: "Release notes",
        keywords: "version about update release highlights",
        perform: () => { onClose(); openReleaseNotes(); },
      },
      {
        id: "nav:changelog",
        kind: "nav",
        label: "Full changelog",
        hint: "Past releases",
        keywords: "release notes history versions updates",
        href: "/changelog",
        perform: () => router.push("/changelog"),
      },
      {
        id: "action:shortcuts",
        kind: "action",
        label: "Show keyboard shortcuts",
        hint: "?",
        perform: () => {
          onClose();
          window.dispatchEvent(new CustomEvent("shortcuts:toggle"));
        },
      },
      {
        id: "action:sidebar",
        kind: "action",
        label: "Toggle sidebar",
        hint: shortcutLabel("\\"),
        perform: () => {
          window.dispatchEvent(new CustomEvent("sidebar:toggle"));
        },
      },
      {
        id: "action:standup",
        kind: "action",
        label: "Copy standup markdown (git + Jira + merged PRs + tasks due today)",
        hint: "Slack",
        perform: async () => {
          const r = await copyStandupMarkdownToClipboard();
          if (r.ok) {
            toast.success("Standup copied.");
          } else {
            toast.error(r.message);
          }
        },
      },
      {
        id: "action:today-note",
        kind: "action",
        label: "Open today's note",
        hint: "Note",
        perform: () => {
          window.dispatchEvent(new Event("devhub:notes-open-today"));
        },
      },
      {
        id: "action:standup-note",
        kind: "action",
        label: "Save standup as daily note",
        hint: "Note",
        perform: async () => {
          const r = await saveStandupAsDailyNote();
          if (r.ok) {
            toast.success("Standup saved - opening note.");
            router.push(`/notes/${r.notePath}`);
          } else {
            toast.error(r.message);
          }
        },
      },
      {
        id: "action:density",
        kind: "action",
        label: "Toggle density (comfortable / compact)",
        hint: "UI",
        perform: () => {
          const next = toggleDensity();
          toast.success(`Density: ${next}.`);
        },
      },
      {
        id: "action:motion",
        kind: "action",
        label: "Toggle animations",
        hint: "UI",
        perform: () => {
          const on = toggleMotion();
          toast.success(on ? "Animations on." : "Animations off.");
        },
      },
      {
        id: "action:capture",
        kind: "action",
        label: "Quick capture (task, note, or learning)",
        hint: shortcutLabel("C", true),
        perform: () => window.dispatchEvent(new CustomEvent("devhub:capture-open")),
      },
      {
        id: "action:context-pack",
        kind: "action",
        label: "Copy context pack for AI session",
        hint: "Tasks + learnings + standup",
        perform: () => {
          void copyContextPackToClipboard(toast);
        },
      },
      {
        id: "action:ask-agent",
        kind: "action",
        label: "Ask Agent",
        hint: "Chat",
        perform: () => {
          onClose();
          void openInteractiveAgentSession();
        },
      },
      {
        id: "action:new-agent-chat",
        kind: "action",
        label: "New Agent chat",
        hint: "Chat",
        perform: () => {
          onClose();
          navigateToAgents();
        },
      },
      ...repos.map((r) => ({
        id: `ask-agent:${r.name}`,
        kind: "action" as CommandKind,
        label: `Ask Agent · ${r.name}`,
        detail: r.path?.replace(/^\/Users\/[^/]+/, "~") || r.name,
        hint: "Chat",
        perform: () => {
          onClose();
          openAgentHandoff({
            title: `Agent · ${r.name}`,
            kind: "agent",
            cwd: r.path,
            repoName: r.name,
          });
        },
      })),
    ];

    return uniqueById([
      ...navCmds,
      ...pluginCmds,
      ...projectCmds,
      ...actionCmds,
      ...repoCmds,
      ...terminalHereCmds,
      ...taskCmds,
      ...ticketCmds,
      ...noteCmds,
      ...diagramCmds,
    ]);
  }, [notes, diagrams, tasks, tickets, repos, projects, router, toast, setup, onClose, shortcutLabel, themePresets, destinations]);

  const filtered = useMemo(() => {
    // History records every visit, so a page you keep coming back to (Today,
    // usually) would otherwise fill the Recent list with copies of itself.
    const seenHrefs = new Set<string>([currentHref]);
    const recent: Command[] = query.trim()
      ? []
      : [...history]
          .reverse()
          .filter((entry) => {
            if (entry.href.startsWith("/plugins/runtime/") && !destinations.some(item => item.href.startsWith("/plugins/runtime/") && matchesNavRoute(entry.href, item.href))) return false;
            if (seenHrefs.has(entry.href)) return false;
            seenHrefs.add(entry.href);
            return true;
          })
          .slice(0, 5)
          .map((entry) => ({
            id: `recent:${entry.href}:${entry.ts}`,
            kind: "nav",
            label: entry.href.startsWith("/plugins/runtime/") ? navDestinationFor(entry.href, destinations)?.label ?? entry.label : entry.label,
            detail: "Recent",
            href: entry.href,
            perform: () => router.push(entry.href),
          }));
    const recentHrefs = new Set(recent.map((entry) => entry.href));
    const primaryIds = new Set(NAV_ITEMS.map((item) => `nav:${item.href}`));
    const featured = commands.filter((command) => primaryIds.has(command.id) && !recentHrefs.has(command.href ?? ""));
    return filterVisiblePaletteCommands(commands, query, {
      contentResults: contentQuery === query ? contentResults : [], recent, featured, scope,
    });
  }, [query, commands, contentResults, contentQuery, currentHref, history, router, scope, destinations]);

  // Reset highlight when query (and therefore filtered list) changes.
  // React's recommended pattern for "adjust state during render based on prior props/state".
  const selectionKey = `${scope}:${query}`;
  const [lastQuery, setLastQuery] = useState(selectionKey);
  if (lastQuery !== selectionKey) {
    setLastQuery(selectionKey);
    setHighlightIdx(0);
  }

  const select = useCallback(
    async (cmd: Command, opts?: { newTab?: boolean }) => {
      onClose();
      if (cmd.href) {
        tabs.openHref(cmd.href, { newTab: opts?.newTab });
        return;
      }
      await Promise.resolve(cmd.perform());
    },
    [onClose, tabs],
  );

  const activeIndex = Math.max(0, Math.min(highlightIdx, filtered.length - 1));
  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setHighlightIdx(Math.min(Math.max(0, filtered.length - 1), activeIndex + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setHighlightIdx(Math.max(0, activeIndex - 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      const cmd = filtered[activeIndex];
      if (cmd) void select(cmd, { newTab: e.shiftKey });
    }
  };

  const highlighted = filtered[activeIndex];
  const highlightedNavigates = highlighted ? commandNavigates(highlighted) : false;

  const isSearchingContent = usesContent && query.trim().length >= 2 && (contentLoading || contentQuery !== query);
  const sourcesLoading = pendingSources > 0 || pluginNav.isLoading;
  const failedSources = [...sourceErrors, ...(pluginNav.error ? ["plugin pages"] : [])];
  const selectionAction = highlightedNavigates ? "Open" : "Run action";

  useEffect(() => {
    listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [highlighted?.id]);

  const changeScope = (next: PaletteScope) => {
    setScope(next);
    inputRef.current?.focus();
  };

  if (!open) return null;

  return (
    <div role="dialog" aria-modal="true" aria-label="Command palette" data-command-palette=""
      className={`palette-overlay ${styles.overlay}`} onClick={onClose}>
      <div ref={panelRef} className={`palette-panel ${styles.panel}`}
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key !== "Tab") return;
          const focusable = panelRef.current?.querySelectorAll<HTMLElement>('input, button:not([tabindex="-1"]):not([disabled])');
          if (!focusable?.length) return;
          const first = focusable[0];
          const last = focusable[focusable.length - 1];
          if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
          else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
        }}>
        <div className={styles.search}>
          <Search size={20} aria-hidden />
          <label htmlFor="cmd-palette-input" className="sr-only">Search DevHub</label>
          <input id="cmd-palette-input" ref={inputRef} value={query}
            onChange={(event) => setQuery(event.target.value)} onKeyDown={onKeyDown}
            placeholder="Where do you want to go?"
            className={`palette-input ${styles.input}`} {...SEARCH_QUERY_INPUT_ATTRS}
            role="combobox" aria-expanded="true" aria-autocomplete="list"
            aria-controls="cmd-palette-list" aria-describedby="cmd-palette-status"
            aria-activedescendant={highlighted ? `cmd-${highlighted.id}` : undefined} />
          {query && <button type="button" className={styles.iconButton} aria-label="Clear search"
            onClick={() => { setQuery(""); inputRef.current?.focus(); }}><X size={16} aria-hidden /></button>}
          <button type="button" className={styles.close} aria-label="Close search" onClick={onClose}>
            {isMobile ? <X size={18} aria-hidden /> : <kbd>esc</kbd>}
          </button>
        </div>
        <div className={styles.scopes} role="group" aria-label="Search in">
          {PALETTE_SCOPES.map((item) => (
            <button type="button" key={item.id} aria-pressed={scope === item.id}
              onClick={() => changeScope(item.id)}>{item.label}</button>
          ))}
        </div>
        <div className={styles.results} ref={listRef}>
          <div id="cmd-palette-list" role="listbox" aria-label="Search results" aria-busy={isSearchingContent || sourcesLoading}>
            {filtered.map((cmd, idx) => {
              const previous = filtered[idx - 1];
              const sectionFor = (item: Command) => item.id.startsWith("recent:") ? "Recent" : item.id.startsWith("nav:") ? "Pages" : item.kind === "repo" ? "Working repositories" : scope === "all" ? "Quick actions" : PALETTE_SCOPES.find((entry) => entry.id === scope)?.label;
              const section = query.trim() ? null : sectionFor(cmd);
              const showSection = section && (!previous || section !== sectionFor(previous));
              return (
                <div key={cmd.id} role="presentation">
                  {showSection && <div className={styles.section} role="presentation">{section}</div>}
                  <PaletteResultRow cmd={cmd} idx={idx} highlightIdx={activeIndex} isMobile={isMobile} query={query}
                    onHighlight={() => setHighlightIdx(idx)} onSelect={select} />
                </div>
              );
            })}
          </div>
          {(isSearchingContent || (sourcesLoading && !filtered.length)) && (
            <div className={styles.loading}><SkeletonRows count={filtered.length ? 1 : 3} height={52} variant="list" /></div>
          )}
          {!filtered.length && !isSearchingContent && !sourcesLoading && (
            <div className={styles.empty}>
              <Search size={24} aria-hidden />
              <strong>{query.trim() ? `No matches for “${query.trim()}”` : scope === "content" ? "Search inside your content" : "Nothing here yet"}</strong>
              <p>{scope === "content" ? "Type at least two characters to search notes, docs and terminal history." : "Try a name, a few keywords, or another source."}</p>
              {scope !== "all" && <button type="button" className="btn btn-ghost" onClick={() => changeScope("all")}>Search all sources</button>}
            </div>
          )}
        </div>
        {failedSources.length > 0 && <div className={styles.error} role="status">
          Couldn&apos;t load {failedSources.join(", ")}. Results may be incomplete.
          <button type="button" onClick={() => { setPendingSources(PALETTE_SOURCE_COUNT); setSourceAttempt((attempt) => attempt + 1); void pluginNav.mutate(); }}>Retry</button>
        </div>}
        {pluginNav.warnings.length > 0 && <div className={styles.error} role="status">
          Plugin links need review. <button type="button" onClick={() => { router.push("/plugins"); onClose(); }}>Open Plugins</button>
        </div>}
        {contentError && usesContent && query.trim().length >= 2 && <div className={styles.error} role="status">
          Some content couldn’t be searched.
          <button type="button" onClick={() => setSearchAttempt((attempt) => attempt + 1)}>Retry</button>
        </div>}
        <div id="cmd-palette-status" className={styles.status} role="status" aria-live="polite" aria-atomic="true">
          {isSearchingContent ? "Searching content…" : sourcesLoading ? "Loading search sources…" : query.trim() ? `${filtered.length}${filtered.length === 40 ? "+" : ""} ${filtered.length === 1 ? "result" : "results"}` : "Search names, content, or commands"}
        </div>
        <div className={styles.footer}>
          {isMobile ? (
            <>
              <span className={styles.mobileHint}>Tap a result{highlighted?.href ? " · Hold for new tab" : ""}</span>
              {highlighted?.href && <button type="button" className="btn btn-ghost"
                onClick={() => void select(highlighted, { newTab: true })}><ArrowUpRight size={14} aria-hidden /> New tab</button>}
            </>
          ) : (
            <>
              <span><kbd>↑</kbd><kbd>↓</kbd> Navigate</span>
              {highlighted && <span><kbd>↵</kbd> {selectionAction}</span>}
              {highlighted?.href && <span><kbd>⇧ ↵</kbd> New tab</span>}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

const PALETTE_SCOPES: { id: PaletteScope; label: string }[] = [
  { id: "all", label: "All" },
  { id: "repo", label: "Repos" },
  { id: "note", label: "Notes" },
  { id: "task", label: "Tasks & tickets" },
  { id: "action", label: "Actions" },
  { id: "content", label: "Content" },
];

const KIND_LABELS: Record<CommandKind, string> = {
  nav: "Page", note: "Note", task: "Task", ticket: "Ticket",
  action: "Action", diagram: "Diagram", content: "Content", repo: "Repo",
};

function MatchedLabel({ text, query }: { text: string; query: string }) {
  const match = query.trim();
  const index = match ? text.toLowerCase().indexOf(match.toLowerCase()) : -1;
  if (index < 0) return <>{text}</>;
  return <>{text.slice(0, index)}<mark className={styles.match}>{text.slice(index, index + match.length)}</mark>{text.slice(index + match.length)}</>;
}

function PaletteResultRow({
  cmd, idx, highlightIdx, isMobile, query, onHighlight, onSelect,
}: {
  cmd: Command;
  idx: number;
  highlightIdx: number;
  isMobile: boolean;
  query: string;
  onHighlight: () => void;
  onSelect: (cmd: Command, opts?: { newTab?: boolean }) => void | Promise<void>;
}) {
  const touchBind = usePaletteRowPress(
    () => void onSelect(cmd, { newTab: false }),
    () => void onSelect(cmd, { newTab: true }),
  );
  const active = idx === highlightIdx;
  const recent = cmd.id.startsWith("recent:");
  const title = cmd.id.startsWith("content:notes:") ? cmd.label.split("/").at(-1) ?? cmd.label : cmd.label;
  const kindLabel = cmd.id.startsWith("content:docs:") ? "Doc" : cmd.id.startsWith("content:terminal:") ? "Terminal" : cmd.id.startsWith("content:notes:") ? "Note" : KIND_LABELS[cmd.kind];

  return (
    <button id={`cmd-${cmd.id}`} type="button" role="option" aria-selected={active} tabIndex={-1}
      onMouseEnter={onHighlight}
      {...(isMobile ? touchBind : { onClick: (event: MouseEvent) => void onSelect(cmd, { newTab: event.shiftKey }) })}
      className={styles.row}>
      <span className={styles.rowIcon}>{recent ? <Clock size={16} aria-hidden /> : <CommandIcon kind={cmd.kind} />}</span>
      <span className={styles.rowBody}>
        <span className={styles.title}><MatchedLabel text={title} query={query} /></span>
        {cmd.detail && !recent && <span className={`${styles.detail} ${cmd.kind === "content" ? styles.excerpt : ""}`}>{cmd.detail}</span>}
      </span>
      <span className={styles.kind}>{kindLabel}</span>
      <span className={styles.rowAction} aria-hidden>{active ? <CornerDownLeft size={14} /> : commandNavigates(cmd) ? <ChevronRight size={14} /> : null}</span>
    </button>
  );
}

/** Nav-style chevron only when selecting opens somewhere (in-app or browser). */
function commandNavigates(cmd: Command): boolean {
  if (cmd.href) return true;
  if (cmd.kind === "action" || cmd.kind === "task") return false;
  return true;
}

function CommandIcon({ kind }: { kind: CommandKind }) {
  const props = { size: 14, "aria-hidden": true as const };
  switch (kind) {
    case "nav":
      return <Compass {...props} className="text-accent" />;
    case "repo":
      return <FolderGit2 {...props} className="text-accent" />;
    case "note":
      return <FileText {...props} className="text-text-muted" />;
    case "task":
      return <ListTodo {...props} className="text-success" />;
    case "ticket":
      return <TicketIcon {...props} className="text-warning" />;
    case "diagram":
      return <PenTool {...props} className="text-accent" />;
    case "content":
      return <BookOpen {...props} className="text-text-muted" />;
    case "action":
      return <Circle {...props} className="text-text-subtle" />;
  }
  return <CheckCircle2 {...props} />;
}
