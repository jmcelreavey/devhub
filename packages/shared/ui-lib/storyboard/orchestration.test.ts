import { expect, it } from "vitest";
import { canRestartFinishedAuto, isActiveOrchestration, isOrchestrating } from "./orchestration";

it("treats finished auto as restartable, not as an in-flight run", () => {
  expect(isOrchestrating("ready-for-review")).toBe(true);
  expect(isActiveOrchestration("ready-for-review")).toBe(false);
  expect(isActiveOrchestration("running")).toBe(true);
  expect(canRestartFinishedAuto("ready-for-review")).toBe(true);
  expect(canRestartFinishedAuto("pr-created")).toBe(true);
  expect(canRestartFinishedAuto("stopped")).toBe(true);
  expect(canRestartFinishedAuto("running")).toBe(false);
});
