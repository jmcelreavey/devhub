"use client";

import { useMemo, useState } from "react";
import Link from "@/lib/navigation";
import { useRouter, useSearchParams } from "@/lib/navigation";
import { ArrowRight, ChevronLeft, ChevronRight } from "lucide-react";
import { TaskItem } from "@/components/tasks/TaskList";
import type { Task } from "@shared/tasks/types";
import { FetchError, InlineSearch, SkeletonRows } from "@/components";
import { ToggleGroup } from "@/components/ui/ToggleGroup";
import { paletteCommandScore } from "@/lib/navigation/command-palette-score";
import { useToast } from "@/lib/hooks/use-toast";
import { useLive } from "@/lib/hooks/use-fetch";
import { profileHeaders, profileKey } from "@shared/tasks/profile-scope";
import { BootScreen, useBootGate } from "@/components/ui/BootScreen";
import { taskMatchesWorkFilters } from "@/lib/storyboard/view-state";
import type { BoardCard, BoardFilters } from "../../../../packages/shared/ui-lib/storyboard/notes-board-shared";

const NO_FILTERS: BoardFilters = {};
const NO_CARDS: readonly BoardCard[] = [];

const PAGE_SIZE = 50;
const FILTERS = ["all", "open", "done", "abandoned", "moved"] as const;

interface TaskDay {
  date: string;
  total: number;
  completed: number;
  abandoned: number;
  moved: number;
  modified: number;
  tasks: Task[];
}

interface TaskRecord {
  task: Task;
  date: string;
  dayLabel: string;
  status: "open" | "done" | "abandoned" | "moved";
  score: number;
}

type StatusFilter = (typeof FILTERS)[number];

function formatDateKey(dateStr: string): string {
  const d = new Date(dateStr + "T00:00:00");
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const target = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const diff = Math.round((today.getTime() - target.getTime()) / 86400000);
  if (diff === 0) return "Today";
  if (diff === 1) return "Yesterday";
  return d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
}

function taskStatus(task: Task): TaskRecord["status"] {
  if (task.movedAt || task.endReason === "legacy-moved") return "moved";
  if (task.abandonedAt) return "abandoned";
  if (task.done) return "done";
  return "open";
}

function formatMovedToDate(dateStr: string): string {
  return formatDateKey(dateStr);
}

function taskSearchParts(record: Omit<TaskRecord, "score">): string[] {
  return [
    record.task.text,
    record.task.jiraKey ?? "",
    record.status,
    record.date,
    record.dayLabel,
    record.task.due ?? "",
    record.task.abandonReason ?? "",
  ];
}

function compareTaskRecords(a: TaskRecord, b: TaskRecord): number {
  if (a.score !== b.score) return b.score - a.score;
  const aTime = Date.parse(a.task.createdAt || a.date);
  const bTime = Date.parse(b.task.createdAt || b.date);
  return bTime - aTime;
}

/** Same stripe language as Threads: open work carries the accent, finished work goes quiet. */
const STATUS_TONE: Record<TaskRecord["status"], string> = {
  open: "var(--accent)",
  done: "var(--success)",
  abandoned: "transparent",
  moved: "transparent",
};

/** Consecutive records that share a day, so the list reads as one group per day. */
function groupByDay(records: readonly TaskRecord[]): Array<{ date: string; label: string; records: TaskRecord[] }> {
  const groups: Array<{ date: string; label: string; records: TaskRecord[] }> = [];
  for (const record of records) {
    const last = groups.at(-1);
    if (last?.date === record.date) last.records.push(record);
    else groups.push({ date: record.date, label: record.dayLabel, records: [record] });
  }
  return groups;
}

function summarizeDay(day: TaskDay): TaskDay {
  return {
    ...day,
    total: day.tasks.length,
    completed: day.tasks.filter((t) => t.done).length,
    abandoned: day.tasks.filter((t) => !!t.abandonedAt).length,
    moved: day.tasks.filter((t) => !!t.movedAt).length,
  };
}

function updateTaskInDays(
  days: TaskDay[] | undefined,
  date: string,
  id: string,
  update: Task | null | ((task: Task) => Task),
): TaskDay[] {
  return (days ?? []).map((day) => {
    if (day.date !== date) return day;
    const tasks = typeof update === "function"
      ? day.tasks.map((task) => (task.id === id ? update(task) : task))
      : update
        ? day.tasks.map((task) => (task.id === id ? update : task))
        : day.tasks.filter((task) => task.id !== id);
    return summarizeDay({ ...day, tasks });
  });
}

function TaskRow({
  record,
  onToggle,
  onEdit,
  onAbandon,
  onReactivate,
  onDelete,
  showDetailsButton,
  showDay,
}: {
  record: TaskRecord;
  onToggle: () => void;
  onEdit: (text: string) => void;
  onAbandon: (reason?: string) => void;
  onReactivate: () => void;
  onDelete: () => void;
  showDetailsButton?: boolean;
  /** Search results mix days, so each row says its own; day groups say it once in the head. */
  showDay: boolean;
}) {
  const { task, status } = record;
  const meta = [
    status,
    showDay ? record.dayLabel : null,
    task.due ? `due ${task.due}` : null,
    status === "moved" && task.movedToDate ? `continued on ${formatMovedToDate(task.movedToDate)}` : null,
    status === "moved" && task.endReason === "legacy-moved" ? "ended when the later copy was removed" : null,
  ].filter(Boolean).join(" · ");

  return (
    <li className="group" data-history-status={status} style={{ boxShadow: `inset 3px 0 0 ${STATUS_TONE[status]}` }}>
      <TaskItem
        task={task}
        date={record.date}
        readOnly={status === "moved"}
        showDetailsButton={showDetailsButton}
        onToggle={status === "abandoned" ? onReactivate : onToggle}
        onDelete={onDelete}
        onEdit={onEdit}
        onAbandon={onAbandon}
        onReactivate={onReactivate}
      />
      <p className="m-0 pb-2 pl-[42px] pr-3 text-[11px] text-text-subtle">{meta}</p>
    </li>
  );
}

export default function TasksPage({ embedded = false, query: sharedQuery, filters = NO_FILTERS, cards = NO_CARDS, date, attentionIds, profile }: {
  embedded?: boolean;
  query?: string;
  filters?: BoardFilters;
  cards?: readonly BoardCard[];
  date?: string;
  attentionIds?: ReadonlySet<string>;
  profile?: string;
} = {}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [localQuery, setQuery] = useState("");
  const query = sharedQuery ?? localQuery;
  const filter: StatusFilter = FILTERS.find((value) => value === searchParams.get("status")) ?? "all";
  const pageKey = `${query}\0${date ?? ""}\0${profile ?? ""}\0${filter}`;
  const setFilter = (value: StatusFilter) => {
    const url = new URL(window.location.href);
    if (value === "all") url.searchParams.delete("status");
    else url.searchParams.set("status", value);
    router.replace(url.pathname + url.search + url.hash, { scroll: false });
  };
  const [pagination, setPagination] = useState({ page: 1, key: pageKey });
  const page = pagination.key === pageKey ? pagination.page : 1;
  const setPage = (next: number | ((current: number) => number)) => setPagination((current) => ({ key: pageKey, page: typeof next === "function" ? next(current.key === pageKey ? current.page : 1) : next }));
  const historyUrl = profile === undefined ? "/api/tasks/history?includeTasks=1" : profileKey("/api/tasks/history?includeTasks=1", profile);
  const { data, error, isLoading, mutate } = useLive<TaskDay[]>(historyUrl, { keepPreviousData: false });
  const boot = useBootGate(data !== undefined || !!error);
  const toast = useToast();
  const Heading = embedded ? "h2" : "h1";
  const byTask = useMemo(() => new Map(cards.map((card) => [card.taskId, card])), [cards]);
  const noteTagsUrl = profile === undefined ? "/api/tasks/note-tags" : profileKey("/api/tasks/note-tags", profile);
  const noteTags = useLive<{ tags: Record<string, string[]> }>(filters.tag || query.includes("#") ? noteTagsUrl : null, { keepPreviousData: false });

  const allRecords = useMemo(() => {
    return (data ?? [])
      .flatMap((day) => {
        const dayLabel = formatDateKey(day.date);
        return day.tasks.map((task) => {
          const base = { task, date: day.date, dayLabel, status: taskStatus(task) };
          return { ...base, score: 1 };
        });
      })
      .sort(compareTaskRecords);
  }, [data]);

  const datedRecords = useMemo(() => date ? allRecords.filter((record) => record.date === date) : allRecords, [allRecords, date]);
  const counts = useMemo(() => ({
    all: datedRecords.length,
    open: datedRecords.filter((r) => r.status === "open").length,
    done: datedRecords.filter((r) => r.status === "done").length,
    abandoned: datedRecords.filter((r) => r.status === "abandoned").length,
    moved: datedRecords.filter((r) => r.status === "moved").length,
  }), [datedRecords]);

  const records = useMemo(() => {
    const q = query.trim();
    return datedRecords
      .filter((record) => filter === "all" || record.status === filter)
      .filter((record) => (!attentionIds || attentionIds.has(record.task.id)) && taskMatchesWorkFilters(record.task, filters, byTask.get(record.task.id), noteTags.data?.tags))
      .map((record) => ({
        ...record,
        score: q ? paletteCommandScore(q, [...taskSearchParts(record), ...(noteTags.data?.tags[record.task.id] ?? []).map((tag) => `#${tag}`), ...(byTask.get(record.task.id)?.tags ?? []).map((tag) => `#${tag}`)]) : 1,
      }))
      .filter((record) => !q || record.score > 0)
      .sort(compareTaskRecords)
      // Without a search the list is grouped by day, so days must be contiguous; sort is stable, so each day keeps the order above.
      .sort((a, b) => q ? 0 : b.date.localeCompare(a.date));
  }, [datedRecords, filter, query, filters, byTask, noteTags.data?.tags, attentionIds]);

  const patchTask = async (
    record: TaskRecord,
    body: Record<string, unknown>,
    optimistic: (task: Task) => Task,
    errorMessage: string,
  ) => {
    await mutate((cur) => updateTaskInDays(cur, record.date, record.task.id, optimistic), { revalidate: false });
    try {
      const res = await fetch("/api/tasks", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", ...profileHeaders(profile) },
        body: JSON.stringify({ id: record.task.id, date: record.date, ...body }),
      });
      if (!res.ok) throw new Error(await res.text());
      const updated = (await res.json()) as Task;
      await mutate((cur) => updateTaskInDays(cur, record.date, record.task.id, updated), { revalidate: false });
    } catch (err) {
      console.error(errorMessage, err);
      toast.error(errorMessage);
      await mutate();
    }
  };

  const deleteTask = async (record: TaskRecord) => {
    await mutate((cur) => updateTaskInDays(cur, record.date, record.task.id, null), { revalidate: false });
    try {
      const res = await fetch("/api/tasks", {
        method: "DELETE",
        headers: { "Content-Type": "application/json", ...profileHeaders(profile) },
        body: JSON.stringify({ id: record.task.id, date: record.date }),
      });
      if (!res.ok && res.status !== 404) throw new Error(await res.text());
    } catch (err) {
      console.error("delete task:", err);
      toast.error("Couldn't delete task.");
      await mutate();
      return;
    }

    toast.info("Task deleted.", {
      duration: 5000,
      action: {
        label: "Undo",
        onClick: async () => {
          try {
            const res = await fetch("/api/tasks", {
              method: "POST",
              headers: { "Content-Type": "application/json", ...profileHeaders(profile) },
              body: JSON.stringify({ text: record.task.text, due: record.task.due, date: record.date }),
            });
            if (!res.ok) throw new Error(await res.text());
            await mutate();
          } catch (err) {
            console.error("restore task:", err);
            toast.error("Couldn't restore task.");
          }
        },
      },
    });
  };

  const totalPages = Math.max(1, Math.ceil(records.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pageStart = (safePage - 1) * PAGE_SIZE;
  const visibleRecords = records.slice(pageStart, pageStart + PAGE_SIZE);
  const rangeStart = records.length === 0 ? 0 : pageStart + 1;
  const rangeEnd = Math.min(pageStart + PAGE_SIZE, records.length);

  return (
    <div className={embedded ? undefined : "page-wrapper"}>
      {!embedded ? <BootScreen state={boot} /> : null}
      {!embedded ? <div className="page-header">
        <div>
          <Heading className="page-title">History</Heading>
          <div className="text-xs flex flex-wrap gap-x-3 text-text-subtle">
            <span>{counts.all} total</span>
            <span>{counts.open} open</span>
            <span>{counts.done} done</span>
            <span>{counts.abandoned} abandoned</span>
            <span>{counts.moved} moved</span>
          </div>
        </div>
        <Link href="/review" className="btn btn-ghost" style={{ fontSize: 12, padding: "4px 10px" }}>
          Weekly review <ArrowRight size={12} aria-hidden />
        </Link>
      </div> : null}

      {error && <FetchError message="Couldn't load task history." onRetry={() => void mutate()} />}
      {noteTags.error ? <FetchError message="Couldn't load task-note tags. Tag results may be incomplete." onRetry={() => void noteTags.mutate()} /> : null}

      <div className="mb-4 space-y-3">
        {sharedQuery === undefined ? <InlineSearch
          id="tasks-search"
          label="Search tasks"
          placeholder="Search tasks, Jira keys, dates, status…"
          value={query}
          onChange={(next) => {
            setQuery(next);
            setPage(1);
          }}
        /> : null}

        <ToggleGroup<StatusFilter>
          aria-label="Task status"
          size="md"
          value={filter}
          onChange={(value) => {
            setFilter(value);
            setPage(1);
          }}
          options={FILTERS.map((value) => ({ value, label: `${value === "all" ? "All" : value[0].toUpperCase() + value.slice(1)} (${counts[value]})` }))}
        />
      </div>

      {isLoading && !data && <SkeletonRows count={5} height={40} variant="list" />}

      {!isLoading && !error && records.length === 0 && (
        <p className="text-sm text-text-muted">
          {query || date || filter !== "all" || Object.keys(filters).length > 0 ? "No matching tasks found." : "No tasks yet."}
        </p>
      )}

      {records.length > 0 ? (
        <>
          <div className="mb-3 flex items-center justify-between gap-3">
            <span className="text-xs text-text-subtle">
              Showing {rangeStart}-{rangeEnd} of {records.length}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                className="btn btn-ghost"
                style={{ fontSize: 12, padding: "4px 10px" }}
                disabled={safePage <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
              >
                <ChevronLeft size={12} aria-hidden /> Prev
              </button>
              <span className="text-xs text-text-subtle">
                Page {safePage} of {totalPages}
              </span>
              <button
                type="button"
                className="btn btn-ghost"
                style={{ fontSize: 12, padding: "4px 10px" }}
                disabled={safePage >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              >
                Next <ChevronRight size={12} aria-hidden />
              </button>
            </div>
          </div>

          <div className="thread-groups">
            {(query.trim() ? [{ date: "results", label: "Results", records: visibleRecords }] : groupByDay(visibleRecords)).map((group) => (
              <section key={group.date} className="thread-group" aria-label={group.label}>
                <h3 className="thread-group-head">{group.label}<span className="thread-count">{group.records.length}</span></h3>
                <ul className="thread-list">
            {group.records.map((record) => (
              <TaskRow
                key={`${record.date}-${record.task.id}`}
                record={record}
                showDay={!!query.trim()}
                showDetailsButton={embedded}
                onToggle={() => patchTask(
                  record,
                  { completion: !record.task.done },
                  (task) => ({
                    ...task,
                    done: !task.done,
                    completedAt: !task.done ? new Date().toISOString() : undefined,
                    abandonedAt: !task.done ? undefined : task.abandonedAt,
                    abandonReason: !task.done ? undefined : task.abandonReason,
                  }),
                  "Couldn't update task.",
                )}
                onEdit={(text) => patchTask(
                  record,
                  { text },
                  (task) => ({ ...task, text }),
                  "Couldn't update task.",
                )}
                onAbandon={(reason) => patchTask(
                  record,
                  { status: "abandoned", abandonReason: reason },
                  (task) => ({
                    ...task,
                    done: false,
                    completedAt: undefined,
                    abandonedAt: new Date().toISOString(),
                    abandonReason: reason,
                  }),
                  "Couldn't abandon task.",
                )}
                onReactivate={() => patchTask(
                  record,
                  { status: "active" },
                  (task) => ({
                    ...task,
                    done: false,
                    completedAt: undefined,
                    abandonedAt: undefined,
                    abandonReason: undefined,
                  }),
                  "Couldn't reactivate task.",
                )}
                onDelete={() => deleteTask(record)}
              />
            ))}
                </ul>
              </section>
            ))}
          </div>
        </>
      ) : null}
    </div>
  );
}
