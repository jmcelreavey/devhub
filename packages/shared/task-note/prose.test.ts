import { describe, expect, it } from "vitest";
import { hasBlockMarkdown, inlineNodesToMarkdown, parseProseMarkdown, splitPoiDisplay, statusSummaryDuplicatesGlance } from "./prose.ts";
import type { InlineNode } from "./sections.ts";

describe("parseProseMarkdown", () => {
  it("turns jammed ## headings into subheads and keeps the surrounding sentences", () => {
    const text =
      "Investigation scope and acceptance.## Plan Inspect fetched main, EAS profiles and release workflows. ## Acceptance Distinguish source configuration from actual deployed state.";
    expect(hasBlockMarkdown(text)).toBe(true);
    expect(parseProseMarkdown(text)).toEqual([
      { type: "paragraph", text: "Investigation scope and acceptance." },
      { type: "heading", level: 2, text: "Plan" },
      { type: "paragraph", text: "Inspect fetched main, EAS profiles and release workflows." },
      { type: "heading", level: 2, text: "Acceptance" },
      { type: "paragraph", text: "Distinguish source configuration from actual deployed state." },
    ]);
  });

  it("keeps a short Title-Case heading on one line", () => {
    expect(parseProseMarkdown("## Release Candidate Builds")).toEqual([
      { type: "heading", level: 2, text: "Release Candidate Builds" },
    ]);
  });

  it("keeps markdown lists as list blocks", () => {
    expect(parseProseMarkdown("Pick one:\n- ship the fix\n- leave it")).toEqual([
      { type: "paragraph", text: "Pick one:" },
      { type: "list", items: ["ship the fix", "leave it"] },
    ]);
  });

  it("leaves a plain sentence as a single paragraph and reports no block markdown", () => {
    const text = "The live release setup on main is fine.";
    expect(hasBlockMarkdown(text)).toBe(false);
    expect(parseProseMarkdown(text)).toEqual([{ type: "paragraph", text }]);
  });
});

describe("inlineNodesToMarkdown", () => {
  it("round-trips bold, code and links", () => {
    const nodes: InlineNode[] = [
      { type: "text", text: "See ", styles: {} },
      { type: "text", text: "app#278", styles: { bold: true } },
      { type: "text", text: " at ", styles: {} },
      { type: "link", href: "https://github.com/example/app/pull/278", content: [{ type: "text", text: "the fix" }] },
      { type: "text", text: " in ", styles: {} },
      { type: "text", text: "workflow.yml", styles: { code: true } },
    ];
    expect(inlineNodesToMarkdown(nodes)).toBe(
      "See **app#278** at [the fix](https://github.com/example/app/pull/278) in `workflow.yml`",
    );
  });
});

describe("splitPoiDisplay", () => {
  it("bold-lead + first sentence stay visible; SHA and file:line fall under evidence", () => {
    const text =
      "Conclusion: reject the report for current main source; deployed state is unverified. At f8c1ed8b0a78dfc705be59840367efecf3bbbe1a, eas.json:64–69 binds production builds to production.";
    expect(splitPoiDisplay(text)).toEqual({
      label: "Conclusion",
      summary: "reject the report for current main source; deployed state is unverified.",
      evidence:
        "At f8c1ed8b0a78dfc705be59840367efecf3bbbe1a, eas.json:64–69 binds production builds to production.",
    });
  });

  it("splits on an explicit Evidence: marker even when the finding has no period", () => {
    expect(
      splitPoiDisplay("Related PR: #278 requires a channel, no default. Evidence: commit 1f87d49 on publish-store-update-workflow."),
    ).toEqual({
      label: "Related PR",
      summary: "#278 requires a channel, no default.",
      evidence: "commit 1f87d49 on publish-store-update-workflow.",
    });
  });

  it("caps a wall of refs when there is no sentence break", () => {
    const text =
      "Release evidence: " +
      ".github/workflows/publish-app-store-release.yml:81 invokes release-production-app-store.yml. " +
      "Its iOS/Android jobs select profile production (:82, :91), and submissions use those exact build IDs. " +
      "Candidate jobs select staging (release-candidate-testflight.yml:86, :96).";
    const display = splitPoiDisplay(text);
    expect(display.label).toBe("Release evidence");
    expect(display.summary.length).toBeLessThanOrEqual(220);
    expect(display.summary).toMatch(/publish-app-store-release/);
    expect(display.evidence).toMatch(/Candidate jobs select staging/);
  });

  it("does not treat a URL or file path as a lead label", () => {
    const display = splitPoiDisplay("https://github.com/example/app/pull/262 is open.");
    expect(display.label).toBeUndefined();
    expect(display.summary).toContain("github.com/example/app/pull/262");
    expect(display.evidence).toBeUndefined();
  });
});

describe("statusSummaryDuplicatesGlance", () => {
  const tldr =
    "The live release setup on main is fine, and nothing has actually gone out to staging by mistake. The remaining work is to review and merge PR #278 into unmerged PR #262.";

  it("hides a Status Summary row that repeats the top Summary verbatim", () => {
    expect(statusSummaryDuplicatesGlance(tldr, tldr)).toBe(true);
    expect(statusSummaryDuplicatesGlance(`  ${tldr}  `, tldr.replace(/\s+/g, "  "))).toBe(true);
  });

  it("treats a trimmed copy as redundant", () => {
    expect(statusSummaryDuplicatesGlance(tldr, tldr.slice(0, 80))).toBe(true);
  });

  it("keeps a Status Summary that says something different", () => {
    expect(statusSummaryDuplicatesGlance(tldr, "Implementation finished and the PR is ready for review.")).toBe(false);
    expect(statusSummaryDuplicatesGlance("", tldr)).toBe(false);
  });
});
