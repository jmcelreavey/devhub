import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const repoRoot = path.resolve(import.meta.dirname, "../../../..");

describe("task list group spacing", () => {
  it("puts a 12px token gap between task groups, including after Done", () => {
    const css = readFileSync(path.join(repoRoot, "apps/ui/app/globals.css"), "utf8");
    const rule = css.match(/\.task-thread-groups\s*\{[^}]+\}/);
    expect(rule?.[0]).toContain("gap: var(--space-3)");
  });

  it("wraps Done, Abandoned, and the other-profile overlay in that grouped list", () => {
    const source = readFileSync(path.join(repoRoot, "apps/ui/components/tasks/TaskList.tsx"), "utf8");
    const groups = source.split('className="task-thread-groups"')[1];
    expect(groups).toBeTruthy();
    const inner = groups.slice(0, groups.indexOf("<ProfileOverlayTasks />") + "<ProfileOverlayTasks />".length);
    expect(inner).toContain('aria-label="Done tasks"');
    expect(inner).toContain('aria-label="Abandoned tasks"');
    expect(inner).toContain("<ProfileOverlayTasks />");
    expect(inner).toContain('className="thread-group"');
  });
});
