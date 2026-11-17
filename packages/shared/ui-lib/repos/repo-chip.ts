import type { EntityRef } from "../entity-note.ts";

/** Number of `--repo-color-N` tokens in the dark-theme palette. */
export const REPO_COLOR_PALETTE_SIZE = 8;

/** Basename of a repo id (`example/app` → `app`). */
export function shortRepoName(id: string): string {
  const trimmed = id.trim();
  if (!trimmed) return "";
  return trimmed.includes("/") ? trimmed.slice(trimmed.lastIndexOf("/") + 1) : trimmed;
}

/** Stable identity so `app` and `owner/app` collapse to one chip. */
export function repoIdentity(id: string): string {
  return shortRepoName(id).toLowerCase();
}

/** Deterministic palette index for a repo, stable across `app` / `owner/app`. */
export function repoColorIndex(id: string, paletteSize = REPO_COLOR_PALETTE_SIZE): number {
  const key = repoIdentity(id);
  let hash = 2166136261;
  for (let i = 0; i < key.length; i++) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return paletteSize > 0 ? (hash >>> 0) % paletteSize : 0;
}

/**
 * One chip per distinct repo. Prefers a short label. When `preferredIds` is
 * set (e.g. linked PR repos), those identities come first.
 */
export function dedupeRepoRefs(
  refs: readonly EntityRef[],
  preferredIds: readonly string[] = [],
): EntityRef[] {
  const byId = new Map<string, EntityRef>();
  for (const ref of refs) {
    if (ref.kind !== "repo") continue;
    const key = repoIdentity(ref.id || ref.label || "");
    if (!key) continue;
    const short = shortRepoName(ref.label || ref.id);
    const existing = byId.get(key);
    const next: EntityRef = { ...ref, label: short || ref.label || ref.id };
    if (!existing) {
      byId.set(key, next);
      continue;
    }
    // Prefer a fuller id (`owner/repo`) while keeping the short label.
    const existingFull = (existing.id || "").includes("/");
    const nextFull = (ref.id || "").includes("/");
    if (!existingFull && nextFull) byId.set(key, { ...next, label: existing.label || next.label });
  }
  const ordered: EntityRef[] = [];
  const seen = new Set<string>();
  for (const id of preferredIds) {
    const key = repoIdentity(id);
    const hit = byId.get(key);
    if (hit && !seen.has(key)) {
      seen.add(key);
      ordered.push(hit);
    }
  }
  for (const [key, ref] of byId) {
    if (seen.has(key)) continue;
    seen.add(key);
    ordered.push(ref);
  }
  return ordered;
}
