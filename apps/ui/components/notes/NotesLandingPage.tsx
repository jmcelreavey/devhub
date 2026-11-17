"use client";

import { useMemo, useState, type ReactNode } from "react";
import Link from "@/lib/navigation";
import { useRouter } from "@/lib/navigation";
import { ArrowRight, BookOpen, FileText, Folder, ListChecks, NotebookPen, PenTool, Plus, Sparkles } from "lucide-react";
import { LearningCard } from "@/app/learnings/client";
import { DiagramRecentRow } from "@/components/diagrams/DiagramCards";
import { DocIcon } from "@/components/docs/doc-icons";
import { DocRow, DocRowLink } from "@/components/docs/DocRow";
import { NewNoteButton } from "@/components/notes/NewNoteButton";
import { NoteListRow } from "@/components/notes/NoteListRow";
import { EmptyState } from "@/components/ui/EmptyState";
import { FetchError } from "@/components/ui/FetchError";
import { SearchInput } from "@/components/ui/SearchInput";
import { ToggleGroup, type ToggleOption } from "@/components/ui/ToggleGroup";
import { notesChecklistsHref } from "@/lib/checklists/notes-url";
import type { DiagramSummary } from "@/lib/diagrams/diagram-browse";
import type { DocSummary } from "../../../core/src/lib/docs/doc-types";
import { useLive } from "@/lib/hooks/use-fetch";
import type { LearningDetail, LearningEntry } from "../../../core/src/lib/learnings/types";
import type { NoteAreaGroup, NoteSummary } from "../../../core/src/lib/notes/note-index";
import { getAreaMeta } from "../../../../packages/shared/ui-lib/notes/note-areas";

const DATE_FORMAT = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short" });

const PREVIEW_LINKS = 3;
const RECENT_COUNT = 5;
const RESULTS_PAGE_SIZE = 20;

/** Areas with their own screen; they show as links, not as note folders. */
const OWN_SCREEN_AREAS = new Set(["learnings", "diagrams"]);

function AreaCard({ area }: { area: NoteAreaGroup }) {
  const preview = area.notes.slice(0, PREVIEW_LINKS);
  const remaining = area.notes.length - preview.length;

  return (
    <Link href={`/notes/area/${encodeURIComponent(area.meta.id)}`} className="lib-area">
      <span className="lib-area-head">
        <span className="lib-section-icon">
          <DocIcon name={area.meta.icon} fallback={Folder} size={15} aria-hidden />
        </span>
        <span className="min-w-0">
          <span className="lib-area-title">{area.meta.label}</span>
          <span className="lib-area-count">
            {area.notes.length} {area.notes.length === 1 ? "note" : "notes"}
          </span>
        </span>
      </span>
      <span className="lib-area-links">
        {preview.map((note) => (
          <span key={note.slug} className="lib-area-link">
            {note.title}
          </span>
        ))}
        {remaining > 0 ? <span className="lib-area-more">+{remaining} more</span> : null}
      </span>
    </Link>
  );
}

type LibraryKind = "notes" | "docs" | "learnings" | "diagrams";
type LibraryFilter = "all" | LibraryKind;

interface LibraryItemBase {
  key: string;
  kind: LibraryKind;
  title: string;
  /** Where the item lives, in words: an area or section label, never a file path. */
  location: string;
  searchText: string;
  modified: number;
}

type LibraryItem = LibraryItemBase & (
  | { source: "note"; note: NoteSummary }
  | { source: "doc"; doc: DocSummary }
  | { source: "learning"; learning: LearningEntry }
  | { source: "diagram"; diagram: DiagramSummary }
);

function RowContent({
  icon,
  title,
  detail,
  meta,
}: {
  icon: ReactNode;
  title: string;
  detail?: string;
  meta: string;
}) {
  return (
    <>
      {icon}
      <span className="min-w-0 flex-1">
        <span className="lib-recent-title block">{title}</span>
        {detail ? <span className="block truncate text-[11px] text-text-subtle">{detail}</span> : null}
      </span>
      <span className="lib-recent-meta">{meta}</span>
    </>
  );
}

function noteIcon(note: NoteSummary) {
  return note.isDiagram
    ? <PenTool size={13} className="lib-card-icon" aria-hidden />
    : <NotebookPen size={13} className="lib-card-icon" aria-hidden />;
}

function buildLibraryItems({
  notes,
  docs,
  learnings,
  diagrams,
}: {
  notes: NoteSummary[];
  docs: DocSummary[];
  learnings: LearningEntry[];
  diagrams: DiagramSummary[];
}): LibraryItem[] {
  const diagramPaths = new Set(diagrams.map((entry) => entry.path));
  const noteItems = notes
    .filter((note) => !note.slug.startsWith("learnings/") && !diagramPaths.has(note.slug))
    .map<LibraryItem>((note) => ({
      key: `note:${note.slug}:${note.isDiagram}`,
      kind: note.isDiagram ? "diagrams" : "notes",
      source: "note",
      note,
      title: note.title,
      location: getAreaMeta(note.area).label,
      searchText: `${note.title} ${note.slug} ${note.summary ?? ""}`.toLowerCase(),
      modified: note.modified,
    }));
  const docItems = docs.map<LibraryItem>((doc) => ({
    key: `doc:${doc.slug}`,
    kind: "docs",
    source: "doc",
    doc,
    title: doc.title,
    location: "Docs",
    searchText: `${doc.title} ${doc.slug} ${doc.description ?? ""} ${doc.tags.join(" ")}`.toLowerCase(),
    modified: doc.modified,
  }));
  const learningItems = learnings.map<LibraryItem>((learning) => ({
    key: `learning:${learning.category}`,
    kind: "learnings",
    source: "learning",
    learning,
    title: learning.title,
    location: "Learnings",
    searchText: `${learning.title} ${learning.category} ${learning.preview}`.toLowerCase(),
    modified: learning.modified,
  }));
  const diagramItems = diagrams.map<LibraryItem>((diagram) => ({
    key: `diagram:${diagram.path}`,
    kind: "diagrams",
    source: "diagram",
    diagram,
    title: diagram.name,
    location: "Diagrams",
    searchText: `${diagram.name} ${diagram.path}`.toLowerCase(),
    modified: diagram.modified,
  }));
  return [...noteItems, ...docItems, ...learningItems, ...diagramItems].sort(
    (left, right) => right.modified - left.modified || left.title.localeCompare(right.title),
  );
}

/** The flat, everything-matching list. Only shown while there is a query to narrow it. */
function SearchResults({ items, query }: { items: LibraryItem[]; query: string }) {
  const router = useRouter();
  const [filter, setFilter] = useState<LibraryFilter>("all");
  const [visibleCount, setVisibleCount] = useState(RESULTS_PAGE_SIZE);
  const [expanded, setExpanded] = useState<string | null>(null);
  const detailKey = expanded ? `/api/learnings?category=${encodeURIComponent(expanded)}` : null;
  const {
    data: detail,
    isLoading: detailLoading,
    error: detailError,
    mutate: mutateDetail,
  } = useLive<LearningDetail>(detailKey);

  const matches = items.filter((item) => item.searchText.includes(query));
  const counts: Record<LibraryFilter, number> = { all: matches.length, notes: 0, docs: 0, learnings: 0, diagrams: 0 };
  for (const item of matches) counts[item.kind] += 1;
  const kinds: { value: LibraryKind; label: string }[] = [
    { value: "notes", label: "Notes" },
    { value: "docs", label: "Docs" },
    { value: "learnings", label: "Learnings" },
    { value: "diagrams", label: "Diagrams" },
  ];
  const options: ToggleOption<LibraryFilter>[] = [
    { value: "all", label: "All", count: counts.all },
    // A kind with no matches is noise, not a choice.
    ...kinds.filter((kind) => counts[kind.value] > 0).map((kind) => ({ ...kind, count: counts[kind.value] })),
  ];
  const activeFilter = filter !== "all" && counts[filter] === 0 ? "all" : filter;
  const filtered = matches.filter((item) => activeFilter === "all" || item.kind === activeFilter);

  function changeFilter(next: LibraryFilter) {
    setFilter(next);
    setVisibleCount(RESULTS_PAGE_SIZE);
    setExpanded(null);
  }

  if (matches.length === 0) {
    return (
      <EmptyState
        icon={<BookOpen size={32} />}
        title="No matching items"
        subtitle="Search covers titles, previews and paths across notes, docs, learnings and diagrams."
      />
    );
  }

  return (
    <section className="lib-section" aria-label="Search results">
      {options.length > 2 ? (
        <div className="mb-3 min-w-0 overflow-x-auto pb-1 max-sm:[&>div]:flex-wrap max-sm:[&_button]:min-h-11">
          <ToggleGroup options={options} value={activeFilter} onChange={changeFilter} aria-label="Result type" />
        </div>
      ) : null}
      <p className="mb-2 text-xs text-text-subtle" aria-live="polite">
        {filtered.length} {filtered.length === 1 ? "result" : "results"}
      </p>
      <ul className="lib-recent [&>li]:relative" style={{ overflow: "visible" }}>
        {filtered.slice(0, visibleCount).map((item) => {
          const meta = DATE_FORMAT.format(new Date(item.modified));
          if (item.source === "learning") {
            const isOpen = expanded === item.learning.category;
            return (
              <li key={item.key} className="p-1">
                <LearningCard
                  entry={item.learning}
                  isOpen={isOpen}
                  onToggle={() => setExpanded(isOpen ? null : item.learning.category)}
                  detail={isOpen ? detail : undefined}
                  detailLoading={isOpen && detailLoading}
                  detailError={isOpen ? detailError : undefined}
                  onRetryDetail={() => void mutateDetail()}
                  showType
                />
              </li>
            );
          }
          if (item.source === "diagram") {
            return (
              <DiagramRecentRow
                key={item.key}
                file={{ path: item.diagram.path, name: item.diagram.name, modified: item.diagram.modified }}
                onChanged={() => router.refresh()}
              >
                <Link href={item.diagram.href} className="lib-recent-row" onContextMenu={(event) => event.preventDefault()}>
                  <RowContent icon={<PenTool size={13} className="lib-card-icon" aria-hidden />} title={item.title} detail={item.location} meta={meta} />
                </Link>
              </DiagramRecentRow>
            );
          }
          if (item.source === "doc") {
            return (
              <li key={item.key}>
                <DocRow doc={item.doc} className="lib-recent-item">
                  <DocRowLink href={item.doc.href} className="lib-recent-row">
                    <RowContent icon={<FileText size={13} className="lib-card-icon" aria-hidden />} title={item.title} detail={item.location} meta={meta} />
                  </DocRowLink>
                </DocRow>
              </li>
            );
          }
          return (
            <li key={item.key}>
              <NoteListRow note={item.note} className="lib-recent-row">
                <RowContent icon={noteIcon(item.note)} title={item.title} detail={item.location} meta={meta} />
              </NoteListRow>
            </li>
          );
        })}
      </ul>
      {filtered.length > visibleCount ? (
        <button type="button" className="btn btn-ghost text-xs mt-3" onClick={() => setVisibleCount((count) => count + RESULTS_PAGE_SIZE)}>
          Show more
        </button>
      ) : null}
    </section>
  );
}

function SectionTitle({ children }: { children: ReactNode }) {
  return <h2 className="lib-areas-title">{children}</h2>;
}

export function NotesLandingPage({
  areas,
  notes,
  docs,
  learnings,
  diagrams,
  sourceErrors,
}: {
  areas: NoteAreaGroup[];
  notes: NoteSummary[];
  docs: DocSummary[];
  learnings: LearningEntry[];
  diagrams: DiagramSummary[];
  sourceErrors: string[];
}) {
  const router = useRouter();
  const [search, setSearch] = useState("");
  const query = search.trim().toLowerCase();

  const items = useMemo(
    () => buildLibraryItems({ notes, docs, learnings, diagrams }),
    [notes, docs, learnings, diagrams],
  );

  const { written, generated, recent } = useMemo(() => {
    const folders = areas
      .filter((area) => !OWN_SCREEN_AREAS.has(area.meta.id))
      .map((area) => ({ ...area, notes: area.notes.filter((note) => !note.isDiagram) }))
      .filter((area) => area.notes.length > 0);
    const byHand = folders.filter((area) => !area.meta.generated);
    return {
      written: byHand,
      generated: folders.filter((area) => area.meta.generated),
      recent: byHand
        .flatMap((area) => area.notes)
        .sort((left, right) => right.modified - left.modified)
        .slice(0, RECENT_COUNT),
    };
  }, [areas]);

  const collections = [
    { href: "/docs", label: "Docs", count: docs.length, icon: <FileText size={13} aria-hidden /> },
    { href: "/learnings", label: "Learnings", count: learnings.length, icon: <Sparkles size={13} aria-hidden /> },
    { href: "/diagrams", label: "Diagrams", count: diagrams.length, icon: <PenTool size={13} aria-hidden /> },
  ].filter((collection) => collection.count > 0);
  const empty = items.length === 0;

  return (
    <div className="lib-shell" data-layout="wide">
      <div className="lib-main">
        <header className="lib-hero">
          <div className="flex flex-col items-start justify-between gap-4 md:flex-row md:items-center">
            <h1 className="lib-hero-title">Library</h1>
            <div className="flex flex-wrap items-center gap-2">
            <Link href="/notes/area/radar" className="btn btn-ghost min-h-11 text-xs sm:min-h-8">Radar notes</Link>
            <NewNoteButton
              className="btn btn-primary text-xs flex items-center gap-1 shrink-0"
              label="New note"
              icon={<Plus size={14} aria-hidden />}
            />
            </div>
          </div>
          <SearchInput
            value={search}
            onChange={setSearch}
            placeholder="Search the library"
            aria-label="Search notes, docs, learnings and diagrams"
            wrapperClassName="mt-4"
          />
        </header>

        {sourceErrors.length > 0 ? (
          <FetchError
            message={`Could not load ${sourceErrors.join(", ")}. Other library items are still available.`}
            onRetry={() => router.refresh()}
          />
        ) : null}

        {query ? (
          <SearchResults key={query} items={items} query={query} />
        ) : empty ? (
          <EmptyState
            icon={<BookOpen size={32} />}
            title="Nothing in the library yet"
            action={sourceErrors.length === 0 ? (
              <NewNoteButton className="btn btn-ghost text-xs" label="Create your first note" />
            ) : undefined}
          />
        ) : (
          <>
            {recent.length > 0 ? (
              <section className="lib-section">
                <SectionTitle>Recent</SectionTitle>
                <ul className="lib-recent">
                  {recent.map((note) => (
                    <li key={note.slug}>
                      <NoteListRow note={note} className="lib-recent-row">
                        <RowContent
                          icon={noteIcon(note)}
                          title={note.title}
                          detail={getAreaMeta(note.area).label}
                          meta={DATE_FORMAT.format(new Date(note.modified))}
                        />
                      </NoteListRow>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}

            {written.length > 0 ? (
              <section className="lib-section">
                <SectionTitle>Your notes</SectionTitle>
                <div className="lib-area-grid">
                  {written.map((area) => (
                    <AreaCard key={area.meta.id} area={area} />
                  ))}
                </div>
              </section>
            ) : null}

            {generated.length > 0 ? (
              <section className="lib-section">
                <SectionTitle>Written by agents</SectionTitle>
                <ul className="lib-recent">
                  {generated.map((area) => (
                    <li key={area.meta.id}>
                      <Link href={`/notes/area/${encodeURIComponent(area.meta.id)}`} className="lib-recent-row">
                        <RowContent
                          icon={<DocIcon name={area.meta.icon} fallback={Folder} size={13} className="lib-card-icon" aria-hidden />}
                          title={area.meta.label}
                          detail={area.meta.description}
                          meta={`${area.notes.length} ${area.notes.length === 1 ? "note" : "notes"}`}
                        />
                      </Link>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}

            <nav className="lib-section flex flex-wrap items-center gap-2" aria-label="More in the library">
              {collections.map((collection) => (
                <Link key={collection.href} href={collection.href} className="btn btn-ghost text-xs flex items-center gap-1.5 no-underline">
                  {collection.icon}
                  {collection.label}
                  <span className="text-text-subtle">{collection.count}</span>
                  <ArrowRight size={12} aria-hidden />
                </Link>
              ))}
              <Link href={notesChecklistsHref()} className="btn btn-ghost text-xs flex items-center gap-1.5 no-underline">
                <ListChecks size={13} aria-hidden />
                Checklists
                <ArrowRight size={12} aria-hidden />
              </Link>
            </nav>
          </>
        )}
      </div>
    </div>
  );
}
