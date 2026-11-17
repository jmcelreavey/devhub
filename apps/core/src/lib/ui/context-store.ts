/**
 * Latest UI-context snapshot per DevHub client, held in process memory only.
 *
 * Never written to disk and never logged: the payload can include the text
 * the user is looking at or has selected. A snapshot older than
 * UI_CONTEXT_STALE_MS is treated as gone.
 */
import { applySnapshotCaps, resolveUiContext, type StoredUiContextSnapshot, type UiContextRead, type UiContextSnapshot } from "../../../../../packages/shared/ui-lib/ui-context/snapshot.ts";
import { UI_CONTEXT_STALE_MS } from "../../../../../packages/shared/ui-lib/ui-context/caps.ts";

interface UiContextStoreState {
  byClient: Map<string, StoredUiContextSnapshot>;
}

const GLOBAL_KEY = Symbol.for("devhub.ui.context-store");

function state(): UiContextStoreState {
  const globalState = globalThis as unknown as Record<symbol, UiContextStoreState | undefined>;
  if (!globalState[GLOBAL_KEY]) globalState[GLOBAL_KEY] = { byClient: new Map() };
  return globalState[GLOBAL_KEY];
}

export function resetUiContextStoreForTests(): void {
  state().byClient.clear();
}

export function publishUiContext(snapshot: UiContextSnapshot, receivedAt = Date.now()): StoredUiContextSnapshot {
  const capped = applySnapshotCaps(snapshot, "full");
  const stored: StoredUiContextSnapshot = { ...capped, receivedAt };
  state().byClient.set(stored.clientId, stored);
  return stored;
}

export function readLatestUiContext(
  detail: "default" | "full" = "default",
  now = Date.now(),
  staleMs = UI_CONTEXT_STALE_MS,
): UiContextRead {
  let latest: StoredUiContextSnapshot | undefined;
  for (const snapshot of state().byClient.values()) {
    if (now - snapshot.receivedAt > staleMs) continue;
    if (!latest || snapshot.receivedAt >= latest.receivedAt) latest = snapshot;
  }
  if (!latest) {
    return {
      available: false,
      reason: "No recent DevHub UI activity. Open a page in DevHub and try again.",
    };
  }
  return resolveUiContext(latest, now, detail);
}
