import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { listDigests, persistDigest, type CapabilityDigest } from "./digest";

let notesDir: string;

function digest(id: string): CapabilityDigest {
  return {
    id,
    snapshotId: id,
    fromId: null,
    createdAt: "2026-11-13T10:00:00Z",
    headline: "First scan: TypeScript",
    counts: { added: 1, spread: 0, removed: 0, drift: 0 },
    markdown: "# First scan\n\nTypeScript detected.",
    source: "deterministic",
  };
}

beforeEach(() => {
  notesDir = fs.mkdtempSync(path.join(os.tmpdir(), "radar-digest-"));
  vi.stubEnv("NOTES_DIR", notesDir);
});

afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(notesDir, { recursive: true, force: true });
});

describe("saved Radar summaries", () => {
  it("keeps same-day scans separate and preserves an edited earlier note", async () => {
    const first = digest("2026-11-13T10-00-00-000Z");
    const second = digest("2026-11-13T12-00-00-000Z");
    const saved = await persistDigest(first);
    const firstNote = path.join(notesDir, saved.notePath ?? "missing-note");
    fs.writeFileSync(firstNote, "My edited decision\n");

    await persistDigest(second);
    await persistDigest(first);

    expect(listDigests().map((entry) => entry.id)).toEqual([second.id, first.id]);
    expect(fs.readFileSync(firstNote, "utf8")).toBe("My edited decision\n");
    expect(fs.existsSync(path.join(notesDir, "learnings", "digests", `${second.id}.md`))).toBe(true);
  });

  it("returns a warning when the note fails but the archive can be saved", async () => {
    fs.writeFileSync(path.join(notesDir, "learnings"), "blocked");

    const saved = await persistDigest(digest("2026-11-13T10-00-00-000Z"));

    expect(saved.notePath).toBeUndefined();
    expect(saved.warnings).toEqual([expect.stringContaining("note could not be saved")]);
    expect(listDigests()[0].warnings).toEqual(saved.warnings);
  });

  it("rejects generation when the archive cannot be saved", async () => {
    const cache = path.join(notesDir, ".cache", "capability");
    fs.mkdirSync(cache, { recursive: true });
    fs.writeFileSync(path.join(cache, "digests"), "blocked");

    await expect(persistDigest(digest("2026-11-13T10-00-00-000Z"), true)).rejects.toThrow("could not be saved to Radar");
  });
});
