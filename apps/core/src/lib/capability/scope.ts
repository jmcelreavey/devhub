import path from "node:path";
import type { ResolvedOwnedRepo } from "../../../../../packages/shared/repos/ownership-types";
import type { CapabilitySnapshot } from "../../../../../packages/shared/ui-lib/capability/types";
import { buildSnapshot } from "./aggregate";

/** Match identities, not folder names: another owner's clone can have the same name. */
export function filterSnapshotToOwnedRepos(
  snapshot: CapabilitySnapshot,
  owned: readonly Pick<ResolvedOwnedRepo, "fullName" | "localPath">[],
): CapabilitySnapshot {
  const names = new Set(owned.map((repo) => repo.fullName.toLowerCase()));
  const paths = new Set(owned.flatMap((repo) => repo.localPath ? [path.resolve(repo.localPath)] : []));
  const repos = snapshot.repos.filter((repo) => {
    if (repo.source === "github") return names.has(repo.repoRef.replace(/^github:/, "").toLowerCase());
    return paths.has(path.resolve(repo.repoRef)) ||
      (repo.ownership !== undefined && names.has(repo.ownership.fullName.toLowerCase()));
  });
  return { ...buildSnapshot(repos, snapshot.createdAt), id: snapshot.id };
}
