import { capText, digestCapBytes, SELECTED_TEXT_MAX_BYTES } from "./caps.ts";

export interface UiNoteRef {
  path: string;
  title?: string;
}

export interface UiTaskRef {
  id?: string;
  title?: string;
  ticket?: string;
}

export interface UiPrRef {
  repo?: string;
  number?: number;
  title?: string;
}

export interface UiThreadRef {
  id?: string;
  title?: string;
}

export interface UiContextSelected {
  note?: UiNoteRef;
  task?: UiTaskRef;
  pr?: UiPrRef;
  thread?: UiThreadRef;
}

export interface UiContextSnapshot {
  clientId: string;
  windowId?: string;
  /** Client-reported time, milliseconds since epoch. */
  ts: number;
  route: string;
  view?: string;
  title?: string;
  selected?: UiContextSelected;
  panels?: string[];
  selectedText?: string;
  heading?: string;
  digest?: string;
}

export interface StoredUiContextSnapshot extends UiContextSnapshot {
  /** Server receipt time — used for "most recent" and staleness. */
  receivedAt: number;
}

export interface ResolvedUiContext {
  available: true;
  stale: false;
  ageMs: number;
  clientId: string;
  windowId?: string;
  ts: number;
  route: string;
  view: string;
  title?: string;
  selected?: UiContextSelected;
  panels?: string[];
  selectedText?: string;
  heading?: string;
  digest?: string;
  /** Cheap follow-up hints so an agent can call notes_* / prs_* next. */
  refs: {
    notePath?: string;
    noteExcerpt?: string;
    pr?: UiPrRef;
    task?: UiTaskRef;
    thread?: UiThreadRef;
  };
}

export type UiContextRead =
  | ResolvedUiContext
  | { available: false; reason: string };

export function viewFromRoute(route: string): string {
  const path = route.split("?")[0] ?? "";
  const first = path.split("/").filter(Boolean)[0];
  return first ?? "home";
}

export function notePathFromRoute(route: string): string | undefined {
  const path = (route.split("?")[0] ?? "").replace(/\/+$/, "") || "/";
  const prefix = "/notes/";
  if (!path.startsWith(prefix)) return undefined;
  try {
    const slug = decodeURIComponent(path.slice(prefix.length)).replace(/\.json$/, "").replace(/\/+$/, "");
    return slug || undefined;
  } catch {
    return undefined;
  }
}

/** `pr-reviews/<repo-with-hyphens>-<number>` as created by notes_create_pr. */
export function prRefFromNotePath(path: string | undefined): UiPrRef | undefined {
  if (!path) return undefined;
  const match = path.match(/^pr-reviews\/(.+)-(\d+)$/);
  if (!match) return undefined;
  return { repo: match[1], number: Number(match[2]) };
}

export function taskRefFromRoute(route: string): UiTaskRef | undefined {
  const query = route.includes("?") ? route.slice(route.indexOf("?") + 1) : "";
  const params = new URLSearchParams(query);
  const id = params.get("task")?.trim() || undefined;
  const ticket = params.get("ticket")?.trim() || undefined;
  if (!id && !ticket) return undefined;
  return { ...(id ? { id } : {}), ...(ticket ? { ticket } : {}) };
}

export function applySnapshotCaps(
  snapshot: UiContextSnapshot,
  detail: "default" | "full" = "default",
): UiContextSnapshot {
  const next: UiContextSnapshot = { ...snapshot };
  if (typeof next.selectedText === "string") {
    const capped = capText(next.selectedText, SELECTED_TEXT_MAX_BYTES);
    if (capped.text) next.selectedText = capped.text;
    else delete next.selectedText;
  }
  if (typeof next.digest === "string") {
    const capped = capText(next.digest, digestCapBytes(detail));
    if (capped.text) next.digest = capped.text;
    else delete next.digest;
  }
  return next;
}

function excerptFromDigest(digest: string | undefined, maxBytes = 400): string | undefined {
  if (!digest) return undefined;
  const visible = digest.split("\nVisible:\n").at(-1) ?? digest;
  const capped = capText(visible.trim(), maxBytes);
  return capped.text || undefined;
}

export function resolveUiContext(
  snapshot: StoredUiContextSnapshot,
  now: number,
  detail: "default" | "full" = "default",
): ResolvedUiContext {
  const capped = applySnapshotCaps(snapshot, detail);
  const notePath = capped.selected?.note?.path ?? notePathFromRoute(capped.route);
  const task = capped.selected?.task ?? taskRefFromRoute(capped.route);
  const pr = capped.selected?.pr ?? prRefFromNotePath(notePath);
  const thread = capped.selected?.thread;
  return {
    available: true,
    stale: false,
    ageMs: Math.max(0, now - snapshot.receivedAt),
    clientId: capped.clientId,
    ...(capped.windowId ? { windowId: capped.windowId } : {}),
    ts: capped.ts,
    route: capped.route,
    view: capped.view ?? viewFromRoute(capped.route),
    ...(capped.title ? { title: capped.title } : {}),
    ...(capped.selected && Object.keys(capped.selected).length ? { selected: capped.selected } : {}),
    ...(capped.panels?.length ? { panels: capped.panels } : {}),
    ...(capped.selectedText ? { selectedText: capped.selectedText } : {}),
    ...(capped.heading ? { heading: capped.heading } : {}),
    ...(capped.digest ? { digest: capped.digest } : {}),
    refs: {
      ...(notePath ? { notePath, noteExcerpt: excerptFromDigest(capped.digest) } : {}),
      ...(pr ? { pr } : {}),
      ...(task ? { task } : {}),
      ...(thread ? { thread } : {}),
    },
  };
}

export function formatUiContextText(result: UiContextRead): string {
  if (!result.available) return result.reason;
  const age = result.ageMs < 1_000 ? "just now" : `${Math.round(result.ageMs / 1000)}s ago`;
  const lines: string[] = [`DevHub UI context (${age})`];
  lines.push(`View: ${result.view}`);
  lines.push(`Route: ${result.route}`);
  if (result.title) lines.push(`Title: ${result.title}`);
  if (result.heading) lines.push(`Heading: ${result.heading}`);
  if (result.panels?.length) lines.push(`Open panels: ${result.panels.join(", ")}`);
  if (result.refs.notePath) {
    lines.push(`Note: ${result.refs.notePath}`);
    lines.push("  Follow up with notes_read on this path.");
    if (result.refs.noteExcerpt) lines.push(`  Excerpt: ${result.refs.noteExcerpt}`);
  }
  if (result.refs.pr?.number != null) {
    const repo = result.refs.pr.repo ? `${result.refs.pr.repo} ` : "";
    lines.push(`PR: ${repo}#${result.refs.pr.number}${result.refs.pr.title ? ` — ${result.refs.pr.title}` : ""}`);
  }
  if (result.refs.task) {
    const label = result.refs.task.ticket ?? result.refs.task.id ?? "selected";
    lines.push(`Task: ${label}${result.refs.task.title ? ` — ${result.refs.task.title}` : ""}`);
  }
  if (result.refs.thread?.id) lines.push(`Thread: ${result.refs.thread.title ?? result.refs.thread.id}`);
  if (result.selectedText) {
    lines.push(`Selected text (${result.selectedText.length} chars):`);
    lines.push(`"""\n${result.selectedText}\n"""`);
  }
  if (result.digest) {
    lines.push("");
    lines.push("Visible page:");
    lines.push(result.digest);
  }
  return lines.join("\n");
}
