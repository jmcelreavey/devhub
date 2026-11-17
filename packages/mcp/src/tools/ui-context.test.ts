import { describe, expect, it } from "vitest";
import { formatUiContextText, type ResolvedUiContext } from "../../../../packages/shared/ui-lib/ui-context/snapshot.ts";
import { formatScreenshotText } from "./ui.ts";

const snapshot: ResolvedUiContext = {
  available: true,
  stale: false,
  ageMs: 2_000,
  clientId: "c1",
  ts: 1,
  route: "/notes/pr-reviews/example-widgets-42",
  view: "notes",
  title: "widgets#42 review",
  heading: "Summary",
  selectedText: "the typo on line 40",
  digest: "Route: /notes/pr-reviews/example-widgets-42\nHeadings:\n- Summary\nVisible:\nAuto-review notes for widgets 42.",
  refs: {
    notePath: "pr-reviews/example-widgets-42",
    noteExcerpt: "Auto-review notes for widgets 42.",
    pr: { repo: "example-widgets", number: 42 },
  },
};

describe("ui_context_get output", () => {
  it("includes the structured snapshot, selected text, digest and a notes_read follow-up", () => {
    const text = formatUiContextText(snapshot);
    expect(text).toContain("View: notes");
    expect(text).toContain("Route: /notes/pr-reviews/example-widgets-42");
    expect(text).toContain("Note: pr-reviews/example-widgets-42");
    expect(text).toContain("Follow up with notes_read");
    expect(text).toContain("the typo on line 40");
    expect(text).toContain("Visible page:");
    expect(text).toContain("Auto-review notes for widgets 42.");
    const size = new TextEncoder().encode(text).length;
    expect(size).toBeGreaterThan(200);
    expect(size).toBeLessThan(4_096);
  });

  it("returns a clear unavailable message when no window has published", () => {
    expect(formatUiContextText({ available: false, reason: "No recent DevHub UI activity. Open a page in DevHub and try again." })).toContain(
      "No recent DevHub UI activity",
    );
  });
});

describe("ui_screenshot output", () => {
  it("describes dimensions and size next to the image", () => {
    expect(formatScreenshotText({ width: 1280, height: 800, mimeType: "image/jpeg", bytes: 142 * 1024 })).toBe(
      "DevHub window screenshot: 1280×800 JPEG, 142 KB.",
    );
  });
});
