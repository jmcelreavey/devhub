import { describe, expect, it } from "vitest";
import { readCommitChecks } from "./commit-ci";

describe("complete commit CI", () => {
  it("does not treat an entirely skipped pipeline as executed verification", async () => {
    const result = await readCommitChecks("/repo", "abcdef0", async (url) => url.includes("check-runs")
      ? [{ check_runs: [{ status: "completed", conclusion: "skipped" }, { status: "completed", conclusion: "neutral" }] }]
      : [{ statuses: [] }], { requireSuccessfulCheck: true });
    expect(result).toMatchObject({ state: "pending", available: true });
  });
  it("retains pending EAS legacy contexts when paginated check runs are green", async () => {
    const result = await readCommitChecks("/repo", "abcdef0", async (url) => url.includes("check-runs")
      ? [{ check_runs: [{ status: "completed", conclusion: "success" }] }, { check_runs: [{ status: "completed", conclusion: "success" }] }]
      : [{ statuses: [{ context: "EAS fingerprint", state: "pending" }] }, { statuses: [{ context: "EAS fingerprint", state: "success" }, { context: "EAS repack", state: "pending" }] }]);
    expect(result).toEqual({ state: "pending", counts: { passed: 2, failed: 0, pending: 2 }, available: true });
  });

  it("does not pass partial or malformed API results", async () => {
    for (const status of [undefined, { message: "denied" }, [{ statuses: null }]]) {
      expect(await readCommitChecks("/repo", "abcdef0", async (url) => url.includes("check-runs") ? [{ check_runs: [{ conclusion: "success" }] }] : status)).toMatchObject({ state: "none", available: false });
    }
  });

  it("preserves failure and ignores superseded legacy statuses", async () => {
    expect(await readCommitChecks("/repo", "abcdef0", async (url) => url.includes("check-runs") ? [{ check_runs: [] }] : [{ statuses: [{ context: "EAS", state: "failure" }, { context: "EAS", state: "pending" }] }])).toMatchObject({ state: "failing", counts: { failed: 1, pending: 0 } });
  });

  it("never hides startup failures or unknown legacy states behind green checks", async () => {
    const green = { status: "completed", conclusion: "success" };
    expect(await readCommitChecks("/repo", "abcdef0", async (url) => url.includes("check-runs") ? [{ check_runs: [green, { status: "completed", conclusion: "startup_failure" }] }] : [{ statuses: [] }])).toMatchObject({ state: "failing", available: true });
    expect(await readCommitChecks("/repo", "abcdef0", async (url) => url.includes("check-runs") ? [{ check_runs: [green] }] : [{ statuses: [{ context: "EAS", state: "mystery" }] }])).toMatchObject({ state: "none", available: false });
  });
});
