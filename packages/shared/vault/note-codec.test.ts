import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { textToBlocks } from "../markdown-convert/index.ts";
import { noteMarkdownCodec } from "./note-codec.ts";
import { migrateNotes } from "./migrate-notes.ts";
import { VaultStorage } from "./vault-storage.ts";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });

it("refuses rename collisions between legacy and Markdown notes without changing either file", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "notes-mixed-"));
  roots.push(root);
  const blocks = textToBlocks("# Legacy");
  fs.writeFileSync(path.join(root, "legacy.json"), JSON.stringify(blocks));
  const storage = new VaultStorage(root, noteMarkdownCodec);
  await storage.write("modern", textToBlocks("# Modern"));
  const before = storage.read("modern");
  await expect(storage.rename("legacy", "modern")).rejects.toThrow();
  await expect(storage.rename("modern", "legacy")).rejects.toThrow();
  expect(storage.read("legacy")?.content).toEqual(blocks);
  expect(storage.read("modern")).toEqual(before);
  expect(fs.readdirSync(root).filter((name) => !name.startsWith("."))).toEqual(["legacy.json", "modern.md"]);
});

it("assigns stable editor identities to Markdown written outside DevHub", () => {
  expect(noteMarkdownCodec.parse("# External\n- One\n  - Child")).toEqual(noteMarkdownCodec.parse("# External\n- One\n  - Child"));
});

it("preserves IDs, nested blocks, editor properties and unsupported rich content", () => {
  const blocks = textToBlocks("# Heading\n- Parent\n  - Child\n::task-ref abc 2026-11-13 Work\n```ts\nconst x = 1;\n```");
  blocks.push({ id: "rich", type: "futureEmbed", props: { secret: "preserve" }, children: [], content: [] });
  const markdown = noteMarkdownCodec.serialize(blocks);
  expect(markdown).toContain("# Heading");
  expect(noteMarkdownCodec.parse(markdown)).toEqual(blocks);
  const edited = noteMarkdownCodec.parse(markdown.replace("# Heading", "# Edited")) as Array<{ id: string; content: unknown }>;
  expect(edited[0].id).toBe((blocks[0] as { id: string }).id);
  expect(edited[0].content).toEqual(textToBlocks("# Edited").map((value) => (value as { content: unknown }).content)[0]);
});

it("does not interpret metadata-looking text inside code fences", () => {
  const blocks = textToBlocks('```html\n<!-- devhub:block {"id":"example"} -->\n```');
  expect(noteMarkdownCodec.parse(noteMarkdownCodec.serialize(blocks))).toEqual(blocks);
  expect(() => noteMarkdownCodec.parse("```devhub-block\n{}" )).toThrow("Unclosed");
});

it("preflights all notes, refuses collisions, and preserves contents and dates", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "notes-migration-"));
  roots.push(root);
  const blocks = textToBlocks("# Keep me\n- [x] Done");
  fs.writeFileSync(path.join(root, "first.json"), JSON.stringify(blocks));
  fs.utimesSync(path.join(root, "first.json"), 100000, 100000);
  fs.writeFileSync(path.join(root, "second.json"), "broken");
  await expect(migrateNotes(root, true)).rejects.toThrow();
  expect(fs.existsSync(path.join(root, "first.md"))).toBe(false);
  fs.unlinkSync(path.join(root, "second.json"));
  expect((await migrateNotes(root)).notes).toBe(1);
  fs.writeFileSync(path.join(root, "first.md"), "Existing");
  await expect(migrateNotes(root, true)).rejects.toThrow("Destination already exists");
  fs.unlinkSync(path.join(root, "first.md"));
  await migrateNotes(root, true);
  expect(noteMarkdownCodec.parse(fs.readFileSync(path.join(root, "first.md"), "utf8"))).toEqual(blocks);
  expect(fs.statSync(path.join(root, "first.md")).mtimeMs).toBe(100000000);
  expect(fs.existsSync(path.join(root, "first.json"))).toBe(false);
  expect((await migrateNotes(root, true)).notes).toBe(0);
});
