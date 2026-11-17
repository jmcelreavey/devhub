import type { BatchMember } from "../../../../../packages/shared/ui-lib/storyboard/batches";
import type { SourceContextView } from "../../../../../packages/shared/tasks/source-context";

export type BatchBriefDrift = "unchanged" | "plan-owned" | "external";
export const BRIEF_DRIFT_BLOCKER = "The brief changed outside this owned plan. Review and acknowledge the current source and brief before retrying.";

export function batchBriefDrift(
  member: Pick<BatchMember, "sourceRevision" | "briefRevision" | "planInput">,
  source: SourceContextView,
  identity: { revision: string; outsidePlan: string; outsidePlanBeforeRepoLink?: string[] },
  plannerCompleted: boolean,
): BatchBriefDrift {
  if (!source.snapshot || source.snapshot.revision !== member.sourceRevision || source.snapshot.source.truncated || source.snapshot.source.comments.length !== source.snapshot.source.commentTotal) return "external";
  if (identity.revision === member.briefRevision) return "unchanged";
  const input = member.planInput;
  const outsidePlanUnchanged = input !== undefined && (input.outsidePlan === identity.outsidePlan || identity.outsidePlanBeforeRepoLink?.includes(input.outsidePlan));
  // Also allow adding the approved repository link; other links and authored brief edits still need review.
  return plannerCompleted && input?.sourceRevision === member.sourceRevision && input?.briefRevision === member.briefRevision && outsidePlanUnchanged ? "plan-owned" : "external";
}
