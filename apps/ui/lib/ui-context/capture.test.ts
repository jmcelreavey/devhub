import { describe, expect, it } from "vitest";
import { fitWithinWidth, SCREENSHOT_MAX_BYTES, SCREENSHOT_MAX_WIDTH } from "@shared/ui-lib/ui-context/caps.ts";
import { shouldTryForeignObject } from "./capture";

describe("screenshot constraints", () => {
  it("keeps the long edge at 1280 and the budget at 300KB", () => {
    const fitted = fitWithinWidth(2560, 1440, SCREENSHOT_MAX_WIDTH);
    expect(fitted.width).toBe(1280);
    expect(fitted.height).toBe(720);
    expect(SCREENSHOT_MAX_BYTES).toBe(300 * 1024);
  });
});

describe("shouldTryForeignObject", () => {
  it("skips the foreignObject path on large pages so capture cannot stall", () => {
    expect(shouldTryForeignObject(400)).toBe(true);
    expect(shouldTryForeignObject(401)).toBe(false);
  });
});
