import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { acknowledge, readAcknowledgements } from "../radar/acknowledgements";
import { presentReleaseRadar } from "./present";

it("does not erase acknowledgements outside an owned repo scan", async () => {
  const notes = await mkdtemp(path.join(os.tmpdir(), "devhub-scoped-radar-"));
  vi.stubEnv("NOTES_DIR", notes);
  try {
    acknowledge("release", "unowned-dependency", 3);
    const before = readAcknowledgements();

    presentReleaseRadar({
      advisories: [], reposWithManifests: 0, reposScanned: 0, manifestsRead: 0, scannedAt: new Date().toISOString(),
    }, false, { prune: false });

    expect(readAcknowledgements()).toEqual(before);
    expect(before["release:unowned-dependency"].watermark).toBe(3);
  } finally {
    vi.unstubAllEnvs();
    await rm(notes, { recursive: true, force: true });
  }
});
