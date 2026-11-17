import { describe, expect, it } from "vitest";
import { DIGEST_MAX_DEFAULT_BYTES, SELECTED_TEXT_MAX_BYTES, utf8ByteLength } from "./caps.ts";
import {
  applySnapshotCaps,
  formatUiContextText,
  notePathFromRoute,
  prRefFromNotePath,
  resolveUiContext,
  type StoredUiContextSnapshot,
  viewFromRoute,
} from "./snapshot.ts";

function stored(partial: Partial<StoredUiContextSnapshot> = {}): StoredUiContextSnapshot {
  return {
    clientId: "c1",
    ts: 1_000,
    receivedAt: 1_000,
    route: "/notes/pr-reviews/example-widgets-42",
    ...partial,
  };
}

describe("route parsing", () => {
  it("reads the view, note path and PR review slug", () => {
    expect(viewFromRoute("/notes/pr-reviews/example-widgets-42?x=1")).toBe("notes");
    expect(viewFromRoute("/")).toBe("home");
    expect(notePathFromRoute("/notes/pr-reviews/example-widgets-42")).toBe(
      "pr-reviews/example-widgets-42",
    );
    expect(prRefFromNotePath("pr-reviews/example-widgets-42")).toEqual({
      repo: "example-widgets",
      number: 42,
    });
  });
});

describe("applySnapshotCaps", () => {
  it("caps digest and selected text independently so the highlight survives a large digest", () => {
    const selectedText = "keep this highlight " + "y".repeat(40);
    const snapshot = applySnapshotCaps({
      clientId: "c1",
      ts: 1,
      route: "/notes/example",
      selectedText,
      digest: "Visible:\n" + "z".repeat(DIGEST_MAX_DEFAULT_BYTES + 2_000),
    });
    expect(snapshot.selectedText).toBe(selectedText);
    expect(utf8ByteLength(snapshot.digest ?? "")).toBeLessThanOrEqual(DIGEST_MAX_DEFAULT_BYTES);
    expect(snapshot.digest?.startsWith("Visible:")).toBe(true);

    const hugeSelection = "s".repeat(SELECTED_TEXT_MAX_BYTES + 500);
    const cappedSelection = applySnapshotCaps({
      clientId: "c1",
      ts: 1,
      route: "/work",
      selectedText: hugeSelection,
      digest: "short",
    });
    expect(utf8ByteLength(cappedSelection.selectedText ?? "")).toBeLessThanOrEqual(SELECTED_TEXT_MAX_BYTES);
    expect(cappedSelection.digest).toBe("short");
  });
});

describe("resolveUiContext and formatUiContextText", () => {
  it("fills refs from the route and keeps selected text in the formatted output", () => {
    const resolved = resolveUiContext(
      stored({
        title: "widgets#42 review",
        heading: "Summary",
        selectedText: "the typo on line 40",
        digest: "Route: /notes/pr-reviews/example-widgets-42\nVisible:\nAuto-review of widgets 42.",
      }),
      2_500,
    );
    expect(resolved.available).toBe(true);
    expect(resolved.ageMs).toBe(1_500);
    expect(resolved.view).toBe("notes");
    expect(resolved.refs.notePath).toBe("pr-reviews/example-widgets-42");
    expect(resolved.refs.pr).toEqual({ repo: "example-widgets", number: 42 });
    expect(resolved.selectedText).toBe("the typo on line 40");
    const text = formatUiContextText(resolved);
    expect(text).toContain("Note: pr-reviews/example-widgets-42");
    expect(text).toContain("the typo on line 40");
    expect(text).toContain("Follow up with notes_read");
    expect(text).toContain("Visible page:");
  });

  it("formats the unavailable message as-is", () => {
    expect(formatUiContextText({ available: false, reason: "No recent DevHub UI activity." })).toBe(
      "No recent DevHub UI activity.",
    );
  });
});
