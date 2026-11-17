import { describe, expect, it } from "vitest";
import type { Notification } from "@shared/notifications/types";
import { FeedAlertTracker } from "./feed-alerts";

const background = { focused: false, bellOpen: false, location: "http://localhost/work" };
const item = (id: string, changes: Partial<Notification> = {}): Notification => ({
  id, version: "v1", source: "agent", severity: "action", title: "Private task text",
  link: `/work?task=${id}`, createdAt: "2026-11-10T10:00:00Z", read: false, dismissed: false, ...changes,
});
function storage() {
  const values = new Map<string, string>();
  return { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); } };
}

describe("feed OS alerts", () => {
  it("seeds the first snapshot and persists stable ids across refresh, disappearance and version changes", () => {
    const disk = storage();
    const first = new FeedAlertTracker("work", disk);
    first.observe([item("old")]);
    expect(first.take(background)).toEqual([]);
    first.observe([item("old"), item("new")]);
    expect(first.take(background).map(alert => alert.id)).toEqual(["new"]);
    first.observe([item("old", { version: "v2" }), item("new")]);
    expect(first.take(background)).toEqual([]);
    const refreshed = new FeedAlertTracker("work", disk);
    refreshed.observe([]);
    refreshed.observe([item("old"), item("new")]);
    expect(refreshed.take(background)).toEqual([]);
    const otherProfile = new FeedAlertTracker("personal", disk);
    otherProfile.observe([]);
    otherProfile.observe([item("new")]);
    expect(otherProfile.take(background).map(alert => alert.id)).toEqual(["new"]);
  });

  it("notifies only actionable agent, PR and CI items and dedupes a PR when its prefix changes", () => {
    const alerts = new FeedAlertTracker("work", storage());
    alerts.observe([]);
    alerts.observe([
      item("agent"), item("ci:https://github.com/org/repo/pull/1", { source: "ci" }),
      item("review", { source: "github" }), item("read", { read: true }),
      item("dismissed", { dismissed: true }), item("plugin", { source: "plugin" }),
    ]);
    expect(alerts.take(background).map(alert => alert.id)).toEqual(["agent", "ci:https://github.com/org/repo/pull/1", "review"]);
    alerts.observe([item("pr:https://github.com/org/repo/pull/1", { source: "github" }), item("read")]);
    expect(alerts.take(background)).toEqual([]);
  });

  it("drops resolved or acknowledged items while a batch waits to be delivered", () => {
    const alerts = new FeedAlertTracker("work", storage());
    alerts.observe([]);
    alerts.observe([item("resolved"), item("read"), item("dismissed"), item("pending")]);
    alerts.observe([item("read", { read: true }), item("dismissed", { dismissed: true }), item("pending")]);
    expect(alerts.take(background).map(alert => alert.id)).toEqual(["pending"]);
  });

  it("consumes alerts already being viewed without suppressing a background window", () => {
    const alerts = new FeedAlertTracker("work", storage());
    alerts.observe([]);
    alerts.observe([item("visible"), item("elsewhere")]);
    expect(alerts.take({ ...background, focused: true, location: "http://localhost/work?task=visible&tab=story" }).map(alert => alert.id)).toEqual(["elsewhere"]);
    alerts.observe([item("bell")]);
    expect(alerts.take({ ...background, focused: true, bellOpen: true })).toEqual([]);
    expect(alerts.take(background)).toEqual([]);
    alerts.observe([item("hidden")]);
    expect(alerts.take({ ...background, bellOpen: true }).map(alert => alert.id)).toEqual(["hidden"]);
  });

  it("alerts again when an item you acknowledged comes back unread", () => {
    const alerts = new FeedAlertTracker("work", storage());
    alerts.observe([]);
    alerts.observe([item("task")]);
    expect(alerts.take(background)).toHaveLength(1);
    alerts.observe([item("task", { read: true })]);
    alerts.observe([item("task", { version: "v2" })]);
    expect(alerts.take(background).map(alert => alert.id)).toEqual(["task"]);
  });

  it("still delivers once per session when storage is unavailable", () => {
    const alerts = new FeedAlertTracker("work");
    alerts.observe([]);
    alerts.observe([item("new")]);
    expect(alerts.take(background)).toHaveLength(1);
    alerts.observe([item("new", { version: "v2" })]);
    expect(alerts.take(background)).toEqual([]);
  });
});
