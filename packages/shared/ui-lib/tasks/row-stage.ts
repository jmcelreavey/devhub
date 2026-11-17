/** Jira statuses that already mean "this work is in review". */
const REVIEW_JIRA = /^(code review|in review|peer review|review|ready for review)$/i;
/** Jira statuses that already mean "this work is being implemented". */
const IMPLEMENT_JIRA = /^(implement|in progress|in development|development|in implement)$/i;

export function isReviewJiraStatus(name?: string | null): boolean {
  return Boolean(name && REVIEW_JIRA.test(name.trim()));
}

export function isImplementJiraStatus(name?: string | null): boolean {
  return Boolean(name && IMPLEMENT_JIRA.test(name.trim()));
}

export type AgentChipKind = "running" | "attention" | "ready" | "paused" | "merged" | "closed" | "waiting" | "draft";
export type AutoChipKind = "running" | "paused" | "ready";

export type CollapsedRowStage = {
  /** Combined stage label to show instead of the auto + running (or ready) pair. */
  stageLabel: string | null;
  stageKind: AutoChipKind | "attention" | null;
  /** Hide the Jira status pill when it duplicates the stage. */
  hideJiraStatus: boolean;
  /** Hide the inline work action (Continue / Review / View progress) — it stays in the row menu. */
  hideWorkAction: boolean;
  /** Hide the Auto/Manual toggle; the row menu still switches mode. */
  hideAutoSwitch: boolean;
  /** Hide a redundant agent chip (Continue, Running, PR merged/closed/open). */
  hideAgentChip: boolean;
  /** Keep CI failing (and other attention) visible as its own red pill. */
  keepAttentionChip: boolean;
};

/**
 * Collapse the noisy task-row status cluster down to one stage pill
 * (plus a distinct CI-failing attention pill when present).
 */
export function collapseTaskRowStage(input: {
  jiraStatus?: string | null;
  autoLabel?: string | null;
  autoKind?: AutoChipKind | null;
  agentKind?: AgentChipKind | null;
  agentLabel?: string | null;
  isAuto?: boolean;
  workActionKind?: string | null;
  workActionLabel?: string | null;
  hasLinkedPr?: boolean;
}): CollapsedRowStage {
  const agentKind = input.agentKind ?? null;
  const autoKind = input.autoKind ?? null;
  const keepAttentionChip = agentKind === "attention";
  const running = autoKind === "running" || agentKind === "running";
  const reviewStage =
    autoLabelMatchesReview(input.autoLabel) ||
    agentLabelIsContinue(input.agentLabel, agentKind);

  if (input.autoLabel === "Needs you") {
    return {
      stageLabel: input.autoLabel,
      stageKind: "paused",
      hideJiraStatus: false,
      hideWorkAction: false,
      hideAutoSwitch: true,
      hideAgentChip: true,
      keepAttentionChip,
    };
  }

  if (running && input.isAuto) {
    return {
      stageLabel: "Running · auto",
      stageKind: "running",
      hideJiraStatus: isImplementJiraStatus(input.jiraStatus),
      hideWorkAction: true,
      hideAutoSwitch: true,
      hideAgentChip: agentKind === "running" || agentKind === "ready" || agentKind === "waiting",
      keepAttentionChip,
    };
  }

  if (running) {
    return {
      stageLabel: input.autoLabel || input.agentLabel || "Running",
      stageKind: "running",
      hideJiraStatus: isImplementJiraStatus(input.jiraStatus),
      hideWorkAction: isProgressLikeAction(input.workActionKind, input.workActionLabel),
      hideAutoSwitch: false,
      hideAgentChip: Boolean(input.autoLabel) && agentKind === "running",
      keepAttentionChip,
    };
  }

  if (reviewStage) {
    const label = autoLabelMatchesReview(input.autoLabel)
      ? input.autoLabel!
      : input.autoLabel || "Ready for review";
    return {
      stageLabel: label,
      stageKind: "ready",
      hideJiraStatus: isReviewJiraStatus(input.jiraStatus),
      hideWorkAction: true,
      hideAutoSwitch: true,
      hideAgentChip: agentLabelIsContinue(input.agentLabel, agentKind) || agentKind === "waiting",
      keepAttentionChip,
    };
  }

  const prLifecycle = agentKind === "merged" || agentKind === "closed" || agentKind === "waiting";
  return {
    stageLabel: null,
    stageKind: null,
    hideJiraStatus: false,
    hideWorkAction: false,
    hideAutoSwitch: false,
    hideAgentChip: Boolean(input.hasLinkedPr && prLifecycle),
    keepAttentionChip,
  };
}

function autoLabelMatchesReview(label?: string | null): boolean {
  return Boolean(label && /ready for review|pr ready/i.test(label));
}

function agentLabelIsContinue(label?: string | null, kind?: AgentChipKind | null): boolean {
  if (kind === "ready") return true;
  return Boolean(label && /^(continue|ready to resume)$/i.test(label));
}

function isProgressLikeAction(kind?: string | null, label?: string | null): boolean {
  if (kind === "progress" || kind === "start-auto") return true;
  return Boolean(label && /^(view progress|implement|start on auto)$/i.test(label));
}
