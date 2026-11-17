"use client";

import { useMemo } from "react";
import { useOwnedPrs } from "@/lib/github/use-owned-prs";
import { useLive } from "@/lib/hooks/use-fetch";
import { reviewedPrs, type ReviewNoteSummary } from "@/lib/storyboard/reviewed-prs";
import type { GithubPrsApiPayload, PrReviewQueueEntry } from "@shared/github/pr-types";
import { profileKey } from "@shared/tasks/profile-scope";
import { isViewerPr, prIdentity, visibleWorkReviewPrs } from "../../../../packages/shared/ui-lib/github/actionable-prs";

/**
 * The PR reviews tab's "Ready for you" count: other people's PRs that already have a review note.
 * The whole list runs to every open PR in the owned repos, which is not a number to act on.
 * Same SWR keys as the tab, so opening the tab reuses what this loaded. Undefined until the notes load.
 */
export function useWorkReviewCount(profileId: string | undefined): number | undefined {
  const enabled = profileId !== undefined;
  const owned = useOwnedPrs(profileId, enabled);
  const requested = useLive<GithubPrsApiPayload>(enabled ? profileKey("/api/github/prs", profileId) : null, { refreshInterval: 60_000 });
  const notes = useLive<{ notes: ReviewNoteSummary[] }>(enabled ? "/api/storyboard/pr-review-notes" : null);
  const queue = useLive<{ reviews: PrReviewQueueEntry[] }>(enabled ? profileKey("/api/github/prs/auto-review?scope=local", profileId) : null, { refreshInterval: 15_000 });
  return useMemo(() => {
    if (!notes.data || !requested.data) return undefined;
    const mine = new Set(requested.data.authored.map(prIdentity));
    const viewerLogin = requested.data.viewerLogin;
    const rows = visibleWorkReviewPrs(owned.data?.prs ?? [], requested.data.reviews, requested.data.linked ?? [], requested.data.authored, viewerLogin, requested.data.reviewStates);
    const unique = [...new Map([...rows, ...(requested.data.assigned ?? [])].map(pr => [prIdentity(pr), pr])).values()];
    return reviewedPrs(unique, notes.data.notes, queue.data?.reviews).filter(({ pr }) => !pr.draft && !isViewerPr(pr, mine, viewerLogin)).length;
  }, [owned.data, requested.data, notes.data, queue.data]);
}
