"use client";

import { useEffect, useState } from "react";
import { mutate } from "swr";
import { ExternalLink } from "lucide-react";
import { ModalShell } from "@/components/shell/ModalShell";
import { SearchInput } from "@/components/ui/SearchInput";
import { SkeletonRows } from "@/components/ui/SkeletonRows";
import { FetchError } from "@/components/ui/FetchError";
import { PersonChip } from "@/components/PersonChip";
import { useLive } from "@/lib/hooks/use-fetch";
import { useToast } from "@/lib/hooks/use-toast";
import { openInBrowser } from "@/lib/desktop/bridge";
import { clearAssignPrompt, useAssignPrompt } from "@/lib/jira/assign-prompt";
import { profileHeaders } from "@shared/tasks/profile-scope";
import type { JiraAssignableUser } from "../../../core/src/lib/jira/assignable";

const SEARCH_DELAY_MS = 250;

/**
 * Asked once a ticket lands in review: hand it to a reviewer, or keep it. Mounted once for the whole app,
 * because a ticket can be moved from a board row, a Jira row, a note chip or a menu.
 */
export function JiraAssignPrompt() {
  const prompt = useAssignPrompt();
  const toast = useToast();
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  const [assigning, setAssigning] = useState<string | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => setSearch(query.trim()), SEARCH_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [query]);
  // A new ticket starts from an empty search.
  const key = prompt?.key;
  useEffect(() => { setQuery(""); setSearch(""); setAssigning(null); }, [key]);

  const users = useLive<{ users?: JiraAssignableUser[] }>(
    key ? `/api/jira/ticket/${encodeURIComponent(key)}/assignees?query=${encodeURIComponent(search)}` : null,
    { refreshInterval: 0, keepPreviousData: true, shouldRetryOnError: false },
  );
  if (!prompt || !key) return null;

  const assign = async (user: JiraAssignableUser) => {
    if (assigning) return;
    setAssigning(user.accountId);
    try {
      const res = await fetch(`/api/jira/ticket/${encodeURIComponent(key)}/assign`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...profileHeaders(prompt.profile) },
        body: JSON.stringify({ assignee: user.accountId }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        toast.error(`${key} wasn't assigned${body.error ? `: ${body.error}` : "."}`, { duration: 9000 });
        return;
      }
      toast.success(`${key} assigned to ${user.displayName}`);
      // It leaves "my tickets", so the lists that showed it need the server's answer.
      void mutate("/api/jira/tickets");
      void mutate("/api/sidebar/counts");
      clearAssignPrompt();
    } catch {
      toast.error(`Couldn't reach DevHub to assign ${key}. Check Jira before retrying.`, { duration: 9000 });
    } finally {
      setAssigning(null);
    }
  };

  const list = users.data?.users;
  return (
    <ModalShell
      open
      onClose={clearAssignPrompt}
      title={`Assign ${key} to a reviewer?`}
      description={`${key} is now in ${prompt.status}. Pick who reviews it, or keep it with you.`}
      maxWidth="max-w-md"
      footer={
        <div className="flex items-center justify-between gap-2">
          <button type="button" className="btn btn-ghost" onClick={() => void openInBrowser(`${window.location.origin}/api/jira/ticket/${encodeURIComponent(key)}/redirect`)}>
            <ExternalLink size={12} aria-hidden /> Open in Jira
          </button>
          <button type="button" className="btn" onClick={clearAssignPrompt}>Keep it with me</button>
        </div>
      }
    >
      <SearchInput value={query} onChange={setQuery} placeholder="Search people by name…" autoFocus isLoading={users.isLoading && !!list} wrapperClassName="mb-2" />
      {/* Reserve the list's height so the footer doesn't jump under the pointer as results arrive. */}
      <div className="min-h-44">
        {users.error ? <FetchError bare message="Couldn't search Jira users. Open the ticket in Jira to assign it." onRetry={() => void users.mutate()} /> : null}
        {!users.error && !list ? <SkeletonRows count={4} /> : null}
        {!users.error && list && list.length === 0 ? <p className="py-3 text-sm text-text-subtle">No one matches{search ? ` “${search}”` : ""}. Jira only lists people who can be assigned this ticket.</p> : null}
        {!users.error && list && list.length > 0 ? (
          <ul className="grid gap-1" aria-label={`People who can review ${key}`}>
            {list.map((user) => (
              <li key={user.accountId}>
                <button
                  type="button"
                  className="btn btn-ghost w-full justify-start"
                  disabled={assigning !== null}
                  aria-busy={assigning === user.accountId || undefined}
                  onClick={() => void assign(user)}
                >
                  <PersonChip name={user.displayName} avatarUrl={user.avatarUrl} size={18} />
                  {assigning === user.accountId ? <span className="ml-auto text-xs text-text-subtle">Assigning…</span> : null}
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </ModalShell>
  );
}
