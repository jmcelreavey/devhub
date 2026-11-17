"use client";

import { shellQuote } from "../../../packages/shared/ui-lib/shell-quote";

import type { TerminalSessionKind } from "../../../packages/shared/ui-lib/terminal/meta";

export interface TerminalLaunchOptions {
  cwd?: string;
  label?: string;
  command?: string;
  kind?: TerminalSessionKind;
  repoName?: string;
}

export interface TerminalTranscriptOptions {
  sessionId: string;
  /** 1-based line within the cleaned/redacted transcript tail. */
  line?: number;
  modifiedAt?: number;
}

/** Open the read-only historical transcript viewer (⌘K terminal hits). */
export function openTerminalTranscript(options: TerminalTranscriptOptions): void {
  window.dispatchEvent(new CustomEvent("devhub:terminal-transcript", { detail: options }));
}

export function openTerminal(options: TerminalLaunchOptions = {}): void {
  window.dispatchEvent(new CustomEvent("devhub:terminal-open", { detail: options }));
}

export { shellQuote };

export { repoUpstartCommand } from "../../../packages/shared/ui-lib/repos/upstart-command";

/** DX audit prompt shared by Paseo handoffs. */
export function agentRepoDxAuditPrompt(repoName: string, context?: string): { prompt: string; notePath: string } {
  const date = new Date().toISOString().slice(0, 10);
  const notePath = `reviews/dx-audit-${repoName}-${date}`;
  const parts = [
    `Use the dx-audit skill to audit developer experience in the ${repoName} repo.`,
    `Write the report to DevHub notes via the notes MCP (notes_write). Notes MCP path: ${notePath}.`,
    `Finish with a terminal summary (verdict + top 5 actions), then exit.`,
  ];
  const trimmed = context?.trim();
  if (trimmed) {
    const compact = trimmed.length > 300 ? `${trimmed.slice(0, 300)}...` : trimmed;
    parts.push(`Live question/context from the user: ${compact}`);
  }
  return { prompt: parts.join(" "), notePath };
}

export { agentReviewPrompt, agentReviewSessionTitle } from "../../../packages/shared/ui-lib/github/review-prompt";

export { agentPipelineInvestigatePrompt } from "../../../packages/shared/ui-lib/github/pipeline-prompt";

export interface StashConflictLaunchOptions {
  repoName: string;
  /** Branch switched to when the conflict came from checkout + stash pop. */
  branch?: string;
  conflictFiles?: string[];
}

export function agentStashConflictPrompt(opts: StashConflictLaunchOptions): string {
  const files = (opts.conflictFiles ?? []).slice(0, 8);
  const filePart = files.length > 0 ? ` Conflicted files: ${files.join(", ")}.` : "";
  const more =
    (opts.conflictFiles?.length ?? 0) > files.length
      ? ` (+${(opts.conflictFiles!.length - files.length)} more — check git status).`
      : "";
  const branchPart = opts.branch
    ? ` after switching to ${opts.branch}`
    : " after applying a stash";
  return [
    `Use the git-conflict-resolve skill.`,
    `Resolve stash conflicts in ${opts.repoName}${branchPart}.${filePart}${more}`,
    `Stage resolved files; do not commit unless asked.`,
  ].join(" ");
}

export function agentGitSyncConflictPrompt(
  opts: StashConflictLaunchOptions & { syncTarget: string; stashed?: boolean },
): string {
  const files = (opts.conflictFiles ?? []).slice(0, 8);
  return [
    "Use the git-conflict-resolve skill.",
    `Finish syncing ${opts.branch ?? "the current branch"} with ${opts.syncTarget} in ${opts.repoName}.`,
    files.length ? `Conflicted files: ${files.join(", ")}.` : "Check git status for conflicts.",
    "Resolve and stage conflicts, complete the merge, push the current branch, and verify it is no longer behind main.",
    opts.stashed ? "Preserve and restore the DevHub auto-stash; do not lose user work." : "",
  ].filter(Boolean).join(" ");
}

export interface GitHookFailureLaunchOptions {
  repoName: string;
  hook?: string;
  phase: "commit" | "amend" | "push" | "other";
  /** Repo-relative path written by the API (e.g. `.git/devhub-hook-failure.log`). */
  logPath?: string;
}

export function agentGitHookFailurePrompt(opts: GitHookFailureLaunchOptions): string {
  const hook = opts.hook ?? "git hook";
  const logHint = opts.logPath
    ? ` Failure output: ${opts.logPath}.`
    : " Re-run the failing git command or hook to see the output.";
  return [
    `Use the git-hook-fix skill.`,
    `Fix the failing ${hook} in ${opts.repoName} (blocked ${opts.phase}).${logHint}`,
    `Get the hook to pass; do not skip hooks (--no-verify / DEVHUB_SKIP_VERIFY) unless asked.`,
  ].join(" ");
}

/**
 * One-shot: draft a conventional commit message from the staged diff and print it.
 * Short prompt for PTY limits — agent inspects `git diff --cached` itself.
 */
export function agentCommitMessagePrompt(repoName: string): string {
  return [
    `In ${repoName}, inspect git diff --cached and print one conventional commit message.`,
    `Subject ≤72 chars, imperative, no quotes or fences. Do not commit.`,
  ].join(" ");
}

/**
 * One-shot: draft a short stash description from the working-tree diff and print it.
 */
export function agentStashMessagePrompt(repoName: string): string {
  return [
    `In ${repoName}, inspect git status and git diff HEAD, then print one short stash description.`,
    `One line ≤72 chars, plain language, no quotes or fences. Do not stash or commit.`,
  ].join(" ");
}

export interface DiffSelectionLaunchOptions {
  repoName: string;
  filePath: string;
  snippet: string;
  lineHint?: string;
  context?: string;
  staged?: boolean;
}

export function agentDiffSelectionPrompt(opts: DiffSelectionLaunchOptions): string {
  const side = opts.staged ? "staged" : "unstaged";
  const ctx = opts.context?.trim();
  const ctxPart = ctx
    ? ` User context: ${ctx.length > 280 ? `${ctx.slice(0, 280)}...` : ctx}`
    : "";
  const snippet = opts.snippet.trim();
  const maxSnippet = 320;
  const snippetPart =
    snippet.length > maxSnippet
      ? ` Selection is large (${snippet.length} chars, ${opts.lineHint ?? "see file"}) — open ${opts.filePath} and inspect the ${side} diff.`
      : ` Selection (${opts.lineHint ?? "diff"}):\n${snippet}`;
  return [
    `In ${opts.repoName}, help with a ${side} diff selection in ${opts.filePath}.`,
    snippetPart,
    ctxPart,
    " Ask if intent is unclear. Do not commit unless asked.",
  ]
    .filter(Boolean)
    .join("");
}

/** The plan fields the lab launch command needs (subset of the API's LabPlan). */
export interface LabLaunchPlan {
  signalId: string;
  label: string;
  repoName: string;
}
