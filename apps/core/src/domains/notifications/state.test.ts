import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import type { Notification } from "../../../../../packages/shared/notifications/types";
import { applyNotificationState, filterBySourcePrefs, filterOwnedNotifications, readNotificationSourcePrefs, rememberNotificationEvents, updateNotificationState, writeNotificationSourcePrefs } from "./state";
import { pluginNotifications } from "./sources";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });
const item = (id = "one", version = "v1"): Notification => ({ id, version, source: "github", severity: "action", title: id, link: "/prs", createdAt: "2026-01-01T00:00:00Z", read: false, dismissed: false });
it("isolates profiles and resurfaces changed versions; prunes old state and caps writes", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "notification-state-")); roots.push(root);
  const file = path.join(root, "state.json"), now = Date.now();
  await updateNotificationState("work", [item()], ["one"], "read", file, now);
  await updateNotificationState("work", [item()], ["one"], "dismiss", file, now);
  expect(applyNotificationState([item()], "work", file)[0]).toMatchObject({ read: true, dismissed: true });
  expect(applyNotificationState([item()], "home", file)[0].read).toBe(false);
  expect(applyNotificationState([item("one", "v2")], "work", file)[0]).toMatchObject({ read: false, dismissed: false });
  await updateNotificationState("work", [item()], ["one"], "restore", file, now);
  expect(applyNotificationState([item()], "work", file)[0].dismissed).toBe(false);
  await updateNotificationState("work", [], [], "read", file, now + 31 * 86_400_000);
  expect(JSON.parse(fs.readFileSync(file, "utf8")).profiles.work).toEqual({});
  const many = Array.from({ length: 510 }, (_, i) => item(String(i)));
  await updateNotificationState("work", many, many.map(row => row.id), "read", file, now);
  expect(Object.keys(JSON.parse(fs.readFileSync(file, "utf8")).profiles.work)).toHaveLength(500);
});
it("source prefs default on, filter predictable sources, preserve the toggle mapping and round-trip", async () => {
  expect(readNotificationSourcePrefs("/nonexistent/prefs.json")).toEqual({ github: true, ci: true, agent: true, plugin: true, datadog: true });
  const items = [item("github"), { ...item("ci"), source: "ci" as const }, { ...item("agent"), source: "agent" as const }, { ...item("plugin"), source: "plugin" as const }, { ...item("trust"), source: "plugin-trust" as const }, { ...item("dd"), source: "datadog" as const }];
  expect(filterBySourcePrefs(items, { github: true, ci: true, agent: true, plugin: false, datadog: true }).map(row => row.id)).toEqual(["github", "ci", "agent", "dd"]);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "notification-prefs-")); roots.push(root);
  const file = path.join(root, "ui-prefs.json");
  await writeNotificationSourcePrefs({ agent: false }, file);
  await writeNotificationSourcePrefs({}, file);
  expect(readNotificationSourcePrefs(file)).toEqual({ github: true, ci: true, agent: false, plugin: true, datadog: true });
  expect(JSON.parse(fs.readFileSync(file, "utf8"))).toMatchObject({ notificationSources: { agent: false } });
});
it("when restricted to authored PRs, keeps those PRs and non-PR items, and hides peer reviews", () => {
  const mine = { ...item("mine"), link: "https://github.com/acme/app/pull/1" };
  const peer = { ...item("peer"), link: "https://github.com/acme/app/pull/2" };
  const agent = { ...item("agent"), source: "agent" as const, link: "/work?task=task-1" };
  const items = [mine, peer, agent];
  expect(filterOwnedNotifications(items, null)).toEqual(items);
  expect(filterOwnedNotifications(items, new Set(["https://github.com/acme/app/pull/1"])).map(row => row.id)).toEqual(["mine", "agent"]);
});
it("downgrades untrusted urgent items and limits each trusted plugin to three", () => {
  const groups = [{ plugin: "fixture", createdAt: item().createdAt, items: Array.from({ length: 5 }, (_, i) => ({ id: String(i), title: "Blocked", href: "/plugins", severity: "urgent" as const })) }];
  expect(pluginNotifications(groups, new Set()).every(row => row.severity === "action")).toBe(true);
  expect(pluginNotifications(groups, new Set(["fixture"])).filter(row => row.severity === "urgent")).toHaveLength(3);
});

it("keeps a ready-for-review or finished batch dismissed across a restart when only the write time changes", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "notification-restart-")); roots.push(root);
  const file = path.join(root, "state.json");
  const original = "2026-11-10T13:00:00.000Z";
  const later = "2026-11-12T09:35:26.000Z";
  const ready = (createdAt: string, version = "state-ready"): Notification => ({
    id: "orch:task-1:pr-created", version, source: "github", severity: "info", title: "PTF-5485", reason: "Ready for review",
    link: "https://github.com/acme/app/pull/1", createdAt, read: false, dismissed: false,
  });
  const finished = (createdAt: string, version = "state-settled"): Notification => ({
    id: "batch:batch-1", version, source: "agent", severity: "info", title: "PTF-5375", reason: "Work batch finished",
    link: "/work?batch=batch-1", createdAt, read: false, dismissed: false,
  });

  const first = [ready(original), finished(original)];
  await updateNotificationState("work", first, first.map(row => row.id), "dismiss", file, Date.parse(original));
  await rememberNotificationEvents("work", applyNotificationState(first, "work", file), file, Date.parse(original));

  // A later server start rewrites the source records with a fresh updatedAt, as if the feed were loaded in a new process.
  const restarted = applyNotificationState([ready(later), finished(later)], "work", file);
  expect(restarted.map(row => row.dismissed)).toEqual([true, true]);
  expect(restarted.map(row => row.createdAt)).toEqual([original, original]);

  await rememberNotificationEvents("work", restarted, file, Date.parse(later));
  const again = applyNotificationState([ready("2026-11-12T09:39:15.000Z"), finished("2026-11-12T09:39:15.000Z")], "work", file);
  expect(again.map(row => ({ dismissed: row.dismissed, createdAt: row.createdAt }))).toEqual([
    { dismissed: true, createdAt: original },
    { dismissed: true, createdAt: original },
  ]);

  const newState = applyNotificationState([ready(later, "state-new-pr")], "work", file);
  expect(newState[0]).toMatchObject({ dismissed: false, createdAt: later });
});

it("does not re-raise a legacy dismissed ready-for-review or batch row after a version-scheme change", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "notification-legacy-")); roots.push(root);
  const file = path.join(root, "state.json");
  const seen = "2026-11-12T08:36:53.813Z";
  const fresh = "2026-11-12T09:35:26.883Z";
  fs.writeFileSync(file, JSON.stringify({
    v: 1,
    profiles: {
      work: {
        "orch:6d554c36-e6c9-4f28-89ee-ef3e8d7a6c6d:pr-created": { dismissed: "old-hash-including-updatedAt", seen },
        "orch:4d6b3c5e-751c-4305-b968-ab280700b086:pr-created": { read: "old-read-hash", dismissed: "old-dismiss-hash", seen },
        "batch:41e2744e-fe2d-42f6-953d-c8716b330585": { read: "old-batch-read", dismissed: "old-batch-dismiss", seen },
      },
    },
  }) + "\n");
  const items: Notification[] = [
    { id: "orch:6d554c36-e6c9-4f28-89ee-ef3e8d7a6c6d:pr-created", version: "state-only-v1", source: "github", severity: "info", title: "PTF-5485", reason: "Ready for review", link: "/work", createdAt: fresh, read: false, dismissed: false },
    { id: "orch:4d6b3c5e-751c-4305-b968-ab280700b086:pr-created", version: "state-only-v1", source: "github", severity: "info", title: "PTF-5371", reason: "Ready for review", link: "/work", createdAt: fresh, read: false, dismissed: false },
    { id: "batch:41e2744e-fe2d-42f6-953d-c8716b330585", version: "state-only-v1", source: "agent", severity: "info", title: "PTF-5375", reason: "Work batch finished", link: "/work", createdAt: fresh, read: false, dismissed: false },
  ];
  const applied = applyNotificationState(items, "work", file);
  expect(applied.map(row => ({ id: row.id, dismissed: row.dismissed, read: row.read, createdAt: row.createdAt }))).toEqual([
    { id: items[0].id, dismissed: true, read: false, createdAt: seen },
    { id: items[1].id, dismissed: true, read: true, createdAt: seen },
    { id: items[2].id, dismissed: true, read: true, createdAt: seen },
  ]);
  await rememberNotificationEvents("work", applied, file, Date.parse(fresh));
  const afterRestart = applyNotificationState(items.map(row => ({ ...row, createdAt: "2026-11-12T09:39:15.831Z", read: false, dismissed: false })), "work", file);
  expect(afterRestart.every(row => row.dismissed && row.createdAt === seen)).toBe(true);
});
