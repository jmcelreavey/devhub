import { describe, expect, it } from "vitest";
import {
  capText,
  digestCapBytes,
  DIGEST_MAX_DEFAULT_BYTES,
  DIGEST_MAX_FULL_BYTES,
  fitWithinWidth,
  truncateUtf8,
  utf8ByteLength,
} from "./caps.ts";

describe("truncateUtf8", () => {
  it("leaves short strings alone and never splits a multi-byte character", () => {
    expect(truncateUtf8("hello", 5)).toBe("hello");
    expect(truncateUtf8("héllo", 3)).toBe("hé"); // h + é is exactly 3 bytes
    expect(utf8ByteLength(truncateUtf8("héllo", 3))).toBeLessThanOrEqual(3);
  });
});

describe("capText", () => {
  it("marks truncation and stays within the byte budget", () => {
    const huge = "x".repeat(100);
    const capped = capText(huge, 16);
    expect(capped.truncated).toBe(true);
    expect(capped.text.endsWith("…")).toBe(true);
    expect(utf8ByteLength(capped.text)).toBeLessThanOrEqual(16);
    expect(capText("short", 16)).toEqual({ text: "short", truncated: false });
  });
});

describe("digestCapBytes", () => {
  it("uses a larger cap only for full detail", () => {
    expect(digestCapBytes("default")).toBe(DIGEST_MAX_DEFAULT_BYTES);
    expect(digestCapBytes()).toBe(DIGEST_MAX_DEFAULT_BYTES);
    expect(digestCapBytes("full")).toBe(DIGEST_MAX_FULL_BYTES);
  });
});

describe("fitWithinWidth", () => {
  it("downscales to the max width and leaves smaller images alone", () => {
    expect(fitWithinWidth(2560, 1600, 1280)).toEqual({ width: 1280, height: 800 });
    expect(fitWithinWidth(800, 600, 1280)).toEqual({ width: 800, height: 600 });
  });
});
