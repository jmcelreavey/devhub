"use client";

import { useMemo } from "react";
import { useTaskDetail } from "@/components/storyboard/TaskDetailProvider";
import { useOwnedPrs } from "@/lib/github/use-owned-prs";
import { useLive } from "@/lib/hooks/use-fetch";
import type { GithubPrsApiPayload } from "@shared/github/pr-types";
import { profileKey } from "@shared/tasks/profile-scope";
import { githubPrRowsFromFeedback, indexGithubPrs } from "../../../../packages/shared/ui-lib/github/pr-review-state";
import { prIdentity } from "../../../../packages/shared/ui-lib/github/actionable-prs";

/**
 * Shared lookup of cached GitHub PR rows (authored, review-requested, linked,
 * task-linked, recently reviewed, and owned-repo inventories). Reuses the existing list
 * endpoints and their TTLs — one SWR key per payload, no per-row fetches.
 */
export function useLinkedPrIndex() {
  const profileId = useTaskDetail()?.profileId;
  const listKey = profileId !== undefined ? profileKey("/api/github/prs", profileId) : "/api/github/prs";
  const requested = useLive<GithubPrsApiPayload>(listKey, { refreshInterval: 60_000, keepPreviousData: true });
  const initial = requested.data;
  const detailsPath = initial?.detailsState === "pending" ? `/api/github/prs?details=1&generation=${encodeURIComponent(initial.generatedAt ?? "")}` : null;
  const detailsKey = detailsPath && profileId !== undefined ? profileKey(detailsPath, profileId) : detailsPath;
  const details = useLive<GithubPrsApiPayload>(detailsKey);
  const data = initial?.detailsState === "pending" && details.data?.generatedAt === initial.generatedAt ? details.data : initial;
  const owned = useOwnedPrs(profileId, profileId !== undefined);
  return useMemo(
    () => {
      const current = new Map((data?.reviewStates ?? []).map((pr) => [prIdentity(pr), pr]));
      const rows = [
        ...(data?.authored ?? []),
        ...(data?.reviews ?? []),
        ...(data?.linked ?? []),
        ...(data?.taskLinked ?? []),
        ...(data?.recentlyReviewed ?? []),
        ...githubPrRowsFromFeedback(data?.feedbackPrs),
        ...(owned.data?.prs ?? []),
      ];
      return indexGithubPrs([...rows.map((pr) => current.get(prIdentity(pr)) ?? pr), ...current.values()]);
    },
    [data, owned.data],
  );
}
