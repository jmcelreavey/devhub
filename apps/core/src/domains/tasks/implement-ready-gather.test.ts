import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { checkTaskImplementReady, readTaskImplementReady } from "./implement-ready-gather";
import { taskStorage } from "../storage/tasks";
import { textToBlocks } from "../../../../../packages/shared/markdown-convert";
import { applyTaskNoteOp, readTaskNoteWithMigration } from "../../../../../packages/shared/task-note/sections";
import { unresolvedTaskQuestions } from "./implement-ready";
import { noteMarkdownCodec } from "../../../../../packages/shared/vault/note-codec";

vi.mock("../../lib/storyboard/auto-ticker", () => ({ runAutoTick: vi.fn() }));
let root: string;
afterEach(() => { vi.unstubAllEnvs(); if (root) fs.rmSync(root, { recursive: true, force: true }); });
it("uses the same structured Questions for you result for normal readiness and batch launch, with item diagnostics", async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-ready-"));
  for (const [key, value] of Object.entries({ NOTES_DIR: path.join(root, "notes"), TASKS_DIR: path.join(root, "tasks"), DEVHUB_STORAGE_SQLITE: "0" })) vi.stubEnv(key, value);
  const task = await taskStorage(process.env.TASKS_DIR!).create({ id: "fixture", text: "Fixture", notePath: "task-notes/fixture", startDate: "2026-11-09" });
  const file = path.join(root, "notes/task-notes/fixture.json"); fs.mkdirSync(path.dirname(file), { recursive: true });
  let blocks = textToBlocks("## Plan\nInvestigate and save a plan.\n## Open questions\nNone block this investigation. Optional plan-only proposal: compare alternatives.");
  blocks = applyTaskNoteOp(blocks, { op: "add_question", text: "Which destination is authorised?" }).blocks;
  fs.writeFileSync(file, JSON.stringify(blocks));
  const options = { hardBlock: true, hubRepoId: "fixture/app", requirePlanSection: true };
  const result = await checkTaskImplementReady(task, task.startDate, options);
  expect(readTaskImplementReady(task, task.startDate, options)).toEqual(result);
  const question = readTaskNoteWithMigration(blocks).questions[0];
  expect(result.items.find((item) => item.id === "questions")).toMatchObject({ ok: false, diagnostics: [{ section: "Questions for you", id: question.id, text: question.text }] });
  expect(unresolvedTaskQuestions(readTaskNoteWithMigration(blocks).questions)).toEqual([question]);
  blocks = applyTaskNoteOp(blocks, { op: "resolve_question", id: question.id, answer: "Fixture destination only" }).blocks;
  fs.writeFileSync(file, JSON.stringify(blocks));
  expect(unresolvedTaskQuestions(readTaskNoteWithMigration(blocks).questions)).toEqual([]);
  expect((await checkTaskImplementReady(task, task.startDate, options)).ok).toBe(true);
});

// Regression: notes moved to .md, but readiness still read only .json, so every Markdown note failed
// "Acceptance / plan" and Auto agents demoted ready tasks to drafts.
it("reads a Markdown task note, not just the legacy JSON file", async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-ready-md-"));
  for (const [key, value] of Object.entries({ NOTES_DIR: path.join(root, "notes"), TASKS_DIR: path.join(root, "tasks"), DEVHUB_STORAGE_SQLITE: "0" })) vi.stubEnv(key, value);
  const task = await taskStorage(process.env.TASKS_DIR!).create({ id: "markdown", text: "Markdown", notePath: "task-notes/markdown", startDate: "2026-11-14", links: [{ kind: "repo", id: "fixture-app", label: "fixture-app" }] });
  const file = path.join(root, "notes/task-notes/markdown.md"); fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, noteMarkdownCodec.serialize(textToBlocks("# Markdown\n\n## Plan\n\nBuild the page.\n\n## Acceptance criteria\n\n- The page renders")));

  const result = readTaskImplementReady(task, task.startDate, { hardBlock: true, requirePlanSection: true });

  expect(result.noteExists).toBe(true);
  expect(result.items.find((item) => item.id === "acceptance")).toMatchObject({ ok: true });
  expect(result.ok).toBe(true);
});
