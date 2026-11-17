export type JiraStandardIssueType = "Task" | "Bug";
export type JiraCreationIssueType = JiraStandardIssueType | "Sub-task";

/** Task under an Epic, Sub-task under any other parent. Callers without a parent should not use this. */
export function issueTypeForParent(parentIssueType?: string | null): "Task" | "Sub-task" {
  return parentIssueType?.toLowerCase() === "epic" ? "Task" : "Sub-task";
}

/** A parent that isn't an Epic (or whose type hasn't loaded yet) requires a Sub-task. */
export function creationIssueTypeRequiresSubtask(parentIssueType?: string | null, hasParent = false): boolean {
  if (!hasParent) return false;
  return parentIssueType?.toLowerCase() !== "epic";
}

export function normalizeRequestedIssueType(requested?: string | null): JiraStandardIssueType | null {
  if (!requested) return null;
  const key = requested.trim().toLowerCase();
  if (key === "task") return "Task";
  if (key === "bug") return "Bug";
  return null;
}

/** Infer Task vs Bug from a draft, a bug report, or the task text. */
export function inferIssueTypeFromText(...parts: Array<string | null | undefined>): JiraStandardIssueType {
  const text = parts.filter(Boolean).join("\n");
  if (!text.trim()) return "Task";
  return /\b(bugs?|regression|repro(?:duce|duction)?|steps to reproduce|expected (?:result|behaviour|behavior)|actual (?:result|behaviour|behavior)|stack trace|typeerror|crash(?:es|ed|ing)?)\b/i.test(text)
    ? "Bug"
    : "Task";
}

/** Honour a requested Task/Bug when the parent allows it; otherwise Sub-task or an inferred Task/Bug. */
export function resolveCreationIssueType(input: {
  parentIssueType?: string | null;
  hasParent?: boolean;
  requested?: string | null;
  text?: string | null;
}): JiraCreationIssueType {
  if (creationIssueTypeRequiresSubtask(input.parentIssueType, input.hasParent ?? Boolean(input.parentIssueType))) {
    return "Sub-task";
  }
  return normalizeRequestedIssueType(input.requested) ?? inferIssueTypeFromText(input.text);
}

export interface JiraParentCandidate {
  key: string;
  summary?: string;
  issuetype?: string;
  parent?: JiraParentCandidate | null;
}

export function creationParentForLinkedIssue(issue: JiraParentCandidate): JiraParentCandidate {
  return issue.parent ?? issue;
}
