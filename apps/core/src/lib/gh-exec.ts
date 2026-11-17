import { execExternal, isExecTimeout } from "./exec-external";
import { gitMutationRoot } from "./git/command";
import { withRepoGitMutation } from "./git/mutation-queue";
import { augmentedPathEnv } from "../local/process-env";

export const GH_AUTH_REQUIRED_MESSAGE =
  "GitHub CLI auth is required. Run `gh auth login` in your terminal.";
export const GH_NOT_FOUND_MESSAGE =
  "GitHub CLI (`gh`) was not found in the dashboard server PATH.";

export type GithubCliErrorKind = "auth" | "missing" | "other";

export interface GithubCliErrorInfo {
  kind: GithubCliErrorKind;
  message: string;
  httpStatus: number;
}

/** PATH augmented with common CLI locations so `gh` resolves when the dashboard server has a minimal PATH. */
export function ghEnv(): NodeJS.ProcessEnv {
  return augmentedPathEnv();
}

const defaultMaxBuffer = 20 * 1024 * 1024;

/**
 * `gh`-specific ceiling. A degraded GitHub makes `gh` hang rather than fail,
 * and the 504 mapping below can only fire once the process actually
 * terminates — so this timeout is what makes the stale-cache fallback
 * reachable at all.
 */
const defaultTimeoutMs = Number(process.env.DEVHUB_GH_TIMEOUT_MS ?? 30_000);

/** These gh operations invoke Git in a local checkout. */
function ghGitMutationRoot(args: string[], cwd: string | undefined, env: NodeJS.ProcessEnv): string | null {
  if (args[0] === "pr" && args[1] === "checkout") return gitMutationRoot(["checkout"], cwd, env);
  if (args[0] !== "repo" || args[1] !== "create") return null;
  const writesGit = args.some((arg) => arg === "--remote" || arg.startsWith("--remote=") || arg === "-r" || arg === "--push");
  if (!writesGit) return null;
  const sourceIndex = args.findIndex((arg) => arg === "--source" || arg === "-s" || arg.startsWith("--source="));
  if (sourceIndex < 0) return null;
  const source = args[sourceIndex].startsWith("--source=") ? args[sourceIndex].slice("--source=".length) : args[sourceIndex + 1];
  return source ? gitMutationRoot(["-C", source, "remote", "add"], cwd, env) : null;
}

export async function execGh(
  args: string[],
  opts?: { maxBuffer?: number; cwd?: string; timeoutMs?: number; signal?: AbortSignal; input?: string },
): Promise<{ stdout: string; stderr: string }> {
  const env = ghEnv();
  const run = () => execExternal("gh", args, {
    maxBuffer: opts?.maxBuffer ?? defaultMaxBuffer,
    env,
    cwd: opts?.cwd,
    signal: opts?.signal,
    input: opts?.input,
    timeoutMs: opts?.timeoutMs ?? defaultTimeoutMs,
    label: `gh:${args[0] ?? "?"}`,
  });
  const root = ghGitMutationRoot(args, opts?.cwd, env);
  return root ? withRepoGitMutation(root, run, opts?.signal) : run();
}

export async function execGhJsonLines<T>(args: string[], opts?: Parameters<typeof execGh>[1]): Promise<T[]> {
  const { stdout } = await execGh(args, opts);
  return stdout
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line) as T);
}

/** For commands like `gh search prs --json` that emit one JSON array (not NDJSON). */
export async function execGhJsonArray<T>(args: string[]): Promise<T[]> {
  const { stdout } = await execGh(args);
  const trimmed = stdout.trim();
  if (!trimmed) return [];
  const parsed: unknown = JSON.parse(trimmed);
  return Array.isArray(parsed) ? (parsed as T[]) : [];
}

/** `gh auth status` checks the token online (~0.5s). A signed-in answer is reused briefly; a signed-out one never is, so a fresh `gh auth login` shows at once. */
const GH_AUTH_OK_TTL_MS = 60_000;
let ghAuthOkAt = 0;

export async function isGithubCliAuthenticated(): Promise<boolean> {
  if (Date.now() - ghAuthOkAt < GH_AUTH_OK_TTL_MS) return true;
  try {
    await execGh(["auth", "status", "--hostname", "github.com"]);
    ghAuthOkAt = Date.now();
    return true;
  } catch {
    ghAuthOkAt = 0;
    return false;
  }
}

const GH_TIMED_OUT_INFO: GithubCliErrorInfo = {
  kind: "other",
  message: "GitHub timed out. Try again.",
  httpStatus: 504,
};

export function githubCliErrorInfo(
  err: unknown,
  fallback = "GitHub CLI command failed",
): GithubCliErrorInfo {
  // A process we killed on timeout reports `killed`/`signal` rather than a
  // message worth grepping, so check the structure before matching text.
  if (isExecTimeout(err)) return GH_TIMED_OUT_INFO;
  const message = err instanceof Error ? err.message : String(err);
  const lower = message.toLowerCase();
  if (lower.includes("spawn gh") || lower.includes("enoent")) {
    return { kind: "missing", message: GH_NOT_FOUND_MESSAGE, httpStatus: 500 };
  }
  if (
    lower.includes("authentication") ||
    lower.includes("requires authentication") ||
    lower.includes("http 401") ||
    lower.includes("not logged in")
  ) {
    return { kind: "auth", message: GH_AUTH_REQUIRED_MESSAGE, httpStatus: 401 };
  }
  if (
    lower.includes("http 504") ||
    lower.includes("504 gateway") ||
    lower.includes("gateway timeout") ||
    lower.includes("timed out") ||
    lower.includes("timeout")
  ) {
    return GH_TIMED_OUT_INFO;
  }
  const trimmed = message.trim() || fallback;
  return { kind: "other", message: trimmed, httpStatus: 500 };
}

/** Map a thrown `gh` error to an HTTP status + user-facing message (API routes). */
export function mapGithubCliError(
  err: unknown,
  fallback?: string,
): { status: number; error: string } {
  const info = githubCliErrorInfo(err, fallback);
  return { status: info.httpStatus, error: info.message };
}
