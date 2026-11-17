"use client";

import { useEffect, useState } from "react";
import Link, { useRouter } from "@/lib/navigation";
import { useLive } from "@/lib/hooks/use-fetch";
import { FetchError } from "@/components/ui/FetchError";
import { SkeletonRows } from "@/components/ui/SkeletonRows";
import { apiPost } from "@/lib/api-client";
import { paseoPluginWriteInput, type TranscriptResults } from "../../../../packages/shared/paseo-plugins";

export function ConversationResults({ query }: { query: string }) {
  const router = useRouter();
  const [restoring, setRestoring] = useState<string | null>(null), [restoreError, setRestoreError] = useState("");
  const [debounced, setDebounced] = useState("");
  useEffect(() => { const timer = setTimeout(() => setDebounced(query.trim()), 350); return () => clearTimeout(timer); }, [query]);
  const { data, error, mutate } = useLive<TranscriptResults>(debounced ? `/api/paseo/plugins?view=transcripts&query=${encodeURIComponent(debounced)}` : null);
  async function restore(agentId: string) {
    setRestoring(agentId); setRestoreError("");
    try {
      await apiPost("/api/paseo/plugins", paseoPluginWriteInput, { action: "restore", agentId }, { signal: AbortSignal.timeout(150_000) });
      router.push(`/agents?conversation=${encodeURIComponent(agentId)}`);
    } catch (error) { setRestoreError(error instanceof Error ? error.message : "Could not restore the conversation."); }
    finally { setRestoring(null); }
  }
  if (!query.trim()) return <p className="text-sm text-text-muted">Search active and archived agent conversations on this Paseo host.</p>;
  if (query.trim() !== debounced || (!data && !error)) return <SkeletonRows count={3} height={96} />;
  if (error) return <div className="space-y-2"><FetchError message={error.message} onRetry={() => void mutate()} /><Link href="/agents?view=tools&tool=plugins" className="text-sm text-accent">Plugin status</Link></div>;
  if (!data) return null;
  return <div className="space-y-3">
    {restoreError && <p role="alert" className="text-sm text-danger">{restoreError}</p>}
    <p className="text-xs text-text-subtle">{data.results.length} conversations · {data.searchedAgents} searched{data.truncated ? " · Partial results; narrow your search" : ""}{data.fallback ? " · Literal search while the index is unavailable" : ""}</p>
    {!data.results.length && <p className="text-sm text-text-muted">No matching conversations. Try another phrase.</p>}
    {data.results.map(result => <section key={result.agentId} className="card p-4 space-y-3">
      <div>{result.archived ? <h2 className="font-medium">{result.title}</h2> : <Link href={`/agents?conversation=${encodeURIComponent(result.agentId)}`} className="font-medium text-accent">{result.title}</Link>}<p className="text-xs text-text-subtle mt-1">{result.workspace}{result.archived ? " · Archived" : ""}</p></div>
      {result.archived && <div className="flex gap-2 items-center flex-wrap"><button type="button" className="btn btn-ghost" disabled={!!restoring} onClick={() => void restore(result.agentId)}>{restoring === result.agentId ? "Restoring…" : "Restore and open"}</button><p className="text-xs text-text-subtle">Returns this conversation to Paseo&apos;s sidebar.</p></div>}
      {result.snippets.map((snippet, index) => <div key={`${snippet.lineNumber}:${index}`} className="text-sm"><p className="text-xs text-text-subtle mb-1">{snippet.role} · line {snippet.lineNumber}</p><p className="whitespace-pre-wrap break-words text-text-muted">{snippet.before}<mark className="bg-accent/15 text-text">{snippet.match}</mark>{snippet.after}</p></div>)}
    </section>)}
  </div>;
}
