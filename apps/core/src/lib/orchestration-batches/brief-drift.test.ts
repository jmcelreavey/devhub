import { expect, it } from "vitest";
import type { SourceContextView } from "../../../../../packages/shared/tasks/source-context";
import { batchBriefDrift } from "./brief-drift";

it("acknowledges only completed owned planning against the same source and outside-plan brief", () => {
  const member = { sourceRevision: "jira", briefRevision: "before-plan", planInput: { sourceRevision: "jira", briefRevision: "before-plan", outsidePlan: "scope" } };
  const source: SourceContextView = {
    snapshot: { version: 1, revision: "jira", refreshedAt: "2026-11-10T11:00:00.000Z", source: { key: "PTF-5371", summary: "Spacing", description: "Scoped input", updated: null, parent: null, links: [], comments: [], commentTotal: 0, truncated: false } },
    briefRevision: "after-plan", stale: true,
  };
  const identity = { revision: "after-plan", outsidePlan: "scope" };
  expect(batchBriefDrift(member, source, identity, true)).toBe("plan-owned");
  expect(batchBriefDrift(member, source, { ...identity, revision: member.briefRevision }, true)).toBe("unchanged");
  expect(batchBriefDrift(member, source, { ...identity, outsidePlan: "edited-user-notes" }, true)).toBe("external");
  expect(batchBriefDrift({ ...member, planInput: undefined }, source, identity, true)).toBe("external");
  expect(batchBriefDrift(member, source, identity, false)).toBe("external");
  expect(batchBriefDrift({ ...member, briefRevision: "another-brief" }, source, identity, true)).toBe("external");
  expect(batchBriefDrift({ ...member, sourceRevision: "another-source" }, source, identity, true)).toBe("external");
  expect(batchBriefDrift(member, { ...source, snapshot: { ...source.snapshot!, source: { ...source.snapshot!.source, truncated: true } } }, identity, true)).toBe("external");
  expect(batchBriefDrift(member, { ...source, snapshot: { ...source.snapshot!, source: { ...source.snapshot!.source, commentTotal: 1 } } }, identity, true)).toBe("external");
});
