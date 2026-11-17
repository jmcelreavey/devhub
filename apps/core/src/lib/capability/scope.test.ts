import path from "node:path";
import { describe, expect, it } from "vitest";
import type { RepoScan } from "../../../../../packages/shared/ui-lib/capability/types";
import { buildSnapshot } from "./aggregate";
import { diffSnapshots } from "./diff";
import { filterSnapshotToOwnedRepos } from "./scope";

const owned = [
  { fullName: "example/api-gateway", localPath: "/repos/api-gateway" },
  { fullName: "example/app", localPath: null },
];

function scan(repoRef: string, ids: string[]): RepoScan {
  const now = new Date().toISOString();
  return {
    repoName: path.basename(repoRef),
    repoRef,
    source: repoRef.startsWith("github:") ? "github" : "local",
    sha: null,
    depth: "full",
    scannedAt: now,
    signals: ids.map((id) => ({ id, label: id, kind: "technology", area: "runtime", evidence: ["package.json"], count: 2, confidence: 1 })),
    lastTouchedByMe: Object.fromEntries(ids.map((id) => [id, now])),
  };
}

describe("owned capability radar", () => {
  it("matches clone paths and full GitHub names without admitting same-named repos", () => {
    const snapshot = buildSnapshot([
      scan("/repos/api-gateway/", ["typescript"]),
      scan("/other/api-gateway", ["unrelated"]),
      scan("github:EXAMPLE/app", ["react"]),
      scan("github:someone-else/app", ["unrelated"]),
    ]);

    const scoped = filterSnapshotToOwnedRepos(snapshot, owned);

    expect(scoped).toMatchObject({ id: snapshot.id, createdAt: snapshot.createdAt, repoCount: 2, source: { local: 1, github: 1 } });
    expect(Object.keys(scoped.signals)).toEqual(["typescript", "react"]);
    expect(scoped.signals.typescript.count).toBe(2);
    expect(snapshot.repoCount).toBe(4);
  });

  it("compares the same ownership scope on both sides so other repos cannot create changes", () => {
    const ownedRepo = scan("/repos/api-gateway", ["typescript"]);
    const previous = buildSnapshot([ownedRepo, scan("/repos/unowned", ["typescript"])], "2026-11-01T10:00:00Z");
    const latest = buildSnapshot([ownedRepo, scan("/repos/unowned", ["typescript", "noise"]), scan("/repos/worktree", ["typescript"])], "2026-11-02T10:00:00Z");

    const diff = diffSnapshots(filterSnapshotToOwnedRepos(latest, owned), filterSnapshotToOwnedRepos(previous, owned));

    expect(diff).toMatchObject({ added: [], spread: [], removed: [], drift: [] });
    expect(diffSnapshots(latest, previous).added.map((entry) => entry.id)).toEqual(["noise"]);
  });

  it("keeps an empty ownership list empty", () => {
    const scoped = filterSnapshotToOwnedRepos(buildSnapshot([scan("/repos/api-gateway", ["typescript"])]), []);
    expect(scoped).toMatchObject({ repoCount: 0, repos: [], signals: {}, source: { local: 0, github: 0 } });
  });

  it("does not report removal when a repo is missing, replaced or only partly scanned", () => {
    const previousRepo = scan("/repos/api-gateway", ["typescript"]);
    const previous = buildSnapshot([previousRepo], "2026-11-01T10:00:00Z");
    const emptyScan = scan(previousRepo.repoRef, []);
    const incompleteScans: RepoScan[][] = [
      [],
      [scan("/other/api-gateway", [])],
      [{ ...emptyScan, depth: "tree" }],
      [{ ...emptyScan, depth: "skipped" }],
      [{ ...emptyScan, depth: "cached", sha: "different-head" }],
    ];

    for (const scans of incompleteScans) {
      expect(diffSnapshots(buildSnapshot(scans), previous).removed).toEqual([]);
    }
    const diff = diffSnapshots(buildSnapshot([emptyScan]), previous);
    expect(diff.removed).toMatchObject([{ id: "typescript", evidence: ["api-gateway: package.json"] }]);
  });
});
