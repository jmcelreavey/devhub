import { todayISO } from "@/lib/utils";
import type { BoardCard } from "../../../../packages/shared/ui-lib/storyboard/notes-board-shared";

export const WORK_SCOPES = ["open", "done", "all"] as const;
export type WorkScope = (typeof WORK_SCOPES)[number];

export const WORK_RANGES = ["today", "week", "custom"] as const;
export type WorkRange = (typeof WORK_RANGES)[number];

export interface DateBounds {
  from?: string;
  to?: string;
}

function isDay(value: string | undefined): value is string {
  return Boolean(value && /^\d{4}-\d{2}-\d{2}$/.test(value));
}

export function parseWorkScope(raw: string | null): WorkScope {
  return raw === "done" || raw === "all" ? raw : "open";
}

export function parseWorkRange(raw: string | null): WorkRange {
  return raw === "week" || raw === "custom" ? raw : "today";
}

/** Monday of the ISO week containing `today` (YYYY-MM-DD, local). */
export function startOfIsoWeek(today = todayISO()): string {
  const [year, month, day] = today.split("-").map(Number);
  const date = new Date(year, month - 1, day);
  const weekday = date.getDay(); // 0 Sun … 6 Sat
  date.setDate(date.getDate() - (weekday === 0 ? 6 : weekday - 1));
  return formatDay(date);
}

function formatDay(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/** Inclusive from/to for a range. Custom uses the given bounds; an omitted `from` is unbounded past. */
export function workRangeBounds(
  range: WorkRange,
  custom: DateBounds = {},
  today = todayISO(),
): DateBounds {
  if (range === "today") return { from: today, to: today };
  if (range === "week") return { from: startOfIsoWeek(today), to: today };
  return {
    ...(isDay(custom.from) ? { from: custom.from } : {}),
    ...(isDay(custom.to) ? { to: custom.to } : { to: today }),
  };
}

export function dateInBounds(day: string | undefined, bounds: DateBounds): boolean {
  if (!isDay(day)) return !bounds.from && !bounds.to;
  if (bounds.from && day < bounds.from) return false;
  if (bounds.to && day > bounds.to) return false;
  return true;
}

/** The day a card counts as finished for history filters. */
export function cardFinishedDay(card: BoardCard): string | undefined {
  const raw = card.task?.completedAt ?? card.task?.abandonedAt ?? card.task?.endDate ?? (card.taskDone || card.status === "done" ? card.date : undefined);
  if (!raw) return undefined;
  return raw.slice(0, 10);
}

export function cardIsOpen(card: BoardCard): boolean {
  return !card.taskDone && !card.task?.abandonedAt && card.status !== "done";
}

/**
 * Open work is always current. Done/abandoned work is kept when it falls in
 * the date range. `scope=open` still returns today's (or ranged) done cards so
 * the collapsed Done section can show daily progress.
 */
export function cardMatchesWorkScope(card: BoardCard, scope: WorkScope, bounds: DateBounds, today = todayISO()): boolean {
  const open = cardIsOpen(card);
  if (scope === "open") {
    if (open) return true;
    const day = cardFinishedDay(card) ?? today;
    return dateInBounds(day, bounds);
  }
  if (scope === "done") return !open && dateInBounds(cardFinishedDay(card) ?? card.date, bounds);
  return open || dateInBounds(cardFinishedDay(card) ?? card.date, bounds);
}
