import type { BatchItemActivity } from "@shared/ui-lib/storyboard/batches";
import type { WorkPresentation } from "@shared/ui-lib/storyboard/next-action";
import type { ThreadState } from "@/lib/storyboard/thread-state";

const POOL_FULL = /shared heavy-job pool is full|wait for an owned job to finish/i;

export function isWorkerPoolWait(text: string | undefined): boolean {
  return !!text && POOL_FULL.test(text);
}

/** Rewrite internal scheduler copy so a thread row can say this in plain language. */
export function humanizeInternalStatus(text: string): string {
  const trimmed = text.replace(/\s+/g, " ").trim();
  if (!isWorkerPoolWait(trimmed)) return trimmed;
  const started = trimmed.match(/couldn't start (?:the )?([^.:;,(]+)/i)?.[1]?.trim();
  if (started && started.length < 40) return `Couldn't start the ${started.replace(/^the /, "")} — waiting for a free worker.`;
  return "Waiting for a free worker.";
}

function decisionLead(state: ThreadState, presentation: WorkPresentation, activity?: BatchItemActivity): string | null {
  if (activity?.waitingFor === "plan-approval") return "Approve the plan.";
  if (activity?.waitingFor === "publication-approval") return "Approve publication.";
  if (state !== "needs-you" || !presentation.action) return null;
  switch (presentation.action.kind) {
    case "approve-plan":
      return "Approve the plan.";
    case "create-pr":
      return "Approve and create the pull request.";
    case "review":
      return /\.$/.test(presentation.action.label) ? presentation.action.label : `${presentation.action.label.replace(/\.\.\.$/, "")}.`;
    case "answer":
      return presentation.status;
    case "choose-repo":
      return "Choose the repo for this task.";
    case "retry":
    case "auto-retry":
      return null;
    case "clear":
    case "review-proposal":
      return /\.$/.test(presentation.action.label) ? presentation.action.label : `${presentation.action.label}.`;
    default:
      return null;
  }
}

const MARKDOWN_LINK = /\[([^\]\n]+)\]\((?:https?:\/\/|\/)[^)\s]*\)/g;

/** Agent summaries carry markdown links; a one-line row shows the label, not the URL. */
export function stripMarkdownLinks(text: string): string {
  return text.replace(MARKDOWN_LINK, "$1");
}

/**
 * The short "why" beside a thread title. The row already shows the ticket, the title and a button
 * naming the next step, so this keeps only what is new: the agent's verdict when it gave one,
 * otherwise the status with its links flattened. The full status stays in the tooltip.
 */
export function threadReason(state: ThreadState, presentation: WorkPresentation, activity?: BatchItemActivity): string {
  const body = stripMarkdownLinks(humanizeInternalStatus(activity?.reason || activity?.step || presentation.status))
    // Summaries are cut by length upstream, which can leave half a link or a dangling "- Jira:" label.
    .replace(/\s*\[[^\]]*$/, "")
    .replace(/\s*[-–—·]\s*\w+:\s*$/, "")
    .trim();
  const verdict = /\bverdict:\s*(.+)$/i.exec(body)?.[1]?.trim();
  if (verdict) return verdict;
  if (body) return body;
  return isWorkerPoolWait(activity?.reason) ? "" : decisionLead(state, presentation, activity) ?? "";
}

/**
 * Status under a thread title: lead with what the user should do, then a short
 * reason. Stage pills already show the pipeline phase, so the "Reviewing · "
 * prefix is dropped. Long agent inventory stays in the string for the tooltip,
 * but the lead is first and the row clamps.
 */
export function threadStatusText(state: ThreadState, presentation: WorkPresentation, activity?: BatchItemActivity): string {
  const lead = isWorkerPoolWait(activity?.reason) ? null : decisionLead(state, presentation, activity);
  const body = humanizeInternalStatus(activity?.reason || activity?.step || presentation.status);
  if (!lead) return body;
  if (!body || body === lead) return lead;
  const leadKey = lead.replace(/\.$/, "").toLowerCase();
  if (body.toLowerCase().startsWith(leadKey)) return body;
  return `${lead} ${body}`;
}
