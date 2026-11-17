import { expect, it } from "vitest";
import { threadProgress } from "./thread-progress";

it("shows host checks after implementation instead of highlighting Build, and opens the artifact's worker", () => {
  const result = threadProgress({ status: "in-progress", run: null, auto: { phase: "verify", label: "Reviewing", round: 0, maxRounds: 2 }, steps: [{ runId: "implementation", role: "implement", status: "done" }, { runId: "plan", role: "plan", status: "done" }] });
  expect(result.stage).toBe(3);
  expect(result.runIds[1]).toBe("plan");
  expect(result.currentRunId).toBe("implementation");
});
it("opens the latest repair and independent reviewer from batch history rather than an older attempt", () => {
  const card = { status: "needs-you" as const, run: null, steps: [{ runId: "old-review", role: "review", status: "done" }] };
  const result = threadProgress(card, undefined, [{ runId: "plan", phase: "plan" }, { runId: "original", phase: "implement" }, { runId: "fix", phase: "fix" }, { runId: "review", phase: "verify" }]);
  expect(result.runIds[1]).toBe("plan");
  expect(result.runIds[2]).toBe("fix");
  expect(result.runIds[3]).toBe("fix");
  expect(result.runIds[4]).toBe("review");
});

it("stays on Done when an open PR has a passing review, even after a cancelled follow-up leaves the phase on Build", () => {
  const result = threadProgress({
    status: "ready-for-review",
    prUrl: "https://github.com/example/repo/pull/276",
    prState: "open",
    review: { gist: "Verdict: Pass — no changes needed.", notes: "", runId: "review" },
    auto: { phase: "implement", status: "stopped", label: "Implement", round: 1, maxRounds: 2, waiting: { kind: "queued", reason: "Queued: two heavy jobs are already running." } },
    run: null,
    steps: [{ runId: "review", role: "review", status: "done" }, { runId: "implement", role: "implement", status: "done" }],
  });
  expect(result.stage).toBe(6);
});

it("stays on Done for a merged PR with a passing review after a later cancelled run", () => {
  const result = threadProgress({
    status: "ready-for-review",
    prUrl: "https://github.com/example/repo/pull/270",
    prState: "merged",
    review: { gist: "Verdict: Pass — no unresolved findings.", notes: "", runId: "review" },
    auto: { phase: "implement", status: "stopped", label: "Implement", round: 0, maxRounds: 2 },
    run: null,
    steps: [{ runId: "discuss", role: "discuss", status: "done" }, { runId: "review", role: "review", status: "done" }],
  });
  expect(result.stage).toBe(6);
});

it("stays on Done for a closed PR that is still ready for review with an approving verdict", () => {
  const result = threadProgress({
    status: "ready-for-review",
    prUrl: "https://github.com/example/repo/pull/268",
    prState: "closed",
    review: { gist: "Verdict: Approve — no must-fix findings.", notes: "", runId: "review" },
    auto: { phase: "implement", status: "stopped", label: "Implement", round: 0, maxRounds: 2 },
    run: null,
    steps: [{ runId: "discuss", role: "discuss", status: "done" }, { runId: "review", role: "review", status: "done" }],
  });
  expect(result.stage).toBe(6);
});

it("keeps Build when implementation is in progress and there is no PR", () => {
  const result = threadProgress({
    status: "in-progress",
    auto: { phase: "implement", label: "Implement", round: 0, maxRounds: 2 },
    run: null,
    steps: [{ runId: "implement", role: "implement", status: "running" }, { runId: "plan", role: "plan", status: "done" }],
  });
  expect(result.stage).toBe(2);
});

it("does not treat an open PR as Done when the review requested changes", () => {
  const result = threadProgress({
    status: "in-progress",
    prUrl: "https://github.com/example/repo/pull/1",
    prState: "open",
    review: { gist: "Verdict: Changes requested — must-fix 2 items.", notes: "", runId: "review" },
    auto: { phase: "fix", status: "needs-you", label: "Fixing", round: 1, maxRounds: 2 },
    run: null,
    steps: [
      { runId: "review", role: "review", status: "done", label: "Review" },
      { runId: "pr", role: "implement", status: "done", label: "Open PR" },
    ],
  });
  expect(result.stage).toBe(5);
});

it("sits at Plan for a plan-only investigation with no code changes and no PR", () => {
  // Snapshot of PTF-5510 before the follow-up run that opened work on an existing PR.
  const result = threadProgress({
    status: "ready-for-review",
    taskDone: false,
    auto: { phase: "ready", status: "ready-for-review", label: "Ready for review", round: 0, maxRounds: 2, qaSkipped: "No code changed" },
    run: null,
    steps: [{ runId: "implement", role: "implement", status: "done", label: "Implement" }],
  });
  expect(result.stage).toBe(1);
});

it("sits at Plan when auto finished a plan-only investigation with QA skipped", () => {
  const result = threadProgress({
    status: "ready-for-review",
    auto: { phase: "ready", status: "ready-for-review", label: "Ready for review", round: 0, maxRounds: 2, qaSkipped: "Plan-only: code and runtime QA are outside this investigation." },
    run: null,
    steps: [{ runId: "plan", role: "plan", status: "done" }],
  });
  expect(result.stage).toBe(1);
});

it("shows a new in-flight implement run over a Done high-water mark", () => {
  const result = threadProgress({
    status: "ready-for-review",
    prUrl: "https://github.com/example/repo/pull/276",
    prState: "open",
    review: { gist: "Verdict: Pass — no changes needed.", notes: "", runId: "review" },
    auto: { phase: "implement", status: "running", label: "Implement", round: 0, maxRounds: 2 },
    run: null,
    steps: [
      { runId: "new-implement", role: "implement", status: "running", label: "Implement" },
      { runId: "review", role: "review", status: "done" },
      { runId: "implement", role: "implement", status: "done" },
    ],
  });
  expect(result.stage).toBe(2);
});

