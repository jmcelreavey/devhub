/**
 * A required check can fail on files this change never touched. Compare cited
 * paths to the approved base: if they are identical, the diagnostic pre-exists
 * and is a recorded gap, not a reason to stop for the host.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runGitRepoAsync } from "../git/repo-local";
import { stripAnsi } from "../../../../../packages/shared/git/hook-failure";

/** Paths TypeScript and typical check logs cite, e.g. src/components/tout/tout.spec.tsx:563. */
export function diagnosticPaths(text: string): string[] {
  const found = new Set<string>();
  for (const match of text.matchAll(/(?:^|[[\s`'"()])((?:src|apps|packages|lib|test|tests|__tests__)\/[\w./+-]+\.[cm]?[jt]sx?):(\d+)/g)) {
    found.add(match[1]!);
  }
  return [...found];
}

/**
 * Returns a gap note when every file cited in `text` is unchanged from `base`.
 * Returns null when no paths were cited, a path differs, or git cannot compare.
 */
export async function preexistingCheckGap(cwd: string, base: string, text: string): Promise<string | null> {
  const files = diagnosticPaths(text);
  if (!files.length || !base) return null;
  for (const file of files) {
    const diff = await runGitRepoAsync(cwd, ["diff", "--quiet", base, "--", file]);
    if (diff.status !== 0) return null;
  }
  return `Pre-existing at ${base}: ${files.join(", ")} ${files.length === 1 ? "is" : "are"} unchanged from the approved base, so this diagnostic is not from this change.`;
}

/** Test-environment failures seen on host checks that no task change caused. One retry is allowed. */
export const ENV_FLAKE = /getUIRuntimeHolder is not a function|actImplementation is not a function|\bwrite EINVAL\b|\bEINVAL\b[^\n]*\bwrite\b/;

/** Spec files Jest reported as failing, only when Jest reached its summary. */
export function failingSpecs(output: string): string[] {
  const text = stripAnsi(output);
  if (!/^Test Suites:.*\bfailed\b/m.test(text)) return [];
  return [...new Set([...text.matchAll(/^\s*FAIL\s+(\S+\.[cm]?[jt]sx?)\b/gm)].map((match) => match[1]!))];
}

/** Jest is the script's last step, so nothing after it was skipped when it failed. */
export function endsWithJest(script: string | undefined): boolean {
  const last = script?.split("&&").at(-1) ?? "";
  return /\bjest\b|\bnpm (?:run )?test\b/.test(last);
}

/**
 * Reruns only the failing specs on `base` in a throwaway worktree that borrows this checkout's node_modules.
 * Returns a gap note when every one also fails there. Null when a spec is new, passes on base, or the rerun can't run.
 */
export async function baselineTestGap(cwd: string, base: string, output: string, runTests: (dir: string, specs: string[]) => Promise<string | null>): Promise<string | null> {
  const specs = failingSpecs(output);
  if (!specs.length || !base) return null;
  for (const spec of specs) if ((await runGitRepoAsync(cwd, ["cat-file", "-e", `${base}:${spec}`])).status !== 0) return null;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-baseline-"));
  try {
    if ((await runGitRepoAsync(cwd, ["worktree", "add", "--detach", dir, base])).status !== 0) return null;
    fs.symlinkSync(path.join(cwd, "node_modules"), path.join(dir, "node_modules"));
    const baseOutput = await runTests(dir, specs);
    if (baseOutput === null) return null;
    // The throwaway tree only borrows root node_modules, so a suite can fail to even load there (nested workspaces,
    // generated files). That is the rerun's environment, not a failure the base shares.
    const failedToRun = (text: string) => /Test suite failed to run/.test(stripAnsi(text));
    if (failedToRun(baseOutput) && !failedToRun(output)) return null;
    const failing = new Set(failingSpecs(baseOutput));
    if (!specs.every((spec) => failing.has(spec))) return null;
    return `Pre-existing at ${base}: ${specs.join(", ")} also ${specs.length === 1 ? "fails" : "fail"} on the approved base, so ${specs.length === 1 ? "this failure is" : "these failures are"} not from this change.`;
  } finally {
    fs.rmSync(path.join(dir, "node_modules"), { force: true });
    await runGitRepoAsync(cwd, ["worktree", "remove", "--force", dir]);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
