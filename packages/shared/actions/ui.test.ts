import { describe, expect, it } from "vitest";
import { desktopNavigationInput, uiContextGetInput, uiContextSnapshotInput, uiOpenInput, uiScreenshotFulfillInput } from "./ui.ts";

// Agent hrefs must never acquire the browser channel's broader navigation authority.
describe("navigation contracts", () => {
  it("rejects external links and API pages for agents while retaining browser paths", () => {
    for (const href of ["https://example.test", "//example.test", "", " "]) {
      expect(uiOpenInput.safeParse({ href }).success).toBe(false);
      expect(desktopNavigationInput.safeParse({ href, newTab: true }).success).toBe(false);
    }
    expect(uiOpenInput.safeParse({ href: "/api/status/exec" }).success).toBe(false);
    expect(desktopNavigationInput.parse({ href: " /api/status/exec ", newTab: true }).href).toBe("/api/status/exec");
    expect(uiOpenInput.parse({ href: " /work " }).href).toBe("/work");
    expect(desktopNavigationInput.safeParse({ href: "/work", newTab: false }).success).toBe(false);
  });
});

describe("ui context contracts", () => {
  it("accepts a compact snapshot and a default or full detail read", () => {
    expect(uiContextSnapshotInput.parse({
      clientId: "c1",
      ts: 1,
      route: "/notes/pr-reviews/example-widgets-42",
      selectedText: "kept",
      digest: "Visible: hello",
    }).selectedText).toBe("kept");
    expect(uiContextGetInput.parse({}).detail).toBeUndefined();
    expect(uiContextGetInput.parse({ detail: "full" }).detail).toBe("full");
    expect(uiContextGetInput.safeParse({ detail: "huge" }).success).toBe(false);
  });

  it("accepts a jpeg fulfillment and rejects a missing request id", () => {
    expect(uiScreenshotFulfillInput.parse({
      requestId: "req-1",
      mimeType: "image/jpeg",
      data: "abcd",
      width: 1280,
      height: 800,
    }).width).toBe(1280);
    expect(uiScreenshotFulfillInput.safeParse({ mimeType: "image/jpeg", data: "abcd", width: 1, height: 1 }).success).toBe(false);
  });
});
