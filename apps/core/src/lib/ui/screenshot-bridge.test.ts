import { afterEach, describe, expect, it } from "vitest";
import { SCREENSHOT_MAX_BYTES } from "../../../../../packages/shared/ui-lib/ui-context/caps.ts";
import {
  fulfillWindowScreenshot,
  NoActiveWindowError,
  requestWindowScreenshot,
  resetScreenshotBridgeForTests,
  screenshotListenerCount,
  subscribeToScreenshotRequests,
  type ScreenshotPayload,
} from "./screenshot-bridge.ts";

afterEach(() => {
  resetScreenshotBridgeForTests();
});

const tinyJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString("base64");

function payload(requestId: string, overrides: Partial<ScreenshotPayload> = {}): ScreenshotPayload {
  return {
    requestId,
    mimeType: "image/jpeg",
    data: tinyJpeg,
    width: 1280,
    height: 800,
    ...overrides,
  };
}

describe("screenshot bridge", () => {
  it("rejects immediately when no window is listening", async () => {
    expect(screenshotListenerCount()).toBe(0);
    await expect(requestWindowScreenshot({ maxWidth: 1280, maxBytes: SCREENSHOT_MAX_BYTES, timeoutMs: 20 })).rejects.toBeInstanceOf(
      NoActiveWindowError,
    );
  });

  it("resolves with the image the active window posts back", async () => {
    let seenId = "";
    const stop = subscribeToScreenshotRequests((request) => {
      seenId = request.requestId;
      expect(request.maxWidth).toBe(1280);
      fulfillWindowScreenshot(payload(request.requestId));
    });
    const result = await requestWindowScreenshot({ maxWidth: 1280, maxBytes: SCREENSHOT_MAX_BYTES, timeoutMs: 200 });
    expect(result.requestId).toBe(seenId);
    expect(result.width).toBe(1280);
    expect(result.data).toBe(tinyJpeg);
    stop();
  });

  it("times out as no active window if the client never answers", async () => {
    const stop = subscribeToScreenshotRequests(() => {});
    await expect(requestWindowScreenshot({ maxWidth: 1280, maxBytes: SCREENSHOT_MAX_BYTES, timeoutMs: 20 })).rejects.toBeInstanceOf(
      NoActiveWindowError,
    );
    stop();
  });

  it("rejects an oversized payload instead of keeping it", () => {
    let requestId = "";
    const stop = subscribeToScreenshotRequests((request) => {
      requestId = request.requestId;
    });
    const pending = requestWindowScreenshot({ maxWidth: 1280, maxBytes: SCREENSHOT_MAX_BYTES, timeoutMs: 200 });
    const huge = "A".repeat(Math.ceil((SCREENSHOT_MAX_BYTES + 100) * 4 / 3));
    expect(fulfillWindowScreenshot(payload(requestId, { data: huge }))).toBe(false);
    stop();
    resetScreenshotBridgeForTests();
    return expect(pending).rejects.toThrow(/reset/);
  });
});
