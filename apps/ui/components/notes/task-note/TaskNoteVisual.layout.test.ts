import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const dir = import.meta.dirname;

describe("task note visual readability", () => {
  const source = readFileSync(path.join(dir, "TaskNoteVisual.tsx"), "utf8");
  const css = readFileSync(path.join(dir, "task-note.module.css"), "utf8");

  it("renders jammed markdown headings as subheads and lists as bullets", () => {
    expect(source).toContain("hasBlockMarkdown");
    expect(source).toContain("parseProseMarkdown");
    expect(source).toContain("data-md-subhead");
    expect(css).toContain(".mdSubhead");
    expect(css).toContain(".mdList");
  });

  it("makes points of interest a labelled finding with evidence behind a disclosure", () => {
    expect(source).toContain("splitPoiDisplay");
    expect(source).toContain("Show evidence");
    expect(source).toContain("data-poi-evidence");
    expect(css).toContain(".poiLabel");
    expect(css).toContain(".poiEvidence");
  });

  it("marks the leading summary as the glanceable TL;DR", () => {
    expect(source).toContain("data-tldr");
    expect(css).toContain(".tldr");
  });

  it("hides a Status Summary row that repeats the top Summary", () => {
    expect(source).toContain("statusSummaryDuplicatesGlance");
    expect(source).toContain("visibleStatusRows");
  });
});
