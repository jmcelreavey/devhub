export interface JiraSourceContext {
  key: string;
  summary: string;
  description: string;
  updated: string | null;
  parent: { key: string; summary: string; description: string } | null;
  links: Array<{ key: string; summary: string; relationship: string }>;
  comments: Array<{ id: string; author: string; updated: string; text: string }>;
  commentTotal: number;
  truncated: boolean;
}
export interface SourceContextSnapshot {
  version: 1;
  revision: string;
  refreshedAt: string;
  source: JiraSourceContext;
  reviewed?: { sourceRevision: string; briefRevision: string; at: string };
}
export interface SourceContextView {
  snapshot: SourceContextSnapshot | null;
  briefRevision: string;
  stale: boolean;
}
