/** @vitest-environment jsdom */
import { describe, expect, it } from "vitest";
import { utf8ByteLength } from "@shared/ui-lib/ui-context/caps.ts";
import { collectDigestParts, formatDigest } from "./digest.ts";

describe("visible page digest", () => {
  it("collects route, headings, main text and selected items, skipping hidden nav", () => {
    document.body.innerHTML = `
      <nav aria-hidden="true"><h1>Sidebar</h1><p>should not appear</p></nav>
      <main id="main-content">
        <h1>Review of widgets#42</h1>
        <h2>Summary</h2>
        <p>The typo on line 40 needs a fix.</p>
        <button aria-selected="true">Reviews</button>
      </main>
    `;
    Object.defineProperty(HTMLElement.prototype, "getBoundingClientRect", {
      configurable: true,
      value() {
        if (this.getAttribute("aria-hidden") === "true" || this.closest("[aria-hidden='true']")) {
          return { width: 0, height: 0, top: 0, left: 0, bottom: 0, right: 0 };
        }
        return { width: 400, height: 40, top: 10, left: 10, bottom: 50, right: 410 };
      },
    });
    const parts = collectDigestParts(document, {
      route: "/notes/pr-reviews/example-widgets-42",
      viewport: { width: 1280, height: 800 },
      maxVisibleChars: 2_000,
    });
    expect(parts.headings).toEqual(["Review of widgets#42", "Summary"]);
    expect(parts.visible).toContain("The typo on line 40 needs a fix.");
    expect(parts.visible).not.toContain("should not appear");
    expect(parts.selected).toEqual(["Reviews"]);
    const digest = formatDigest(parts, 200);
    expect(digest).toContain("Route: /notes/pr-reviews/example-widgets-42");
    expect(digest).toContain("Review of widgets#42");
    expect(utf8ByteLength(digest)).toBeLessThanOrEqual(200);
  });
});
