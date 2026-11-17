import { expect, it } from "vitest";
import type { BoardCard } from "../../../../packages/shared/ui-lib/storyboard/notes-board-shared";
import { repoTaskWork } from "./repo-task-work";

it("keeps finished tasks with new PR feedback out of active work without losing their follow-up action", () => {
  const finished: BoardCard = {
    taskId: "finished", title: "Finished app task", repo: "app", status: "done", taskDone: true,
    date: "2026-11-05", updatedAt: "2026-11-05T10:00:00Z", notePath: null, noteHref: null,
    tags: [], links: [], models: [], summary: [], images: [], steps: [],
    counts: { openQuestions: 0, openBugs: 0, blockerBugs: 0, decisions: 0 },
    screenshot: null, jev: null, tiers: null, run: null, attention: null,
    finishedFeedback: { key: "feedback", action: "follow-up", summary: "@reviewer: LGTM", brief: "@reviewer: LGTM" },
  };
  const open: BoardCard = { ...finished, taskId: "open", title: "Open app task", status: "in-progress", taskDone: false, finishedFeedback: undefined };
  const queued: BoardCard = { ...open, taskId: "queued", status: "todo" };
  const otherRepo: BoardCard = { ...finished, taskId: "other", repo: "other" };
  const result = repoTaskWork([finished, open, queued, otherRepo], [], "app", null, Date.parse("2026-11-05T12:00:00Z"));

  expect(result.active.map(({ card }) => card.taskId)).toEqual(["open"]);
  expect(result.backlog.map(({ card }) => card.taskId)).toEqual(["queued"]);
  expect(result.done.map(({ card }) => card.taskId)).toEqual(["finished"]);
  expect(result.done[0].presentation.action?.kind).toBe("follow-up");
});
