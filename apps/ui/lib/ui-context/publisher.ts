import { DIGEST_MAX_FULL_BYTES, digestCapBytes } from "@shared/ui-lib/ui-context/caps.ts";
import {
  notePathFromRoute,
  prRefFromNotePath,
  taskRefFromRoute,
  viewFromRoute,
  type UiContextSnapshot,
} from "@shared/ui-lib/ui-context/snapshot.ts";
import { NOTES_OPEN_PATH_EVENT, type NotesOpenPathDetail } from "@/lib/notes/open-in-panel";
import { captureVisiblePage } from "./capture";
import { collectDigestParts, firstVisibleHeading, formatDigest, openPanelNames } from "./digest";

const CLIENT_ID_KEY = "devhub.ui-context.client-id";
const PUBLISH_DEBOUNCE_MS = 300;

let overlayNotePath: string | undefined;
let cachedClientId: string | undefined;

export function rememberOverlayNotePath(path: string | undefined): void {
  overlayNotePath = path?.trim() || undefined;
}

export function currentOverlayNotePath(): string | undefined {
  return overlayNotePath;
}

export function clientId(): string {
  if (cachedClientId) return cachedClientId;
  try {
    const existing = sessionStorage.getItem(CLIENT_ID_KEY);
    if (existing) {
      cachedClientId = existing;
      return existing;
    }
    const created = crypto.randomUUID();
    sessionStorage.setItem(CLIENT_ID_KEY, created);
    cachedClientId = created;
    return created;
  } catch {
    cachedClientId = cachedClientId ?? crypto.randomUUID();
    return cachedClientId;
  }
}

function currentRoute(): string {
  return `${window.location.pathname}${window.location.search}`;
}

function pageTitle(): string | undefined {
  const raw = document.title.replace(/\s+[—–|-]\s+DevHub.*$/u, "").trim();
  return raw || undefined;
}

function selectedText(): string | undefined {
  const text = window.getSelection()?.toString() ?? "";
  const trimmed = text.trim();
  return trimmed || undefined;
}

function viewport(): { width: number; height: number } {
  return { width: window.innerWidth, height: window.innerHeight };
}

export function buildUiContextSnapshot(detail: "default" | "full" = "full"): UiContextSnapshot {
  const route = currentRoute();
  const view = viewFromRoute(route);
  const heading = firstVisibleHeading(document, viewport());
  const panels = openPanelNames(document, viewport());
  const notePath = notePathFromRoute(route) ?? (panels.includes("notes") ? overlayNotePath : undefined);
  const task = taskRefFromRoute(route);
  const pr = prRefFromNotePath(notePath);
  const parts = collectDigestParts(document, {
    route,
    viewport: viewport(),
    maxVisibleChars: DIGEST_MAX_FULL_BYTES,
  });
  const digest = formatDigest(parts, digestCapBytes(detail));
  const title = pageTitle();
  const highlight = selectedText();
  const selected = {
    ...(notePath ? { note: { path: notePath, ...(title ? { title } : {}) } } : {}),
    ...(task ? { task } : {}),
    ...(pr ? { pr } : {}),
  };
  return {
    clientId: clientId(),
    windowId: clientId(),
    ts: Date.now(),
    route,
    view,
    ...(title ? { title } : {}),
    ...(Object.keys(selected).length ? { selected } : {}),
    ...(panels.length ? { panels } : {}),
    ...(highlight ? { selectedText: highlight } : {}),
    ...(heading ? { heading } : {}),
    ...(digest ? { digest } : {}),
  };
}

async function postSnapshot(snapshot: UiContextSnapshot): Promise<void> {
  try {
    await fetch("/api/desktop/ui-context", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(snapshot),
    });
  } catch {
    // The dashboard may be mid-reload; the next debounced publish retries.
  }
}

let flushPublish: (() => void) | undefined;

/** Force a snapshot now — used on route changes. */
export function flushUiContext(): void {
  flushPublish?.();
}

const inflightScreenshotRequests = new Set<string>();

/** Handle a navigation-stream payload that may be a screenshot request.
 *  Safe to call for ordinary navigation messages (those are ignored). */
export function handleDesktopScreenshotMessage(data: string): void {
  void (async () => {
    try {
      const request = JSON.parse(data) as { type?: unknown; requestId?: unknown; maxWidth?: unknown; maxBytes?: unknown };
      if (request.type && request.type !== "screenshot-request") return;
      if (typeof request.requestId !== "string") return;
      if (inflightScreenshotRequests.has(request.requestId)) return;
      inflightScreenshotRequests.add(request.requestId);
      try {
        const shot = await captureVisiblePage({
          maxWidth: typeof request.maxWidth === "number" ? request.maxWidth : undefined,
          maxBytes: typeof request.maxBytes === "number" ? request.maxBytes : undefined,
        });
        const result = await fetch("/api/desktop/screenshot-result", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            requestId: request.requestId,
            mimeType: shot.mimeType,
            data: shot.data,
            width: shot.width,
            height: shot.height,
          }),
        });
        if (!result.ok) throw new Error(`screenshot-result ${result.status}`);
      } finally {
        inflightScreenshotRequests.delete(request.requestId);
      }
    } catch {
      // The server times the request out if we cannot fulfill it.
    }
  })();
}

export function startUiContextPublisher(): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastPayload = "";
  let stopped = false;

  const publish = (immediate = false) => {
    if (stopped || document.visibilityState === "hidden") return;
    const run = () => {
      const snapshot = buildUiContextSnapshot("full");
      const payload = JSON.stringify({
        route: snapshot.route,
        selected: snapshot.selected,
        selectedText: snapshot.selectedText,
        heading: snapshot.heading,
        panels: snapshot.panels,
        digest: snapshot.digest,
      });
      if (payload === lastPayload) return;
      lastPayload = payload;
      void postSnapshot(snapshot);
    };
    if (immediate) {
      if (timer) clearTimeout(timer);
      run();
      return;
    }
    if (timer) clearTimeout(timer);
    timer = setTimeout(run, PUBLISH_DEBOUNCE_MS);
  };

  const onDebounced = () => publish();
  const onImmediate = () => publish(true);
  const onNoteOpen = (event: Event) => {
    const path = (event as CustomEvent<NotesOpenPathDetail>).detail?.path;
    rememberOverlayNotePath(path);
    publish(true);
  };

  const onScreenshotRequest = (event: Event) => {
    const message = event as MessageEvent<string>;
    handleDesktopScreenshotMessage(message.data);
  };

  const source = typeof EventSource !== "undefined" ? new EventSource("/api/desktop/navigation") : null;
  source?.addEventListener("message", onScreenshotRequest);
  source?.addEventListener("screenshot-request", onScreenshotRequest);
  window.addEventListener(NOTES_OPEN_PATH_EVENT, onNoteOpen);
  window.addEventListener("selectionchange", onDebounced);
  window.addEventListener("scroll", onDebounced, { capture: true, passive: true });
  window.addEventListener("focusin", onDebounced);
  document.addEventListener("visibilitychange", onImmediate);
  const observer = typeof MutationObserver === "function"
    ? new MutationObserver(() => publish())
    : null;
  observer?.observe(document.body, { subtree: true, childList: true, characterData: true });
  const later = [window.setTimeout(() => publish(true), 600), window.setTimeout(() => publish(true), 1_800)];
  flushPublish = () => publish(true);
  publish(true);

  return () => {
    stopped = true;
    flushPublish = undefined;
    if (timer) clearTimeout(timer);
    for (const id of later) window.clearTimeout(id);
    observer?.disconnect();
    source?.removeEventListener("message", onScreenshotRequest);
    source?.removeEventListener("screenshot-request", onScreenshotRequest);
    source?.close();
    window.removeEventListener(NOTES_OPEN_PATH_EVENT, onNoteOpen);
    window.removeEventListener("selectionchange", onDebounced);
    window.removeEventListener("scroll", onDebounced, true);
    window.removeEventListener("focusin", onDebounced);
    document.removeEventListener("visibilitychange", onImmediate);
  };
}
