/** Open the Git panel on a repository, optionally straight onto a tab or a comparison. */
export const GIT_OPEN_EVENT = "devhub:git-open";

export interface GitOpenDetail {
  repo: string;
  tab?: "history" | "changes" | "branches";
  /** Compare two refs, e.g. a pull request's base and head. */
  compare?: { base?: string; head?: string; pr?: number; title?: string };
}

export function openGitPanel(detail: GitOpenDetail): void {
  window.dispatchEvent(new CustomEvent<GitOpenDetail>(GIT_OPEN_EVENT, { detail }));
}
