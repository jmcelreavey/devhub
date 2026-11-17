import { describe, expect, it } from "vitest";
import { humanizeInternalStatus, isWorkerPoolWait, threadReason } from "./thread-status";

describe("threadReason", () => {
  const reason = (status: string) => threadReason("needs-you", { status, action: { kind: "review", label: "Open review", href: "/x" }, needsYou: true });

  it("keeps the verdict and drops the ticket, title and markdown link the row already shows", () => {
    expect(reason("PTF-5496: Document app releases [insider-docs708](https://github.com/acme/insider-docs/pull/708) Verdict: Pass after fixes — both errors are corrected")).toBe("Pass after fixes — both errors are corrected");
  });

  it("flattens links and trims what a length cut left behind when there is no verdict", () => {
    expect(reason("Keep plans in order [acme/app276](https://github.com/acme/app/pull/276) checks outstanding. - Jira: [PT")).toBe("Keep plans in order acme/app276 checks outstanding.");
  });

  it("falls back to the next step when the status is empty", () => {
    expect(reason("")).toBe("Open review.");
  });
});

describe("humanizeInternalStatus", () => {
  it("rewrites the shared heavy-job pool message", () => {
    const raw = "Couldn't start the review. The shared heavy-job pool is full. Wait for an owned job to finish.";
    expect(isWorkerPoolWait(raw)).toBe(true);
    expect(humanizeInternalStatus(raw)).toBe("Couldn't start the review — waiting for a free worker.");
    expect(humanizeInternalStatus("The shared heavy-job pool is full. Wait for an owned job to finish.")).toBe("Waiting for a free worker.");
    expect(humanizeInternalStatus("Couldn't start the review: The shared heavy-job pool is full.")).toBe("Couldn't start the review — waiting for a free worker.");
    expect(isWorkerPoolWait("Plan ready for approval")).toBe(false);
    expect(humanizeInternalStatus("Plan ready for approval")).toBe("Plan ready for approval");
  });
});
