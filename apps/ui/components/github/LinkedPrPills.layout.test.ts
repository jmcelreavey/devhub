import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(import.meta.dirname, "../../../..");
const read = (...parts: string[]) => readFileSync(path.join(root, ...parts), "utf8");

describe("linked PR review pills", () => {
  it("renders on the task row, board thread, board card, and PR reviews", () => {
    expect(read("apps/ui/components/tasks/TaskItem.tsx")).toContain("LinkedPrPills");
    expect(read("apps/ui/components/tasks/TaskRowChrome.tsx")).toContain("LinkedPrPills");
    expect(read("apps/ui/app/storyboard/ThreadsView.tsx")).toContain("TaskRowChrome");
    expect(read("apps/ui/app/storyboard/NoteCard.tsx")).toContain("LinkedPrPills");
    expect(read("apps/ui/app/work/WorkReviews.tsx")).toContain("<LinkedPrPills row={pr}");
  });

  it("lets only the task's own PRs drive board and thread state pills", () => {
    const chrome = read("apps/ui/components/tasks/TaskRowChrome.tsx");
    expect(chrome).toContain("links={task.links}");
    expect(chrome).not.toContain("prUrl=");
    expect(chrome).not.toContain("card.links");
    for (const file of ["apps/ui/app/storyboard/NoteCard.tsx", "apps/ui/components/storyboard/WorkCard.tsx"]) {
      const source = read(file);
      expect(source).toContain("links={card.task?.links}");
      expect(source).not.toContain("prUrl={card.prUrl}");
      expect(source).not.toContain("card.links ?? []");
    }
  });

  it("reuses task-row chrome on board thread rows", () => {
    const threads = read("apps/ui/app/storyboard/ThreadsView.tsx");
    expect(threads).toContain("JiraKeyChip");
    expect(threads).toContain("JiraParentChip");
    expect(threads).toContain("TaskRowChrome");
    expect(threads).toContain("WorkActionButton");
    expect(threads).toContain("THREAD_STAGES");
    const chrome = read("apps/ui/components/tasks/TaskRowChrome.tsx");
    expect(chrome).toContain("dedupeRepoRefs");
    expect(chrome).toContain("useTaskAgentActions");
    expect(chrome).toContain("row-note-glyph");
    expect(chrome).toContain("task-links-count");
  });

  it("stops a pill click from opening the task and opens GitHub instead", () => {
    const source = read("apps/ui/components/github/LinkedPrPills.tsx");
    expect(source).toContain("stopPropagation");
    expect(source).toContain("openInBrowser");
    expect(source).toContain('target="_blank"');
  });

  it("colours approved, changes requested, awaiting, and merged states without a green focus outline", () => {
    const css = read("apps/ui/app/globals.css");
    expect(css).toContain('[data-review-state="approved"]');
    expect(css).toContain('[data-review-state="changes-requested"]');
    expect(css).toContain('[data-review-state="awaiting-review"]');
    expect(css).toContain('[data-review-state="merged"]');
    expect(css).toContain("--pr-merged");
    const focus = css.match(/\.entity-link-chip\[data-kind="pr"\]:focus-visible\s*\{[^}]+\}/);
    expect(focus?.[0]).toContain("outline: none");
  });

  it("looks up review state from the existing GitHub PR list cache", () => {
    const hook = read("apps/ui/lib/github/use-linked-pr-index.ts");
    expect(hook).toContain("/api/github/prs");
    expect(hook).toContain("useOwnedPrs");
    expect(hook).toContain("githubPrRowsFromFeedback");
    expect(hook).toContain("taskLinked");
    expect(hook).toContain("refreshInterval: 60_000");
    expect(hook).not.toContain("fetch(");
  });

  it("shows a single colour-coded state pill without the PR number, and a count when there are several", () => {
    const source = read("apps/ui/components/github/LinkedPrPills.tsx");
    expect(source).toContain("pickPrimaryLinkedPr");
    expect(source).toContain("linked-pr-pill-state");
    expect(source).toContain("linked-pr-pill-count");
    expect(source).not.toContain("max = DEFAULT_MAX");
    const css = read("apps/ui/app/globals.css");
    expect(css).toContain('[data-review-state="awaiting-review"]');
    expect(css).toContain("[data-review-state=\"changes-requested\"]");
    expect(css).toContain("var(--danger)");
    expect(css).toContain("var(--warning)");
    expect(css).toContain("--repo-color-0");
  });

  it("dedupes aliased repo pills and colours each repo from a stable hash", () => {
    const row = read("apps/ui/components/tasks/TaskItem.tsx");
    expect(row).toContain("dedupeRepoRefs");
    const chips = read("apps/ui/components/EntityLinkChips.tsx");
    expect(chips).toContain("repoColorIndex");
    expect(chips).toContain("shortRepoName");
  });
});
