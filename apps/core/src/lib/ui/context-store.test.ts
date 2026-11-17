import { afterEach, describe, expect, it } from "vitest";
import { DIGEST_MAX_DEFAULT_BYTES, SELECTED_TEXT_MAX_BYTES, UI_CONTEXT_STALE_MS, utf8ByteLength } from "../../../../../packages/shared/ui-lib/ui-context/caps.ts";
import { publishUiContext, readLatestUiContext, resetUiContextStoreForTests } from "./context-store.ts";

afterEach(() => {
  resetUiContextStoreForTests();
});

describe("ui context store", () => {
  it("returns the most recently published client and lets a later snapshot replace an earlier one", () => {
    publishUiContext({
      clientId: "a",
      ts: 1,
      route: "/work",
      digest: "work digest",
    }, 1_000);
    publishUiContext({
      clientId: "b",
      ts: 2,
      route: "/notes/daily/2026-11-12",
      title: "Today",
    }, 1_100);
    const latest = readLatestUiContext("default", 1_200);
    expect(latest.available).toBe(true);
    if (!latest.available) return;
    expect(latest.clientId).toBe("b");
    expect(latest.refs.notePath).toBe("daily/2026-11-12");

    publishUiContext({
      clientId: "a",
      ts: 3,
      route: "/notes/pr-reviews/example-widgets-42",
      selectedText: "kept selection",
    }, 1_300);
    const again = readLatestUiContext("default", 1_400);
    expect(again.available).toBe(true);
    if (!again.available) return;
    expect(again.clientId).toBe("a");
    expect(again.selectedText).toBe("kept selection");
    expect(again.refs.notePath).toBe("pr-reviews/example-widgets-42");
  });

  it("hides snapshots after they go stale", () => {
    publishUiContext({ clientId: "a", ts: 1, route: "/work" }, 1_000);
    expect(readLatestUiContext("default", 1_000 + UI_CONTEXT_STALE_MS + 1).available).toBe(false);
    expect(readLatestUiContext("default", 1_000 + UI_CONTEXT_STALE_MS).available).toBe(true);
  });

  it("caps selected text and lets it survive a default digest cap", () => {
    const selectedText = "highlight " + "k".repeat(80);
    publishUiContext({
      clientId: "a",
      ts: 1,
      route: "/notes/example",
      selectedText,
      digest: "Visible:\n" + "d".repeat(DIGEST_MAX_DEFAULT_BYTES + 4_000),
    }, 1_000);
    const compact = readLatestUiContext("default", 1_000);
    expect(compact.available).toBe(true);
    if (!compact.available) return;
    expect(compact.selectedText).toBe(selectedText);
    expect(utf8ByteLength(compact.digest ?? "")).toBeLessThanOrEqual(DIGEST_MAX_DEFAULT_BYTES);

    const huge = "s".repeat(SELECTED_TEXT_MAX_BYTES + 1_000);
    publishUiContext({
      clientId: "a",
      ts: 2,
      route: "/notes/example",
      selectedText: huge,
      digest: "short",
    }, 1_001);
    const capped = readLatestUiContext("default", 1_001);
    expect(capped.available).toBe(true);
    if (!capped.available) return;
    expect(utf8ByteLength(capped.selectedText ?? "")).toBeLessThanOrEqual(SELECTED_TEXT_MAX_BYTES);
    expect(capped.digest).toBe("short");
  });
});
