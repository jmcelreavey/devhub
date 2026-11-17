import { describe, expect, it } from "vitest";
import type { EntityRef } from "../entity-note.ts";
import { dedupeRepoRefs, repoColorIndex, repoIdentity, shortRepoName } from "./repo-chip.ts";

const repo = (id: string, label?: string): EntityRef => ({ kind: "repo", id, label: label ?? id });

describe("shortRepoName / repoIdentity", () => {
  it("collapses owner/name and bare name to the same identity", () => {
    expect(shortRepoName("example/app")).toBe("app");
    expect(shortRepoName("app")).toBe("app");
    expect(repoIdentity("example/app")).toBe("app");
    expect(repoIdentity("APP")).toBe("app");
  });
});

describe("repoColorIndex", () => {
  it("is stable for aliases of the same repo and differs across repos", () => {
    expect(repoColorIndex("example/app")).toBe(repoColorIndex("app"));
    expect(repoColorIndex("app")).toBe(repoColorIndex("APP"));
    expect(repoColorIndex("insider-docs")).not.toBe(repoColorIndex("app"));
  });
});

describe("dedupeRepoRefs", () => {
  it("drops app / owner/app duplicates and keeps a short label", () => {
    const refs = dedupeRepoRefs([
      repo("example/app", "example/app"),
      repo("app", "app"),
    ]);
    expect(refs).toHaveLength(1);
    expect(refs[0]?.id).toBe("example/app");
    expect(refs[0]?.label).toBe("app");
  });

  it("keeps distinct repos and prefers a linked PR's repo first", () => {
    const refs = dedupeRepoRefs(
      [repo("app"), repo("example/insider-docs", "insider-docs")],
      ["example/insider-docs"],
    );
    expect(refs.map((ref) => ref.label)).toEqual(["insider-docs", "app"]);
  });
});
