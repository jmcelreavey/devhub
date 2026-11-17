import { expect, it } from "vitest";
import type { TaskWorkflow } from "../workflows/types.ts";
import type { BoardCard } from "./notes-board-shared.ts";
import { homeWorkSummary } from "./home-summary.ts";

const now = Date.parse("2026-11-17T10:00:00Z");

function card(overrides: Partial<BoardCard> = {}): BoardCard {
  return {
    taskId: "investigation",
    title: "Investigate queue alerts",
    status: "in-progress",
    taskDone: false,
    date: "2026-11-17",
    notePath: "task-notes/investigation",
    noteHref: "/notes/task-notes/investigation",
    tags: [], links: [], models: [], summary: [],
    counts: { openQuestions: 0, openBugs: 0, blockerBugs: 0, decisions: 0 },
    screenshot: null, images: [], jev: null, tiers: null, run: null, steps: [],
    attention: null,
    updatedAt: new Date(now).toISOString(),
    prUrl: "https://github.com/example/worker/pull/88",
    prState: "open",
    auto: { status: "ready-for-review", phase: "ready", label: "Ready for review", round: 0, maxRounds: 2, qaSkipped: "No code changed" },
    ...overrides,
  };
}

function waitingAction(overrides: Partial<BoardCard> = {}) {
  const current = card(overrides);
  const workflow: TaskWorkflow = {
    version: 1, taskId: current.taskId, revision: 5, stage: "verify", status: "complete",
    checks: [], reviews: [], proposals: [], events: [], seenRevision: 0,
  };
  const task = { id: current.taskId, text: current.title, done: false, startDate: current.date, rank: "a0", createdAt: current.updatedAt };
  return homeWorkSummary([current], [{ task, workflow }], [], now)["needs-you"][0]?.presentation.action;
}

it.each(["in-progress", "ready-for-review"] as const)(
  "keeps a linked PR reviewable after the investigation workflow completed (%s)",
  (status) => {
    for (const prState of ["open", undefined] as const) {
      expect(waitingAction({ status, prState })).toEqual({
        kind: "review", label: "Review", href: card().prUrl, external: true,
      });
    }
  },
);

it("keeps the review action after an independent approval with a linked PR", () => {
  expect(waitingAction({ review: { gist: "Approved", notes: "Verdict: approve", runId: "review" } })?.kind).toBe("review");
});

it("offers Finish after merge or after work completed without a PR", () => {
  expect(waitingAction({ prState: "merged" })?.kind).toBe("finish");
  expect(waitingAction({ prUrl: undefined, prState: undefined })?.kind).toBe("finish");
  expect(waitingAction({ prState: "closed" })?.kind).toBe("finish");
});

it("keeps unanswered questions ahead of PR review", () => {
  expect(waitingAction({ counts: { ...card().counts, openQuestions: 1 } })?.kind).toBe("answer");
});
