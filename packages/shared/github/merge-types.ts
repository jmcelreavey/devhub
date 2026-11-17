export interface GithubReviewThread {
  id: string;
  revision: string;
  path: string;
  line: number | null;
  body: string;
  author: string;
  url: string;
  viewerCanResolve: boolean;
}

export interface GithubMergePreview {
  headSha: string;
  threads: GithubReviewThread[];
}
