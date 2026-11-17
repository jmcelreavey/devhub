import { expect, it } from "vitest";
import { buildNotesBoard, type BoardSources } from "./notes-board";
import { readTaskNoteWithMigration } from "../../../../../packages/shared/task-note/sections";
import { textToBlocks } from "../../../../../packages/shared/markdown-convert";
import { noteHasPlanOrAcceptanceSection } from "../../domains/tasks/implement-ready";

it("attributes a review dispatch failure to verification after implementation succeeded", () => {
  const at = "2026-10-31T21:00:00.000Z";
  const reason = "Could not start the review: provider unavailable.";
  const sources: BoardSources = {
    tasks: [{ id: "task-1", text: "Review the change", done: false, startDate: "2026-10-31", rank: "a", createdAt: at }],
    now: Date.parse(at), doneWindowDays: null,
    noteFor: () => ({ notePath: "task-notes/task-1", view: null, modified: null }),
    runsFor: () => [{ runId: "implementation", role: "implement", status: "done", startedAt: at }],
    orchestrations: new Map([["task-1", {
      taskId: "task-1", taskDate: "2026-10-31", executionStep: "verify", status: "needs-you",
      openQuestions: 0, runCount: 1, latestRunStatus: "done", updatedAt: at, lastError: reason,
      auto: { phase: "verify", round: 0, maxRounds: 2, runs: [], waiting: { kind: "failure", reason } },
    }]]),
    jev: new Map(), errors: [],
  };
  const card = buildNotesBoard(sources).cards[0];
  expect(card.failure?.summary).toBe(`Verify failed: ${reason}`);
  expect(card.run?.status).toBe("done");
  expect(card.attention?.action.kind).toBe("auto-retry");
});

it("resolves saved canonical plans before indexed discovery and preserves legacy publishing cards", () => {
  const at = "2026-11-09T09:00:00.000Z";
  const tasks = ["plan", "discovery", "routine", "legacy", "published"].map((id) => ({ id, text: id, done: false, startDate: "2026-11-09", rank: "a", createdAt: at, links: [{ kind: "note" as const, id: "discovery/real", label: "Discovery" }] }));
  const sources: BoardSources = {
    tasks, now: Date.parse(at), doneWindowDays: null, errors: [], jev: new Map(), orchestrations: new Map(),
    noteExists: (id) => id === "discovery/real",
    noteFor: (task) => {
      const text = task.id === "plan" ? "## Plan\nUse the existing engine.\n## Acceptance\nRetain receipts." : "## Summary\nRoutine note.";
      const view = readTaskNoteWithMigration(textToBlocks(text));
      view.meta = { ...view.meta, status: ["legacy", "published"].includes(task.id) ? "draft-pr" : "planning" };
      return { notePath: "task-notes/" + task.id, view, modified: Date.parse(at), hasPlan: noteHasPlanOrAcceptanceSection(text) };
    },
    runsFor: (id) => id === "published" ? [{ runId: "implementation", role: "implement", status: "done", startedAt: at, prUrl: "https://github.com/fixture/app/pull/1", prState: "open" }] : [],
  };
  tasks.find((task) => task.id === "routine")!.links = [];
  const board = buildNotesBoard(sources), cards = Object.fromEntries(board.cards.map((card) => [card.taskId, card]));
  expect(cards.plan.planningNote).toEqual({ href: "/notes/task-notes/plan", label: "View plan" });
  expect(cards.discovery.planningNote).toEqual({ href: "/notes/discovery/real", label: "View discovery" });
  expect(cards.routine.planningNote).toBeUndefined();
  expect(cards.legacy.status).toBe("in-progress");
  expect(cards.published.status).toBe("ready-for-review");
  expect(board.columns.some((column) => column.status === "draft-pr")).toBe(false);
});
