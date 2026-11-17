import { describe, expect, it } from "vitest";
import type { BatchView } from "@shared/ui-lib/storyboard/batches";
import { batchRetryTarget } from "./thread-state";

function batch(overrides: Partial<BatchView> & Pick<BatchView, "state" | "members">): BatchView {
  return {
    version: 1,
    id: "41e2744e-fe2d-42f6-953d-c8716b330585",
    requestId: "req",
    profile: "work",
    revision: 7,
    createdAt: "2026-11-10T00:00:00.000Z",
    updatedAt: "2026-11-10T00:00:00.000Z",
    origin: "http://localhost",
    settings: {} as BatchView["settings"],
    selections: [],
    duplicates: [],
    events: [],
    children: {},
    ...overrides,
  };
}

function member(taskId: string, terminal?: BatchView["members"][number]["terminal"]): BatchView["members"][number] {
  return { taskId, date: "2026-11-10", title: taskId, mode: "implement", notePath: "notes/x", hasPlan: true, dependencies: [], operations: [], gaps: [], terminal };
}

describe("batchRetryTarget", () => {
  it("returns the live batch revision for a non-terminal member, and nothing otherwise", () => {
    const running = batch({ state: "running", members: [member("PTF-5371"), member("PTF-5375", "ready-for-pr")] });
    const paused = batch({ id: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee", revision: 3, state: "paused", members: [member("PTF-5373")] });
    const settled = batch({ state: "settled", members: [member("PTF-9999")] });

    expect(batchRetryTarget({ taskId: "PTF-5371" }, [running, paused, settled])).toEqual({
      batchId: running.id,
      taskId: "PTF-5371",
      revision: 7,
    });
    expect(batchRetryTarget({ taskId: "PTF-5373" }, [running, paused])).toEqual({
      batchId: paused.id,
      taskId: "PTF-5373",
      revision: 3,
    });
    expect(batchRetryTarget({ taskId: "PTF-5375" }, [running])).toBeUndefined();
    expect(batchRetryTarget({ taskId: "PTF-9999" }, [settled])).toBeUndefined();
    expect(batchRetryTarget({ taskId: "PTF-5371" })).toBeUndefined();
  });
});
