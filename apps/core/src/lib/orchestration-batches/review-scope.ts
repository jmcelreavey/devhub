import type { BatchRole } from "../../../../../packages/shared/actions/orchestration-batches";
import { effortOptionsForModel } from "../../../../../packages/shared/ui-lib/ai/effort";
import { runGitRepoAsync } from "../git/repo-local";
import { listPaseoProviders } from "../paseo/providers";

/** Generated lockfiles: their size says nothing about how much there is to review. */
const LOCKFILE = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|Cargo\.lock|go\.sum|poetry\.lock|Pipfile\.lock|uv\.lock|Gemfile\.lock|composer\.lock|Podfile\.lock|gradle\.lockfile|packages\.lock\.json)$/;
const MANIFEST = /(^|\/)(package\.json|go\.mod|Cargo\.toml|pyproject\.toml|requirements[^/]*\.txt|Pipfile|Gemfile|composer\.json|Podfile|build\.gradle(\.kts)?|pom\.xml)$/;
/** Hand-written change a single lighter review pass can cover. */
export const ROUTINE_REVIEW = { lines: 80, files: 10 };
export const LIGHT_REVIEW_EFFORT = "high";
const HEAVY_EFFORTS = new Set(["max", "xhigh"]);

export interface ReviewScope {
  /** Small enough, once lockfiles are excluded, for one review at the lighter effort. */
  routine: boolean;
  /** A dependency manifest or lockfile changed. */
  dependency: boolean;
  lines: number;
  files: number;
}

/** `git diff --numstat` plus untracked paths → the hand-written size of a change. */
export function reviewScopeFromNumstat(numstat: string, untracked: string[]): ReviewScope {
  let lines = 0;
  let files = 0;
  let dependency = false;
  for (const row of numstat.split("\n")) {
    const [added, removed, file] = row.split("\t");
    if (!file?.trim()) continue;
    if (LOCKFILE.test(file)) { dependency = true; continue; }
    if (MANIFEST.test(file)) dependency = true;
    files += 1;
    lines += added === "-" ? 1 : Number(added) + Number(removed);
  }
  // An untracked file has no numstat, so its size is unknown: never let it make a review lighter.
  const unsized = untracked.some((file) => !LOCKFILE.test(file));
  const routine = !unsized && Number.isFinite(lines) && (files > 0 || dependency) && lines <= ROUTINE_REVIEW.lines && files <= ROUTINE_REVIEW.files;
  return { routine, dependency, lines, files };
}

/** Null when git can't describe the artifact; callers then keep the full review. */
export async function readReviewScope(cwd: string, base: string): Promise<ReviewScope | null> {
  const [diff, others] = await Promise.all([
    runGitRepoAsync(cwd, ["diff", "--numstat", "--no-renames", base]),
    runGitRepoAsync(cwd, ["ls-files", "--others", "--exclude-standard"]),
  ]);
  if (diff.status !== 0 || others.status !== 0) return null;
  return reviewScopeFromNumstat(diff.stdout, others.stdout.split("\n").map((line) => line.trim()).filter(Boolean));
}

/** The reviewer role at the lighter effort, or null when the role is already light or its model has no such effort. */
export async function lightReviewRole(role: BatchRole): Promise<BatchRole | null> {
  if (!HEAVY_EFFORTS.has(role.effort)) return null;
  const known = effortOptionsForModel({ provider: role.provider, model: role.model });
  if (known) return known.some((option) => option.id === LIGHT_REVIEW_EFFORT) ? { ...role, effort: LIGHT_REVIEW_EFFORT } : null;
  const provider = (await listPaseoProviders()).find((row) => row.id === role.provider && row.ready);
  if (!provider) return null;
  const options = effortOptionsForModel({ provider: role.provider, model: role.model, thinkingOptions: provider.thinking?.[role.model], availableModels: provider.models });
  return options?.some((option) => option.id === LIGHT_REVIEW_EFFORT) ? { ...role, effort: LIGHT_REVIEW_EFFORT } : null;
}

/**
 * The runtime a batch run must prove. A reviewer the host dispatched at the lighter effort for a routine diff is held
 * to that effort; every other run, and any other requested effort, is held to the saved role.
 */
export function expectedRoleRuntime(role: BatchRole, name: "orchestrator" | "implementer" | "reviewer", requestedEffort: string | undefined): BatchRole {
  return name === "reviewer" && requestedEffort === LIGHT_REVIEW_EFFORT && HEAVY_EFFORTS.has(role.effort) ? { ...role, effort: LIGHT_REVIEW_EFFORT } : role;
}

/** Appended to a routine dependency review: one pass, defects only, advice goes to the human PR reviewer. */
export function routineDependencyReviewNote(scope: ReviewScope): string {
  return `\n\nRoutine dependency change (${scope.lines} hand-written line${scope.lines === 1 ? "" : "s"} in ${scope.files} file${scope.files === 1 ? "" : "s"}, lockfiles excluded). This is one review pass; nothing goes back for another round. Check the version change, compatibility at actual call sites and the existing CI. Fix any concrete defect yourself. Put simplification, scope and style suggestions in the human-readable review under "Notes for the PR reviewer" and leave them out of findings. Use changes-requested only for a concrete defect you could not fix.`;
}
