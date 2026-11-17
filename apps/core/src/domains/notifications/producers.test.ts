import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { applyNotificationState, updateNotificationState } from "./state";
import {
  authoredPrNotifications,
  autoReviewNotifications,
  batchFinishedNotifications,
  dedupeNotifications,
  needsYouNotifications,
  prCreatedNotifications,
  type TaskInfo,
} from "./producers";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });

const tasks = new Map<string, TaskInfo>([["task-1", { id: "task-1", text: "Ship the login fix", repo: "acme/app" }]]);

function poll(events: { needsYou?: boolean; reviewAt?: string; prStatus?: "ready-for-review" | "needs-you"; batchState?: "running" | "settled"; ci?: boolean; humanAt?: string }) {
  const needs = events.needsYou ? needsYouNotifications([{ taskId: "task-1", status: "needs-you", updatedAt: "2026-11-10T12:00:00.000Z", auto: { waiting: { kind: "failure", reason: "A run failed and stopped." } } }], tasks) : [];
  const reviews = events.reviewAt ? autoReviewNotifications([{ taskId: "task-1", reviews: [{ runId: "run-1", verdict: "pass", recordedAt: events.reviewAt }] }], tasks) : [];
  const created = events.prStatus ? prCreatedNotifications([{ taskId: "task-1", status: events.prStatus, updatedAt: "2026-11-10T13:00:00.000Z", prUrl: "https://github.com/acme/app/pull/1" }], tasks) : [];
  const batches = events.batchState ? batchFinishedNotifications([{ id: "batch-1", state: events.batchState, updatedAt: "2026-11-10T14:00:00.000Z", members: [{ title: "Ship the login fix" }] }]) : [];
  const prs = authoredPrNotifications([{
    title: "Ship the login fix", url: "https://github.com/acme/app/pull/1", repo: "acme/app",
    updatedAt: "2026-11-10T11:00:00.000Z", checks: events.ci ? "failing" : "passing",
    reviewDecision: "REVIEW_REQUIRED",
    feedback: events.humanAt ? { url: "https://github.com/acme/app/pull/1", self: "me", activity: [{ author: "reviewer", at: events.humanAt, state: "COMMENTED", body: "Looks close." }] } : undefined,
  }]);
  return dedupeNotifications([...needs, ...reviews, ...created, ...batches, ...prs]);
}

it("emits each event once across polls and only resurfaces when the event itself changes", async () => {
  const first = poll({ needsYou: true, reviewAt: "2026-11-10T12:30:00.000Z", prStatus: "ready-for-review", batchState: "settled", ci: true, humanAt: "2026-11-10T11:30:00.000Z" });
  const second = poll({ needsYou: true, reviewAt: "2026-11-10T12:30:00.000Z", prStatus: "ready-for-review", batchState: "settled", ci: true, humanAt: "2026-11-10T11:30:00.000Z" });
  expect(first.map(item => item.id).sort()).toEqual([
    "batch:batch-1",
    "ci:https://github.com/acme/app/pull/1",
    "orch:task-1:pr-created",
    "review:task-1",
    "task:task-1",
  ]);
  expect(second).toEqual(first);
  expect(dedupeNotifications([...first, ...second]).map(item => item.id).sort()).toEqual(first.map(item => item.id).sort());

  const root = fs.mkdtempSync(path.join(os.tmpdir(), "notification-dedupe-")); roots.push(root);
  const file = path.join(root, "state.json");
  const now = Date.now();
  await updateNotificationState("work", first, first.map(item => item.id), "read", file, now);
  const reread = applyNotificationState(second, "work", file);
  expect(reread.every(item => item.read && !item.dismissed)).toBe(true);

  const newReview = poll({ reviewAt: "2026-11-10T15:00:00.000Z" });
  const sameReview = poll({ reviewAt: "2026-11-10T12:30:00.000Z" });
  expect(newReview).toHaveLength(1);
  expect(newReview[0].id).toBe("review:task-1");
  expect(newReview[0].version).not.toBe(first.find(item => item.id === "review:task-1")!.version);
  expect(applyNotificationState(newReview, "work", file)[0].read).toBe(false);
  expect(applyNotificationState(sameReview, "work", file)[0].read).toBe(true);

  // A settled batch stays a single row after another poll; a still-running batch emits nothing.
  expect(poll({ batchState: "running" })).toEqual([]);
  expect(poll({ batchState: "settled" })).toHaveLength(1);
  expect(poll({ batchState: "settled" })[0].id).toBe("batch:batch-1");
});

it("does not invent a needs-you notification from a different orchestration status", () => {
  expect(needsYouNotifications([{ taskId: "task-1", status: "paused", updatedAt: "2026-11-10T12:00:00.000Z", auto: { waiting: { kind: "failure", reason: "The pool is full." } } }], tasks)).toEqual([]);
  expect(needsYouNotifications([{ taskId: "task-1", status: "needs-you", updatedAt: "2026-11-10T12:00:00.000Z", auto: { waiting: { kind: "failure", reason: "The pool is full." } } }], tasks)).toHaveLength(1);
});

it("does not treat a later write of the same PR or batch state as a new event", () => {
  const firstPr = prCreatedNotifications([{ taskId: "task-1", status: "ready-for-review", updatedAt: "2026-11-10T13:00:00.000Z", prUrl: "https://github.com/acme/app/pull/1" }], tasks);
  const rewrittenPr = prCreatedNotifications([{ taskId: "task-1", status: "ready-for-review", updatedAt: "2026-11-12T09:35:00.000Z", prUrl: "https://github.com/acme/app/pull/1" }], tasks);
  expect(rewrittenPr).toHaveLength(1);
  expect(rewrittenPr[0].version).toBe(firstPr[0].version);
  expect(rewrittenPr[0].id).toBe("orch:task-1:pr-created");

  const firstBatch = batchFinishedNotifications([{ id: "batch-1", state: "settled", updatedAt: "2026-11-10T14:00:00.000Z", members: [{ title: "Ship the login fix" }] }]);
  const rewrittenBatch = batchFinishedNotifications([{ id: "batch-1", state: "settled", updatedAt: "2026-11-12T09:35:00.000Z", members: [{ title: "Ship the login fix" }] }]);
  expect(rewrittenBatch[0].version).toBe(firstBatch[0].version);
  expect(rewrittenBatch[0].id).toBe("batch:batch-1");
});

it("issues a new version only when the PR or batch state itself changes", () => {
  const ready = prCreatedNotifications([{ taskId: "task-1", status: "ready-for-review", updatedAt: "2026-11-10T13:00:00.000Z", prUrl: "https://github.com/acme/app/pull/1" }], tasks);
  const created = prCreatedNotifications([{ taskId: "task-1", status: "pr-created", updatedAt: "2026-11-10T13:00:00.000Z", prUrl: "https://github.com/acme/app/pull/1" }], tasks);
  const newUrl = prCreatedNotifications([{ taskId: "task-1", status: "ready-for-review", updatedAt: "2026-11-10T13:00:00.000Z", prUrl: "https://github.com/acme/app/pull/2" }], tasks);
  expect(created[0].version).not.toBe(ready[0].version);
  expect(newUrl[0].version).not.toBe(ready[0].version);
  expect(created[0].reason).toBe("PR created");
  expect(ready[0].reason).toBe("Ready for review");
});
