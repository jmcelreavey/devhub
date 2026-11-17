import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { paseoManifestFile, preferredPaseoModel, readPaseoManaged, setDefaultPaseoProvider } from "./managed";

const temporaryHomes: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const directory of temporaryHomes.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
});

it("keeps other providers and managed settings when saving, switching and clearing model defaults", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-paseo-defaults-"));
  temporaryHomes.push(directory);
  vi.spyOn(os, "homedir").mockReturnValue(directory);
  const original = {
    root: "/managed/paseo", home: "/managed/paseo/home", version: "1.2.3",
    url: "ws://127.0.0.1:6767/ws", web: "http://127.0.0.1:6767", installedDetail: "preserve",
  };
  fs.mkdirSync(path.dirname(paseoManifestFile()), { recursive: true });
  fs.writeFileSync(paseoManifestFile(), JSON.stringify(original), { mode: 0o600 });

  await Promise.all([
    setDefaultPaseoProvider("codex", "codex-model"),
    setDefaultPaseoProvider("claude", "claude-model"),
  ]);
  expect(readPaseoManaged()).toMatchObject({ ...original, defaultModels: { codex: "codex-model", claude: "claude-model" } });
  expect(preferredPaseoModel("codex")).toBe("codex-model");

  await setDefaultPaseoProvider("codex");
  expect(preferredPaseoModel("codex")).toBe("codex-model");
  await setDefaultPaseoProvider("codex", "");
  expect(readPaseoManaged()).toMatchObject({ ...original, defaultProvider: "codex", defaultModels: { claude: "claude-model" } });
  expect(preferredPaseoModel("codex")).toBeUndefined();

  const beforeInvalidSave = fs.readFileSync(paseoManifestFile(), "utf8");
  await expect(setDefaultPaseoProvider("../invalid", "model")).rejects.toThrow();
  expect(fs.readFileSync(paseoManifestFile(), "utf8")).toBe(beforeInvalidSave);
});
