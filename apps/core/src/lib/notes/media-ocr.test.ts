import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mediaOcrSearch } from "./media-ocr";
import { storeNoteMedia } from "./media-store";

let root: string;
let notes: string;
let media: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "screenshot-search-"));
  notes = path.join(root, "notes");
  media = path.join(root, "media");
  fs.mkdirSync(notes);
  fs.mkdirSync(media);
  vi.stubEnv("NOTES_DIR", notes);
  vi.stubEnv("DEVHUB_NOTE_MEDIA_DIR", media);
});

afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
});

it("finds task-note screenshots by their note title, including a transposed letter", async () => {
  const asset = "task-notes/assets/campaign/ios-paywall.png";
  fs.mkdirSync(path.dirname(path.join(notes, asset)), { recursive: true });
  fs.writeFileSync(path.join(notes, asset), "test image");
  fs.writeFileSync(path.join(notes, "campaign.json"), JSON.stringify([
    { type: "heading", content: [{ type: "text", text: "Black Friday testing" }] },
    { type: "image", props: { url: `/api/notes-assets/${asset}`, caption: "iPhone annual paywall", name: "ios-paywall.png" } },
  ]));

  for (const query of ["Black Friday", "Black Firday"]) {
    const result = await mediaOcrSearch(query);
    expect(result.matches, query).toEqual(expect.arrayContaining([
      expect.objectContaining({ url: `/api/notes-assets/${asset}` }),
    ]));
  }
});

it("finds OCR words across line breaks and tolerates a transposed letter", async () => {
  const image = await storeNoteMedia(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  fs.mkdirSync(path.join(media, ".ocr-v1"));
  fs.writeFileSync(path.join(media, ".ocr-v1", `${image.name}.json`), JSON.stringify({
    version: 1, name: image.name, status: "ready", text: "BLACK\nFRIDAY\nAnnual subscription", indexedAt: new Date().toISOString(),
  }));

  for (const query of ["black friday", "black firday"]) {
    expect((await mediaOcrSearch(query)).matches, query).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: image.name }),
    ]));
  }
});

it("finds related testing images when the topic is only mentioned in the note body", async () => {
  fs.writeFileSync(path.join(notes, "paywall.png"), "test image");
  fs.writeFileSync(path.join(notes, "campaign.json"), JSON.stringify([
    { type: "heading", content: [{ type: "text", text: "Reusable seasonal campaigns" }] },
    { type: "paragraph", content: [{ type: "text", text: "Black Friday testing on iOS and Android." }] },
    { type: "image", props: { url: "/api/notes-assets/paywall.png", caption: "Annual paywall in dark mode" } },
  ]));
  const result = await mediaOcrSearch("Black Firday");
  expect(result.matches).toEqual([expect.objectContaining({ url: "/api/notes-assets/paywall.png" })]);
});

it("never follows remote, traversing or out-of-vault image references", async () => {
  const outside = path.join(root, "outside.png");
  fs.writeFileSync(outside, "outside");
  fs.symlinkSync(outside, path.join(notes, "escape.png"));
  fs.writeFileSync(path.join(notes, "unsafe.json"), JSON.stringify([
    { type: "heading", content: [{ type: "text", text: "Black Friday" }] },
    ...["https://example.com/private.png", "/api/notes-assets/%2e%2e/outside.png", "/api/notes-assets/escape.png"].map((url) => ({ type: "image", props: { url } })),
  ]));
  expect((await mediaOcrSearch("black friday")).total).toBe(0);
});

it("keeps valid images searchable when a note contains malformed blocks", async () => {
  fs.writeFileSync(path.join(notes, "paywall.png"), "test image");
  fs.writeFileSync(path.join(notes, "campaign.json"), JSON.stringify([
    null,
    { type: "heading", content: [null, { type: "text", text: "Black Friday testing" }] },
    { type: "paragraph", children: [null, { type: "image", props: { url: "/api/notes-assets/paywall.png" } }] },
  ]));
  expect((await mediaOcrSearch("Black Friday")).matches).toEqual([
    expect.objectContaining({ url: "/api/notes-assets/paywall.png" }),
  ]);
});

it("filters image modification dates before limiting matches", async () => {
  const old = "2026-10-01T12:00:00";
  const selected = "2026-11-05T23:59:59";
  const blocks: unknown[] = [{ type: "heading", content: [{ type: "text", text: "Black Friday" }] }];
  for (let index = 0; index < 55; index++) {
    const name = `image-${index}.png`;
    fs.writeFileSync(path.join(notes, name), "image");
    const modified = new Date(index === 54 ? selected : old);
    fs.utimesSync(path.join(notes, name), modified, modified);
    blocks.push({ type: "image", props: { url: `/api/notes-assets/${name}` } });
  }
  fs.writeFileSync(path.join(notes, "campaign.json"), JSON.stringify(blocks));
  const result = await mediaOcrSearch("black friday", { from: "2026-11-05", to: "2026-11-05" });
  expect(result.matches).toEqual([expect.objectContaining({ name: "image-54.png" })]);
  expect(result.truncated).toBe(false);
});
