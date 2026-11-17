"use client";

import { useState, useMemo } from "react";
import Link from "@/lib/navigation";
import { Ticket, RefreshCw } from "lucide-react";
import { useLive } from "@/lib/hooks/use-fetch";
import type { JiraTicket } from "../../../core/src/lib/jira/client";
import { useMarkTicketsSeen } from "@/lib/hooks/use-sidebar-counts";
import { ToggleGroup } from "@/components/ui/ToggleGroup";
import { JiraTicketRow } from "@/components/jira/JiraTicketRow";
import { FetchError, EmptyState, InlineSearch, SkeletonRows } from "@/components";
import { BootScreen, useBootGate } from "@/components/ui/BootScreen";
import { ticketMatchesStatusFilter, ticketStatusGroup, ticketStatusTabs, workViewTickets, type TicketStatusGroup } from "@/lib/storyboard/view-state";
import type { BoardCard, BoardFilters } from "../../../../packages/shared/ui-lib/storyboard/notes-board-shared";
import { BatchSelectionBar, BatchSelectBox } from "@/components/storyboard/BatchWorkbench";
import rowStyles from "./JiraTicketRow.module.css";

const NO_FILTERS: BoardFilters = {};
const NO_CARDS: readonly BoardCard[] = [];

interface JiraResponse {
  tickets?: JiraTicket[];
  configured?: boolean;
}

/** Threads' grouping, by where a ticket sits in its workflow. */
const TICKET_GROUPS: Array<{ group: TicketStatusGroup; label: string; hint: string }> = [
  { group: "in-progress", label: "In progress", hint: "Being worked on." },
  { group: "review", label: "In review", hint: "Waiting on review or QA." },
  { group: "blocked", label: "Blocked", hint: "Paused or waiting on something." },
  { group: "todo", label: "To do", hint: "Not started." },
  { group: "other", label: "Other", hint: "" },
  { group: "done", label: "Done", hint: "" },
];

export default function TicketsPage({ embedded = false, boardIntake = embedded, query: sharedQuery, filters = NO_FILTERS, cards = NO_CARDS, date, attentionIds, statusFilter, onStatusFilterChange }: {
  embedded?: boolean;
  boardIntake?: boolean;
  query?: string;
  filters?: BoardFilters;
  cards?: readonly BoardCard[];
  date?: string;
  attentionIds?: ReadonlySet<string>;
  statusFilter?: string;
  onStatusFilterChange?: (status: string) => void;
} = {}) {
  const { data, error, isLoading, mutate, isValidating } = useLive<JiraResponse>("/api/jira/tickets", { /* Jira tickets change independently. */ refreshInterval: 60_000 });
  const boot = useBootGate(data !== undefined || !!error);
  const [localFilter, setLocalFilter] = useState<string>("All");
  const filter = statusFilter ?? localFilter;
  const setFilter = onStatusFilterChange ?? setLocalFilter;
  const [localQuery, setQuery] = useState("");
  const query = sharedQuery ?? localQuery;
  const Heading = embedded ? "h2" : "h1";

  const tickets = useMemo(() => {
    const list = data?.tickets ?? [];
    return [...list].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }, [data?.tickets]);
  useMarkTicketsSeen();
  const configured = data?.configured ?? false;

  const statusTabs = ticketStatusTabs(tickets);
  const byStatus =
    filter === "All" ? tickets : tickets.filter((t) => ticketMatchesStatusFilter(t.status, filter));
  const filtered = workViewTickets(tickets, query, filters, cards, filter, date, attentionIds);
  const statusToggle = (
    <ToggleGroup<string>
      aria-label="Ticket status"
      size="md"
      value={filter}
      onChange={setFilter}
      options={statusTabs.map(({ status, count }) => ({ value: status, label: `${status} (${count})` }))}
    />
  );

  if (!isLoading && !error && !configured) {
    return (
      <div className={embedded ? undefined : "page-wrapper"}>
      {!embedded ? <BootScreen state={boot} /> : null}
        <div className="page-header">
          <Heading className="page-title">Jira</Heading>
        </div>
        <EmptyState
          icon={<Ticket size={28} />}
          title="No Jira connection."
          subtitle={
            <>
              Connect Jira in <Link href="/setup" className="text-accent hover:underline">Setup</Link> to see your tickets.
            </>
          }
        />
      </div>
    );
  }

  return (
    <div className={embedded ? undefined : "page-wrapper"}>
      {!embedded ? <BootScreen state={boot} /> : null}
      <div className="page-header">
        {/* Embedded in Work the tab already says Jira, so the filter takes the heading's place. */}
        {embedded ? data ? statusToggle : <span /> : <Heading className="page-title">Tickets</Heading>}
        <div className="flex items-center gap-2">
          {/* In Work the filter already says "All (n)". */}
          {data && !embedded && <span className="badge badge-muted">{tickets.length}</span>}
          <button
            type="button"
            className="btn btn-ghost"
            style={{ fontSize: "12px", padding: "4px 10px" }}
            onClick={() => mutate()}
            disabled={isValidating}
            aria-label="Refresh tickets"
          >
            <RefreshCw size={12} className={isValidating ? "animate-spin" : ""} aria-hidden />
          </button>
        </div>
      </div>

      {error && (
        <FetchError
          message={
            /authentication failed/i.test(error.message)
              ? "Jira authentication failed. Mint a new API token and paste it in /setup."
              : "Couldn't reach Jira."
          }
          onRetry={() => mutate()}
        />
      )}

      {!embedded && data ? <div className="mb-4">{statusToggle}</div> : null}

      {sharedQuery === undefined && (!error || data) ? <div className="mb-4">
        <InlineSearch
          id="tickets-search"
          label="Search tickets"
          placeholder="Search by key, summary, status, project or assignee…"
          value={query}
          onChange={setQuery}
          hint={query.trim() ? `${filtered.length} of ${byStatus.length}` : undefined}
        />
      </div> : null}

      {isLoading && !data && !error && <SkeletonRows count={5} height={40} variant="list" />}
      <BatchSelectionBar items={filtered.filter((ticket) => !/^(done|closed|resolved)$/i.test(ticket.status)).map((ticket) => ({ kind: "jira", id: ticket.key }))} />

      {filtered.length > 0 && (
        <div className={`thread-groups ${rowStyles.lineHost}`}>
          {TICKET_GROUPS.map(({ group, label, hint }) => {
            const items = filtered.filter((ticket) => ticketStatusGroup(ticket.status) === group);
            if (!items.length) return null;
            const rows = (
              <div className="thread-list" role="list" aria-label={`${label} Jira tickets`}>
                {items.map((t) => (
                  <div key={t.key} className="flex items-center">
                    {group !== "done" && <BatchSelectBox item={{ kind: "jira", id: t.key }} label={t.key + " " + t.summary} />}
                    <div className="min-w-0 flex-1"><JiraTicketRow ticket={t} showAssignee={false} showDetails boardIntake={boardIntake} openOnRowClick /></div>
                  </div>
                ))}
              </div>
            );
            // Done is history, one line until asked for, as in Threads.
            return group === "done" ? (
              <details key={group} className="thread-group" open={filter !== "All" || undefined}>
                <summary className="thread-group-head">{label}<span className="thread-count">{items.length}</span></summary>
                {rows}
              </details>
            ) : (
              <section key={group} className="thread-group" aria-label={label}>
                <h3 className="thread-group-head" data-state={group === "blocked" ? "blocked" : group === "review" ? "needs-you" : undefined}>{label}<span className="thread-count">{items.length}</span>{hint ? <small>{hint}</small> : null}</h3>
                {rows}
              </section>
            );
          })}
        </div>
      )}

      {!isLoading && !error && filtered.length === 0 && configured && (
        <EmptyState
          title={
            query.trim()
              ? `No tickets match \u201C${query.trim()}\u201D.`
              : filter === "All"
                ? "No tickets assigned to you."
                : `No ${filter.toLowerCase()} tickets.`
          }
          quips={
            !query.trim() && filter === "All"
              ? ["Suspiciously quiet.", "Enjoy it while it lasts.", "The board owes you nothing today."]
              : undefined
          }
        />
      )}
    </div>
  );
}
