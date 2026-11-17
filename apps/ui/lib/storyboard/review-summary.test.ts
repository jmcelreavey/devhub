import { describe, expect, it } from "vitest";
import { summariseReview } from "./review-summary";

describe("summariseReview", () => {
  it("leads with the verdict and counts findings the review fixed as resolved", () => {
    const summary = summariseReview([
      "<!-- devhub:block {\"id\":\"a\"} -->",
      "# PTF-1: Document releases",
      "**Verdict:** Pass after fixes — both documentation errors are corrected.",
      "## Review Findings",
      "### Must Fix",
      "None open. These two findings were fixed in `eeb79755`.",
      "**Environment refresh timing — fixed, \\`docs/environments.md:36\\`.**",
      "```markdown",
      "- **Not a finding** inside a quoted block",
      "```",
      "**Release-note coverage — fixed, \\`docs/release-process.md:56\\`.**",
      "### Should Fix",
      "None.",
      "## Verdict",
      "Approve (pass) — a later restatement that must not win.",
    ].join("\n"));
    expect(summary.verdict).toBe("Pass after fixes — both documentation errors are corrected");
    expect(summary.outcome).toBe("pass");
    expect(summary.open).toEqual({ must: 0, should: 0, nice: 0 });
    expect(summary.resolved).toBe(2);
    expect(summary.findings.map((finding) => finding.text)).toEqual([
      "Environment refresh timing — fixed, docs/environments.md:36",
      "Release-note coverage — fixed, docs/release-process.md:56",
    ]);
  });

  it("orders open findings by severity and ignores a finding's indented detail", () => {
    const summary = summariseReview([
      "## Findings",
      "### Nice to have",
      "- Rename `x` for clarity",
      "### Must fix",
      "1. **Token is logged in plain text** — `src/auth.ts:12`",
      "   - indented detail, not a finding",
      "### Should fix",
      "- **F2 · P1 · Missing retry on 429**",
      "## Verdict",
      "Request changes — the token leak blocks merge.",
    ].join("\n"));
    expect(summary.outcome).toBe("changes");
    expect(summary.verdict).toBe("Request changes — the token leak blocks merge");
    expect(summary.open).toEqual({ must: 1, should: 1, nice: 1 });
    expect(summary.findings.map((finding) => [finding.severity, finding.text])).toEqual([
      ["must", "Token is logged in plain text"],
      ["should", "Missing retry on 429"],
      ["nice", "Rename x for clarity"],
    ]);
  });

  it("treats an open must-fix as changes even when the verdict reads as an approval, and handles an unstructured review", () => {
    expect(summariseReview("**Verdict: Approve** with one caveat\n### Must Fix\n- **Drops data on retry**").outcome).toBe("changes");
    const loose = summariseReview("Looks fine overall. I checked the diff and the tests.");
    expect(loose).toEqual({ verdict: undefined, outcome: "look", findings: [], open: { must: 0, should: 0, nice: 0 }, resolved: 0 });
  });
});
