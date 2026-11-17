import { parseWorkRange, parseWorkScope, type WorkRange, type WorkScope } from "./work-scope";

export type WorkTab = "board" | "reviews" | "jira";

const WORK_TABS: readonly WorkTab[] = ["board", "reviews", "jira"];

function isWorkTab(value: string | null): value is WorkTab {
  return value === "board" || value === "reviews" || value === "jira";
}

/**
 * Canonical Work tab from the URL. Tasks, History, and the old column Board
 * all resolve to Board (threads). Weekly review and Daily rep are not tabs;
 * {@link canonicalWorkHref} sends those links to their own pages.
 */
export function resolveWorkTab(params: Pick<URLSearchParams, "get">, initialTab: WorkTab = "board"): WorkTab {
  const requested = params.get("tab");
  if (requested === "tickets") return "jira";
  if (isWorkTab(requested)) return requested;
  if (requested === "tasks" || requested === "orchestrate" || requested === "history") return "board";
  if (params.get("ticket") !== null) return "jira";
  return isWorkTab(initialTab) ? initialTab : "board";
}

export function validWorkDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function withParams(pathname: string, params: URLSearchParams): string {
  const query = params.toString();
  return query ? `${pathname}?${query}` : pathname;
}

/**
 * Rewrite retired Work URLs onto the current IA without dropping identity
 * (task focus, search, filters, a history day). Returns null when the URL
 * is already canonical.
 */
export function canonicalWorkHref(pathname: string, search: string): string | null {
  const params = new URLSearchParams(search);
  const tab = params.get("tab");
  const date = params.get("date");
  const status = params.get("status");
  const done = params.get("done");
  const path = pathname === "/storyboard" ? "/storyboard" : "/work";
  let changed = false;

  if (tab === "review") {
    params.delete("tab");
    return withParams("/review", params);
  }
  if (tab === "rep") {
    params.delete("tab");
    return withParams("/review/rep", params);
  }

  const historyLike = tab === "history" || (date !== null && (tab === null || tab === "tasks" || tab === "history"));
  if (historyLike) {
    params.delete("tab");
    params.delete("status");
    params.delete("date");
    params.set("scope", status === "abandoned" || status === "moved" ? "all" : "done");
    if (date && validWorkDate(date)) {
      params.set("range", "custom");
      params.set("from", date);
      params.set("to", date);
    } else {
      params.set("range", "week");
      params.delete("from");
      params.delete("to");
    }
    changed = true;
  } else if (tab === "tasks" || tab === "board" || tab === "orchestrate") {
    // Board is the default tab, so the retired names just drop off the URL.
    // Orchestration deep links keep `batch` (and `task`).
    params.delete("tab");
    changed = true;
  }

  if (done === "all" && !params.get("scope")) {
    params.delete("done");
    params.set("scope", "done");
    if (!params.get("range")) params.set("range", "custom");
    changed = true;
  } else if (done === "all") {
    params.delete("done");
    changed = true;
  }

  if (!changed) return null;
  return withParams(path, params);
}

export function workScopeFromParams(params: Pick<URLSearchParams, "get">): { scope: WorkScope; range: WorkRange; from?: string; to?: string } {
  return {
    scope: parseWorkScope(params.get("scope")),
    range: parseWorkRange(params.get("range")),
    ...(params.get("from") ? { from: params.get("from")! } : {}),
    ...(params.get("to") ? { to: params.get("to")! } : {}),
  };
}

export { WORK_TABS };
