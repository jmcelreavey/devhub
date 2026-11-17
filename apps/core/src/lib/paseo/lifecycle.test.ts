import { describe, expect, it } from "vitest";
import type { PaseoAgent } from "@getpaseo/client";
import type { AgentRun } from "../agent-runs/store";
import { paseoTurnOutcome } from "./lifecycle";

type Entries = Parameters<typeof paseoTurnOutcome>[2];

const run = { spec: { createdAt: Date.now(), activity: { taskId: "task", action: "implement" } }, status: { messageId: "devhub-run-1" } } as unknown as AgentRun;
const idle = { status: "idle", pendingPermissions: [] } as unknown as PaseoAgent;

function turn(reply: string): Entries {
  return [
    { item: { type: "user_message", text: "Implement it", clientMessageId: "devhub-run-1" } },
    { item: { type: "assistant_message", text: reply, messageId: "m1" } },
  ] as unknown as Entries;
}

describe("paseoTurnOutcome", () => {
  // Shipped regression: Cursor's billing refusal was saved as a completed run, so Auto mode advanced through
  // implement, PR, review and both fix rounds in under two minutes without doing any work.
  it("fails a turn whose whole reply is a provider billing refusal", () => {
    expect(paseoTurnOutcome(run, idle, turn("Add a payment method to continue"))).toMatchObject({ state: "failed", error: "Add a payment method to continue" });
  });

  it("completes real work that mentions billing in its summary", () => {
    const summary = `Implemented the payment method picker. ${"Added validation, tests and the settings link. ".repeat(8)}Add a payment method to continue is now the empty-state copy.`;
    expect(paseoTurnOutcome(run, idle, turn(summary))).toMatchObject({ state: "completed" });
  });
});
