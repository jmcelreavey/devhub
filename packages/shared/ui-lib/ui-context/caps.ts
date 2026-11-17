/**
 * Size and lifetime limits for the DevHub UI-context snapshot.
 *
 * The digest is a cheap, readable stand-in for the visible page; selected
 * text is a separate field so a large digest can be trimmed without losing
 * the user's highlight.
 */

export const UI_CONTEXT_STALE_MS = 3 * 60 * 1000;
export const SELECTED_TEXT_MAX_BYTES = 2_048;
export const DIGEST_MAX_DEFAULT_BYTES = 4_096;
export const DIGEST_MAX_FULL_BYTES = 16_384;
export const SCREENSHOT_MAX_WIDTH = 1_280;
export const SCREENSHOT_MAX_BYTES = 300 * 1024;
export const SCREENSHOT_TIMEOUT_MS = 12_000;

const encoder = new TextEncoder();

export function utf8ByteLength(text: string): number {
  return encoder.encode(text).length;
}

/** Trim to at most `maxBytes` UTF-8 bytes, never splitting a code point. */
export function truncateUtf8(text: string, maxBytes: number): string {
  if (maxBytes <= 0 || text.length === 0) return "";
  if (utf8ByteLength(text) <= maxBytes) return text;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (utf8ByteLength(text.slice(0, mid)) <= maxBytes) lo = mid;
    else hi = mid - 1;
  }
  return text.slice(0, lo);
}

export function capText(text: string, maxBytes: number): { text: string; truncated: boolean } {
  if (utf8ByteLength(text) <= maxBytes) return { text, truncated: false };
  const ellipsis = "…";
  const budget = Math.max(0, maxBytes - utf8ByteLength(ellipsis));
  return { text: `${truncateUtf8(text, budget)}${ellipsis}`, truncated: true };
}

export function digestCapBytes(detail: "default" | "full" = "default"): number {
  return detail === "full" ? DIGEST_MAX_FULL_BYTES : DIGEST_MAX_DEFAULT_BYTES;
}

export function fitWithinWidth(
  width: number,
  height: number,
  maxWidth: number = SCREENSHOT_MAX_WIDTH,
): { width: number; height: number } {
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  if (w <= maxWidth) return { width: w, height: h };
  const scale = maxWidth / w;
  return { width: maxWidth, height: Math.max(1, Math.round(h * scale)) };
}
