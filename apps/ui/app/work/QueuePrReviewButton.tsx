"use client";

import { useState } from "react";
import type { GithubPrRow, PrReviewQueueEntry } from "@shared/github/pr-types";
import { useToast } from "@/lib/hooks/use-toast";

export function QueuePrReviewButton({ pr, review, onQueued }: {
  pr: GithubPrRow;
  review?: PrReviewQueueEntry;
  onQueued: () => void;
}) {
  const [pending, setPending] = useState(false);
  const toast = useToast();
  const running = review?.state === "queued" || review?.state === "running";
  const queue = async () => {
    setPending(true);
    try {
      const response = await fetch("/api/github/prs/auto-review", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url: pr.url }),
      });
      const result = await response.json() as {
        error?: string;
        started?: Array<{ url: string }>;
        skipped?: Array<{ reason: string }>;
        errors?: Array<{ error: string }>;
      };
      if (!response.ok || result.errors?.length) throw new Error(result.error ?? result.errors?.[0]?.error ?? "Could not queue this review.");
      if (!result.started?.length && !result.skipped?.some(item => item.reason === "already-reviewed-head")) {
        throw new Error("This PR could not be queued. Refresh the list and try again.");
      }
      onQueued();
      toast.info("Review queued. It will appear in Ready for you once the note is saved.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not queue this review.");
    } finally {
      setPending(false);
    }
  };
  return <button type="button" className="btn btn-ghost" disabled={pending || running || pr.draft}
    title={pr.draft ? "This PR is still a draft." : "Review in the background and save a note."}
    onClick={() => void queue()}>
    {pending ? "Queueing…" : running ? "Review queued" : review?.state === "failed" ? "Retry review" : "Queue review"}
  </button>;
}
