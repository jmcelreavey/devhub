import { describe, expect, it } from "vitest";
import { startOfIsoWeek, workRangeBounds, cardMatchesWorkScope, parseWorkScope } from "./work-scope";
import { canonicalWorkHref, resolveWorkTab, validWorkDate } from "./work-target";
import type { BoardCard } from "../../../../packages/shared/ui-lib/storyboard/notes-board-shared";

describe("Work deep links", () => {
  it("keeps old orchestration links on Board with their batch and task targets", () => {
    const params = new URLSearchParams("tab=orchestrate&batch=saved&task=member");
    expect(resolveWorkTab(params, "board")).toBe("board");
    expect(canonicalWorkHref("/work", params.toString())).toBe("/work?batch=saved&task=member");
  });

  it("opens legacy date and history links as a Done filter on the board", () => {
    expect(canonicalWorkHref("/work", "date=2026-10-20")).toBe("/work?scope=done&range=custom&from=2026-10-20&to=2026-10-20");
    expect(canonicalWorkHref("/work", "date=2026-10-20&tab=tasks")).toBe("/work?scope=done&range=custom&from=2026-10-20&to=2026-10-20");
    expect(canonicalWorkHref("/work", "tab=history")).toBe("/work?scope=done&range=week");
    expect(canonicalWorkHref("/work", "tab=history&status=done")).toBe("/work?scope=done&range=week");
    expect(resolveWorkTab(new URLSearchParams("date=2026-10-20"), "board")).toBe("board");
  });

  it("opens ticket links in Jira without replacing explicit views", () => {
    expect(resolveWorkTab(new URLSearchParams("ticket=ABC-123"), "board")).toBe("jira");
    expect(resolveWorkTab(new URLSearchParams("ticket=ABC-123&tab=board"), "board")).toBe("board");
    expect(resolveWorkTab(new URLSearchParams("tab=tickets"), "board")).toBe("jira");
    expect(resolveWorkTab(new URLSearchParams("tab=reviews"), "board")).toBe("reviews");
  });

  it("sends weekly review and daily rep out of Work tabs", () => {
    expect(canonicalWorkHref("/work", "tab=review")).toBe("/review");
    expect(canonicalWorkHref("/work", "tab=rep")).toBe("/review/rep");
  });

  it("drops retired Tasks and Board tab names, and keeps task focus", () => {
    expect(canonicalWorkHref("/work", "tab=tasks&task=abc")).toBe("/work?task=abc");
    expect(canonicalWorkHref("/work", "tab=board")).toBe("/work");
    expect(canonicalWorkHref("/work", "q=foo")).toBeNull();
  });

  it("checks that date targets are real calendar days", () => {
    expect(validWorkDate("2024-02-29")).toBe(true);
    expect(validWorkDate("2026-02-29")).toBe(false);
    expect(validWorkDate("2026-02-30")).toBe(false);
    expect(validWorkDate("2026-2-01")).toBe(false);
    expect(validWorkDate("")).toBe(false);
  });
});

describe("Work board scope", () => {
  it("uses Monday as the start of This week", () => {
    expect(startOfIsoWeek("2026-11-12")).toBe("2026-11-09");
    expect(workRangeBounds("week", {}, "2026-11-12")).toEqual({ from: "2026-11-09", to: "2026-11-12" });
    expect(workRangeBounds("today", {}, "2026-11-12")).toEqual({ from: "2026-11-12", to: "2026-11-12" });
  });

  it("keeps open cards on the Open scope and only ranged done cards", () => {
    const open = { taskId: "a", title: "Open", status: "todo", taskDone: false, date: "2026-10-01" } as BoardCard;
    const doneToday = { taskId: "b", title: "Done", status: "done", taskDone: true, date: "2026-11-12", task: { completedAt: "2026-11-12T10:00:00Z" } } as BoardCard;
    const doneOld = { taskId: "c", title: "Old", status: "done", taskDone: true, date: "2026-10-01", task: { completedAt: "2026-10-01T10:00:00Z" } } as BoardCard;
    const today = "2026-11-12";
    const todayBounds = workRangeBounds("today", {}, today);
    expect(cardMatchesWorkScope(open, "open", todayBounds, today)).toBe(true);
    expect(cardMatchesWorkScope(doneToday, "open", todayBounds, today)).toBe(true);
    expect(cardMatchesWorkScope(doneOld, "open", todayBounds, today)).toBe(false);
    expect(cardMatchesWorkScope(open, "done", todayBounds, today)).toBe(false);
    expect(cardMatchesWorkScope(doneOld, "done", workRangeBounds("custom", { from: "2026-10-01", to: "2026-10-01" }, today), today)).toBe(true);
    expect(parseWorkScope(null)).toBe("open");
  });
});
