"use client";

import { useState } from "react";
import { ChevronRight } from "lucide-react";
import Link from "@/lib/navigation";
import { useLive } from "@/lib/hooks/use-fetch";
import { FetchError, SkeletonRows } from "@/components";
import { SearchInput } from "@/components/ui/SearchInput";
import { SimpleMarkdown } from "@/components/ui/SimpleMarkdown";
import { NotesAreaPage } from "@/components/notes/NotesAreaPage";
import { PersonalRadarNoteAction } from "./PersonalRadarNoteAction";
import { getAreaMeta } from "../../../../packages/shared/ui-lib/notes/note-areas";
import type { NoteSection } from "../../../core/src/lib/notes/note-index";
import type { CapabilityDigest } from "../../../core/src/lib/capability/digest";

const DATE_TIME = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short" });

function scanDate(iso: string): string {
  return DATE_TIME.format(new Date(iso));
}

function SavedSummary({ digest }: { digest: CapabilityDigest }) {
  const [open, setOpen] = useState(false);
  const headline = digest.headline.replace(/^This week:/, "Scan summary:");
  return (
    <details className="group border-t border-border py-3" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="flex min-h-11 cursor-pointer list-none items-start gap-2 [&::-webkit-details-marker]:hidden">
        <ChevronRight size={14} className="mt-1 shrink-0 text-text-muted transition-transform group-open:rotate-90" aria-hidden />
        <span className="min-w-0">
          <span className="block text-sm font-medium text-text">{headline}</span>
          <span className="mt-1 block text-xs text-text-muted">
            <time dateTime={digest.createdAt}>{scanDate(digest.createdAt)}</time>
            {digest.repoCount !== undefined ? ` · ${digest.repoCount} repos` : ""}
          </span>
          <span className="mt-1 block text-xs text-text-subtle">
            {digest.fromCreatedAt ? `Compared with ${scanDate(digest.fromCreatedAt)}` : digest.fromId ? "Previous scan date unavailable" : "First scan baseline"}
          </span>
        </span>
      </summary>
      {open ? <div className="space-y-3 pt-3 text-xs text-text-muted">
        {/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(digest.id) ? <p>Historical summary. Counts and labels reflect the scan coverage used at the time.</p> : null}
        {digest.warnings?.map((warning) => <p key={warning} className="text-warning">{warning}</p>)}
        <SimpleMarkdown text={digest.markdown.replace(/^#[^\n]*\n+/, "")} compact />
        {digest.notePath ? <Link href={`/notes/${digest.notePath.replace(/\.md$/, "").split("/").map(encodeURIComponent).join("/")}`} className="inline-flex min-h-11 items-center text-accent hover:underline">Open saved note</Link> : null}
      </div> : null}
    </details>
  );
}

export function RadarNotesPage({ sections }: { sections: NoteSection[] }) {
  const { data, error, mutate } = useLive<{ digests: CapabilityDigest[] }>("/api/capability/digest", { refreshInterval: 0 });
  const [search, setSearch] = useState("");
  const query = search.trim().toLowerCase();
  const digests = data?.digests ?? [];
  const filtered = digests.filter((digest) => `${digest.headline} ${digest.createdAt} ${digest.markdown}`.toLowerCase().includes(query));
  const personalRadarExists = sections.some((section) => section.notes.some((note) => note.slug === "radar/personal-radar"));

  return (
    <NotesAreaPage meta={{ ...getAreaMeta("radar"), label: "Radar notes" }} sections={sections} prev={null} next={null}>
      <div className="mb-6 flex flex-wrap items-center gap-2">
        <Link href="/repos?view=radar" className="btn btn-ghost min-h-11 text-xs sm:min-h-8">Open Capability Radar</Link>
        <p className="text-xs text-text-muted">Review current signals, scan repos or generate a summary.</p>
      </div>
      <section className="lib-section" aria-labelledby="technology-choices">
        <h2 id="technology-choices" className="lib-note-section-title">Your technology choices</h2>
        <p className="mb-3 text-sm text-text-muted">Record what to adopt, trial, assess or hold, with a reason and a date to revisit the decision.</p>
        <PersonalRadarNoteAction exists={personalRadarExists} />
      </section>
      <section className="lib-section" aria-labelledby="saved-scan-summaries">
        <h2 id="saved-scan-summaries" className="lib-note-section-title">Saved scan summaries{data ? ` · ${digests.length}` : ""}</h2>
        <p className="mb-3 text-sm text-text-muted">Generated history across all scanned repos. Each summary compares two scans; the interval depends on when they ran.</p>
        {error ? <FetchError message="Could not load saved Radar summaries." onRetry={() => void mutate()} /> : null}
        {!data && !error ? <SkeletonRows count={3} height={72} variant="list" /> : null}
        {data && digests.length === 0 ? <p className="text-sm text-text-muted">No summaries saved yet. Open Capability Radar, choose All repos, then Generate under Scan summary.</p> : null}
        {digests.length > 0 ? <>
          <SearchInput value={search} onChange={setSearch} placeholder="Search summaries by repo, technology or date" wrapperClassName="mb-3" />
          {filtered.map((digest) => <SavedSummary key={digest.id} digest={digest} />)}
          {filtered.length === 0 ? <p className="text-sm text-text-muted">No summaries match this search.</p> : null}
        </> : null}
      </section>
    </NotesAreaPage>
  );
}
