"use client";

import { useState } from "react";
import Link from "@/lib/navigation";
import { ImageViewer } from "@/components/ui/ImageViewer";
import { FetchError, LoadingLine } from "@/components";
import { useLive } from "@/lib/hooks/use-fetch";
import { formatShortDate } from "@/lib/format-date";
import type { SearchDateRange } from "@shared/search-date-range";

interface SearchData {
  total: number; indexed: number; failed: number; unavailable: number; queued: number; truncated: boolean;
  matches: Array<{ name: string; url: string; snippet: string; modified?: number; source?: { title: string; href: string } }>;
}
export function ScreenshotSearch({ query, dates = {} }: { query: string; dates?: SearchDateRange }) {
  const params = new URLSearchParams({ q: query.trim() });
  if (dates.from) params.set("from", dates.from);
  if (dates.to) params.set("to", dates.to);
  const search = useLive<SearchData>(`/api/notes-media/search?${params}`, { keepPreviousData: false });
  const [indexing, setIndexing] = useState(false);
  const [failure, setFailure] = useState("");
  const [selected, setSelected] = useState<SearchData["matches"][number]>();
  async function index() {
    setIndexing(true);
    setFailure("");
    try {
      const result = await fetch("/api/notes-media/search", { method: "POST" });
      if (!result.ok) throw new Error("Couldn’t queue screenshot indexing. Try again.");
      await search.mutate();
    } catch (error) { setFailure(error instanceof Error ? error.message : "Couldn’t index screenshots."); }
    finally { setIndexing(false); }
  }
  return <section aria-label="Screenshot text search">
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
      <p className="text-xs text-text-muted">{search.data ? `${search.data.indexed} of ${search.data.total} images have recognised text${search.data.queued ? " · indexing in the background" : ""}` : "Reading screenshots…"} · Text stays on this computer.</p>
      <button type="button" className="btn btn-ghost" disabled={indexing || !!search.data?.queued} onClick={() => void index()}>{indexing ? "Queuing…" : "Index image text"}</button>
    </div>
    {search.isLoading ? <LoadingLine message="Reading screenshot index…" /> : null}
    {failure || search.error ? <FetchError message={failure || search.error.message} onRetry={() => void search.mutate()} /> : null}
    {search.data?.unavailable ? <p className="mb-4 text-xs text-text-muted">Local OCR requires macOS with Swift command-line tools. Your images remain available.</p> : null}
    {search.data?.failed ? <p className="mb-4 text-xs text-text-muted">{search.data.failed} images could not be indexed. Use “Index image text” to retry.</p> : null}
    <p className="mb-4 text-xs text-text-muted">Search visible text, filenames, captions or the notes they belong to. Images attached to task notes are included.</p>
    {search.data && !search.data.matches.length ? <p className="text-sm text-text-muted">No screenshots match. Try different words or widen the date range.</p> : null}
    {search.data?.matches.length ? <p className="mb-3 text-xs text-text-subtle">{search.data.matches.length} screenshot{search.data.matches.length === 1 ? "" : "s"}{query.trim() ? ` matching “${query.trim()}”` : ""}</p> : null}
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{search.data?.matches.map(item => <div key={item.url} className="card overflow-hidden">
      <button type="button" className="card-body w-full text-left" aria-label={`Open screenshot: ${item.source?.title ?? item.name}`} onClick={() => setSelected(item)}>
        <img src={item.url} alt="" loading="lazy" className="mb-3 h-36 w-full rounded object-contain" />
        <p className="text-xs whitespace-pre-wrap line-clamp-3">{item.snippet}</p>
        <span className="mt-2 block text-xs text-text-muted">Open image{item.modified ? ` · ${formatShortDate(item.modified)}` : ""}</span>
      </button>
      {item.source ? <div className="px-4 pb-3"><Link href={item.source.href} className="block truncate text-xs text-accent hover:underline" title={item.source.title}>Note: {item.source.title}</Link></div> : null}
    </div>)}</div>
    {search.data?.truncated ? <p className="mt-3 text-xs text-text-muted">Showing the first 50 matches. Refine the search for fewer results.</p> : null}
    {selected ? <ImageViewer label="Screenshot text match" images={[{ url: selected.url, caption: selected.snippet }]} onClose={() => setSelected(undefined)} /> : null}
  </section>;
}
