import { expect, it } from "vitest";
import { applyLaunchCheckout, autoLaunchCheckout } from "./launch-options";

const isolated = { mode: "worktree" as const, reason: "isolated worktree because the main checkout isn't available (dirty)", decidedAt: "2026-11-12T00:00:00.000Z" };
const shared = { mode: "checkout" as const, reason: "shared checkout", decidedAt: "2026-11-12T00:00:00.000Z" };

it("keeps a safety worktree even when launch asked for the shared checkout", () => {
  expect(applyLaunchCheckout(isolated, { worktree: false })).toEqual(isolated);
  expect(autoLaunchCheckout(isolated, { worktree: false }).mode).toBe("checkout");
});

it("still honours an explicit worktree request and a free shared checkout", () => {
  expect(applyLaunchCheckout(shared, { worktree: true }).mode).toBe("worktree");
  expect(applyLaunchCheckout(shared, { worktree: false })).toMatchObject({ mode: "checkout" });
  expect(applyLaunchCheckout(shared)).toEqual(shared);
});
