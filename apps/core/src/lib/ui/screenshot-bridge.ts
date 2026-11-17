/**
 * On-demand screenshot of the active DevHub window.
 *
 * The server asks connected UI clients over the existing desktop navigation
 * SSE (`event: screenshot-request`). A client captures itself and POSTs the
 * image back. Nothing is written to disk, and nothing is captured unless a
 * caller is waiting for a request id.
 */
import { SCREENSHOT_MAX_BYTES, SCREENSHOT_TIMEOUT_MS } from "../../../../../packages/shared/ui-lib/ui-context/caps.ts";

export interface ScreenshotRequest {
  requestId: string;
  maxWidth: number;
  maxBytes: number;
}

export interface ScreenshotPayload {
  requestId: string;
  mimeType: "image/jpeg" | "image/png";
  data: string;
  width: number;
  height: number;
}

export class NoActiveWindowError extends Error {
  constructor(message = "No DevHub window is active.") {
    super(message);
    this.name = "NoActiveWindowError";
  }
}

type ScreenshotListener = (request: ScreenshotRequest) => void;

interface PendingCapture {
  resolve: (payload: ScreenshotPayload) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface ScreenshotBridgeState {
  listeners: Set<ScreenshotListener>;
  pending: Map<string, PendingCapture>;
}

const GLOBAL_KEY = Symbol.for("devhub.ui.screenshot-bridge");

function state(): ScreenshotBridgeState {
  const globalState = globalThis as unknown as Record<symbol, ScreenshotBridgeState | undefined>;
  if (!globalState[GLOBAL_KEY]) globalState[GLOBAL_KEY] = { listeners: new Set(), pending: new Map() };
  return globalState[GLOBAL_KEY];
}

export function resetScreenshotBridgeForTests(): void {
  const current = state();
  for (const pending of current.pending.values()) {
    clearTimeout(pending.timer);
    pending.reject(new Error("reset"));
  }
  current.listeners.clear();
  current.pending.clear();
}

export function screenshotListenerCount(): number {
  return state().listeners.size;
}

export function subscribeToScreenshotRequests(listener: ScreenshotListener): () => void {
  state().listeners.add(listener);
  return () => state().listeners.delete(listener);
}

function randomRequestId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return `shot-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export function requestWindowScreenshot(
  options: { maxWidth: number; maxBytes: number; timeoutMs?: number } = {
    maxWidth: 1_280,
    maxBytes: SCREENSHOT_MAX_BYTES,
  },
): Promise<ScreenshotPayload> {
  const current = state();
  if (current.listeners.size === 0) return Promise.reject(new NoActiveWindowError());
  const requestId = randomRequestId();
  const request: ScreenshotRequest = {
    requestId,
    maxWidth: options.maxWidth,
    maxBytes: options.maxBytes,
  };
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      current.pending.delete(requestId);
      reject(new NoActiveWindowError("The DevHub window did not return a screenshot."));
    }, options.timeoutMs ?? SCREENSHOT_TIMEOUT_MS);
    current.pending.set(requestId, { resolve, reject, timer });
    for (const listener of current.listeners) {
      try {
        listener(request);
      } catch {
        current.listeners.delete(listener);
      }
    }
    if (current.listeners.size === 0 && current.pending.has(requestId)) {
      clearTimeout(timer);
      current.pending.delete(requestId);
      reject(new NoActiveWindowError());
    }
  });
}

function estimatedBytes(base64: string): number {
  const trimmed = base64.replace(/\s+/g, "");
  const padding = trimmed.endsWith("==") ? 2 : trimmed.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((trimmed.length * 3) / 4) - padding);
}

export function fulfillWindowScreenshot(payload: ScreenshotPayload): boolean {
  if (!/^[A-Za-z0-9+/]+=*$/.test(payload.data.replace(/\s+/g, ""))) return false;
  if (estimatedBytes(payload.data) > SCREENSHOT_MAX_BYTES) return false;
  const pending = state().pending.get(payload.requestId);
  if (!pending) return false;
  clearTimeout(pending.timer);
  state().pending.delete(payload.requestId);
  pending.resolve(payload);
  return true;
}
