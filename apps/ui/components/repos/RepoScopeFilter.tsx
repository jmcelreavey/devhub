"use client";

import { ToggleGroup } from "@/components/ui/ToggleGroup";
import { useStoredChoice } from "@/lib/hooks/use-stored-state";

const SCOPES = ["owned", "all"] as const;
export type RepoInsightScope = (typeof SCOPES)[number];

export function useRepoInsightScope() {
  return useStoredChoice<RepoInsightScope>("devhub:repo-insight-scope", "owned", SCOPES);
}

export function RepoScopeFilter({
  value,
  onChange,
  ownedCount,
  allCount,
}: {
  value: RepoInsightScope;
  onChange: (scope: RepoInsightScope) => void;
  ownedCount?: number;
  allCount?: number;
}) {
  return (
    <div className="[&_button]:min-h-11 sm:[&_button]:min-h-8">
    <ToggleGroup<RepoInsightScope>
      aria-label="Repository scope"
      value={value}
      onChange={onChange}
      options={[
        { value: "owned", label: "Owned repos", count: ownedCount },
        { value: "all", label: "All repos", count: allCount },
      ]}
    />
    </div>
  );
}
