"use client";

import { useRef, useState } from "react";
import { mutate } from "swr";
import { useConfirm } from "@/components/shell/ConfirmDialog";
import { useToast } from "@/lib/hooks/use-toast";
import { runTaskAction } from "@/lib/storyboard/task-action";
import { profileHeaders } from "@shared/tasks/profile-scope";
import { parseGithubPrUrl } from "@shared/ui-lib/entity-links/parse-pr";
import type { GithubMergePreview } from "@shared/github/merge-types";
import { requestAgentRun } from "@/lib/agent-handoff";

export function MergePrButton({ taskId, date, url, profile, disabled }: { taskId?: string; date?: string; url: string; profile?: string; disabled: boolean }) {
  const confirm = useConfirm();
  const toast = useToast();
  const lock = useRef(false);
  const [label, setLabel] = useState("Merge");
  const [settled, setSettled] = useState(false);
  const [pending, setPending] = useState(false);
  const pr = parseGithubPrUrl(url);
  const merge = async () => {
    if (!pr || lock.current) return;
    lock.current = true;
    setPending(true);
    try {
      setLabel("Checking…");
      const response = await fetch(`/api/github/prs/merge?${new URLSearchParams({ repo: pr.repo, number: String(pr.number) })}`, { headers: profileHeaders(profile), cache: "no-store" });
      const preview = await response.json() as GithubMergePreview & { error?: string };
      if (!response.ok) throw new Error(preview.error ?? "Couldn't check the PR's review threads.");
      const blocked = preview.threads.some((thread) => !thread.viewerCanResolve);
      if (blocked) throw new Error("You don't have permission to resolve every review thread. Open the PR on GitHub to continue.");
      const threads = preview.threads.map((thread) => `${thread.path}${thread.line ? `:${thread.line}` : ""} — @${thread.author}\n${thread.body}`).join("\n\n");
      const message = "Merge the approved PR now, join the repository's merge queue, or enable auto-merge while required checks finish. If merge conflicts block it, an agent chat will resolve them, run checks, push the fix and finish the merge. GitHub's branch rules still apply. Squash is used where allowed; otherwise an allowed merge method is used.";
      if (!await confirm({ title: `Merge ${pr.repo}#${pr.number}?`, message: threads ? `${preview.threads.length} unresolved review thread${preview.threads.length === 1 ? "" : "s"}. Continuing marks these as resolved before requesting the merge.\n\n${threads}\n\n${message}` : message, confirmLabel: threads ? "Resolve and merge" : "Merge or queue" })) return;
      setLabel("Merging…");
      await runTaskAction(taskId ?? url, "merge-pr", async () => {
        try {
          const response = await fetch("/api/integrations/actions", {
            method: "POST", headers: { "Content-Type": "application/json", ...profileHeaders(profile) },
            body: JSON.stringify({ action: "pr.merge", provider: "github", account: "default", ref: { provider: "github", account: "default", kind: "pr", id: `${pr.repo}/${pr.number}` }, expectedHeadSha: preview.headSha, resolveThreads: preview.threads.map(({ id, revision }) => ({ id, revision })) }),
          });
          const data = await response.json() as { error?: string; code?: string; outcome?: string; result?: { state: string; detail?: string; code?: string } };
          if (response.ok && data.result?.state === "succeeded") {
            toast.success(data.result.detail ?? "Merge requested.");
            setLabel("Requested"); setSettled(true);
            return { ok: true };
          }
          if (data.outcome !== "unknown" && data.result?.state !== "unknown" && (data.code ?? data.result?.code) === "merge-conflicts") {
            setLabel("Starting chat…");
            try {
              const resolution = await fetch("/api/github/prs/merge", {
                method: "POST", headers: { "Content-Type": "application/json", ...profileHeaders(profile) },
                body: JSON.stringify({ repo: pr.repo, number: pr.number, expectedHeadSha: preview.headSha, ...(taskId && date ? { taskId, date } : {}) }),
              });
              const started = await resolution.json() as { error?: string; run?: { id: string; state: string; error?: string | null } };
              if (started.run?.id) { requestAgentRun(started.run.id); setLabel("Check chat"); setSettled(true); }
              if (!resolution.ok || !started.run || started.run.state === "failed" || started.run.state === "needs-attention") {
                toast.error(started.error ?? started.run?.error ?? "Couldn't start the conflict-resolution chat.");
                return { ok: false };
              }
              toast.success("Chat started to resolve conflicts and merge the PR.");
              return { ok: true };
            } catch {
              setLabel("Check chat"); setSettled(true);
              toast.error("Couldn't confirm the conflict-resolution chat started. Check Chats before retrying.");
              return { ok: false };
            }
          }
          if (data.outcome === "unknown" || data.result?.state === "unknown") { setLabel("Check PR"); setSettled(true); }
          toast.error(data.error ?? "Couldn't merge the PR. Check it on GitHub before retrying.");
          return { ok: false };
        } catch {
          setLabel("Check PR"); setSettled(true);
          toast.error("Couldn't confirm the merge outcome. Check the PR on GitHub before retrying.");
          return { ok: false };
        } finally {
          void mutate((key) => typeof key === "string" && (key.startsWith("/api/github/") || key.startsWith("/api/storyboard") || key.startsWith("/api/tasks/agent-runs") || key.startsWith("/api/tasks/workflow") || key.startsWith("/api/sidebar/counts")));
        }
      }, profile);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Couldn't check the PR before merging.");
    } finally {
      lock.current = false;
      setPending(false);
      setLabel((current) => current === "Merging…" || current === "Checking…" || current === "Starting chat…" ? "Merge" : current);
    }
  };
  return <button type="button" className="btn btn-ghost" disabled={disabled || pending || settled || !pr} aria-busy={pending || undefined} aria-label={pr ? `${label} ${pr.repo}#${pr.number}` : "Merge PR"} onClick={() => void merge()}>{label}</button>;
}
