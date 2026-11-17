/**
 * Shared Jira workflow transitions for Auto: In Progress at kickoff, Code Review
 * when a PR is ready. Batches and standalone tasks use the same matching rules.
 */
import { batchJiraTransitionAllowed, defaultBatchJiraTransition } from "../../../../../packages/shared/ui-lib/storyboard/batches";
import { applyTransition, getTicket, getTransitions, type JiraTransition } from "./client";

export type JiraWorkflowStage = "kickoff" | "publication";
export type JiraStageMapping = { id: string; to: string };

const STAGE_TARGET: Record<JiraWorkflowStage, RegExp> = {
  kickoff: /^in progress$/i,
  publication: /^(in )?code review$|^in review$|^review$/i,
};
const ADVANCED = /^(in )?code review$|^in review$|^review$|^done$|^closed$|^resolved$/i;

export function jiraStatusIsAdvanced(status: { name: string; statusCategory?: { key?: string } | null }): boolean {
  return status.statusCategory?.key === "done" || ADVANCED.test(status.name);
}

export function jiraStatusMatchesStage(name: string, stage: JiraWorkflowStage, mappedTo?: string | null): boolean {
  return mappedTo ? name === mappedTo : STAGE_TARGET[stage].test(name);
}

export async function resolveJiraStageTransition(
  key: string,
  stage: JiraWorkflowStage,
  mapped?: JiraStageMapping | null,
): Promise<{ status: string; transition?: JiraTransition }> {
  const current = await getTicket(key);
  if (!current) throw new Error("Jira status is unavailable.");
  const target = (name: string) => jiraStatusMatchesStage(name, stage, mapped?.to);
  const advanced = jiraStatusIsAdvanced(current.status);
  if (target(current.status.name) || (stage === "kickoff" && advanced)) return { status: current.status.name };
  if (advanced) throw new Error("Jira has advanced beyond the approved transition. Keep its state and resolve this explicitly.");
  const transitions = await getTransitions(key);
  const options = transitions.filter((item) => target(item.to) && batchJiraTransitionAllowed(item));
  const transition: JiraTransition | undefined = mapped
    ? options.find((item) => item.id === mapped.id && item.to === mapped.to)
    : defaultBatchJiraTransition(transitions, stage);
  if (!transition) throw new Error(`Refresh Jira choices and approve the ${stage === "kickoff" ? "implementation" : "Code Review"} mapping before continuing.`);
  return { status: current.status.name, transition };
}

export async function applyJiraStageTransition(
  key: string,
  stage: JiraWorkflowStage,
  mapped?: JiraStageMapping | null,
): Promise<string> {
  const { status, transition } = await resolveJiraStageTransition(key, stage, mapped);
  if (!transition) return status;
  await applyTransition(key, transition.id);
  const verified = await getTicket(key);
  if (!verified) throw new Error("Jira status is unavailable.");
  const ok = jiraStatusMatchesStage(verified.status.name, stage, mapped?.to) || (stage === "kickoff" && jiraStatusIsAdvanced(verified.status));
  if (!ok) throw new Error("Jira did not confirm the requested status.");
  return verified.status.name;
}
