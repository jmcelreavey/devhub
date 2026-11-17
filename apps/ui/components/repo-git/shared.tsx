"use client";

import type { ReactNode } from "react";
import {
  parseHookFailurePayload,
  type GitHookFailurePayload,
} from "@shared/git/hook-failure";
import type { CheckoutConflictPayload, StashConflictPayload } from "@shared/repos/types";

/* ─── Shared types ─── */

export type RepoGitTabId =
  | "changes"
  | "branches"
  | "stash"
  | "history"
  | "conflicts"
  | "blame"
  | "worktrees"
  | "reflog";

export interface StatusFile {
  path: string;
  status: string;
  indexStatus: string;
  worktreeStatus: string;
  staged: boolean;
  unstaged: boolean;
  untracked: boolean;
  /** Untracked directory rows only: how many files staging it adds. */
  fileCount?: number;
}

export interface StatusPayload {
  currentBranch: string;
  upstream?: string | null;
  ahead?: number;
  behind?: number;
  /** Changes when a ref moves (commit, checkout, fetch); see the status route. */
  refsStamp?: number;
  files: StatusFile[];
  staged: StatusFile[];
  unstaged: StatusFile[];
  conflictCount: number;
  /** DevHub repo only: dirty personal-content files (notes / tasks / docs / diagrams)
   * hidden from Changes — they sync via the top-bar content-sync button. */
  contentSyncCount?: number;
  clean: boolean;
}

export interface BranchInfo {
  name: string;
  current: boolean;
  /** Tracking branch (`origin/foo`), or null when this branch was never pushed. */
  upstream?: string | null;
  shortHash?: string;
  /** Commits ahead of the branch's own upstream (from `%(upstream:track)`). */
  ahead?: number;
  /** Commits behind the branch's upstream. */
  behind?: number;
  /** The upstream ref no longer exists on the remote. */
  upstreamGone?: boolean;
  /**
   * Set when every ahead-commit already exists on this other remote ref —
   * the ↑N is informational ("pushed via …"), not pending work.
   */
  pushedElsewhereRef?: string;
  /** Checked out in another linked worktree; checkout here will be refused. */
  worktreePath?: string;
  /** Days since the last commit, only when ≥ 30 (zombie dimming). */
  staleDays?: number;
}

export interface RemoteBranchInfo {
  name: string;
  remote: string;
  localName: string;
  shortHash: string;
  trackedLocalName: string | null;
}

export interface BranchesPayload {
  branches: BranchInfo[];
  remoteBranches: RemoteBranchInfo[];
  currentBranch: string;
  upstream: string | null;
  ahead: number;
  behind: number;
  stashCount: number;
  hasChanges: boolean;
  unpushedCommits: { hash: string; shortHash: string; subject: string; files: string[] }[];
  mainBranch: string | null;
  aheadMain: number;
  behindMain: number;
  /** https base for the origin remote, for "Open on GitHub". Null when unparseable. */
  remoteWebUrl?: string | null;
  remotes?: { name: string; fetchUrl: string; pushUrl: string }[];
  /** Newest-first, capped at 30 — the rail shows recent tags, not the full dump. */
  tags?: string[];
  /** When the repo last fetched (FETCH_HEAD mtime). Arrows are only as fresh as this. */
  lastFetchAt?: string | null;
}

export type CommitMode = "commit-and-push" | "commit-only";

/* ─── Panel props shared by every tab ─── */

/**
 * What a mutation touched. "index" is staging and unstaging: the file lists
 * change but no ref does, so branches, history and the repo list are left alone.
 */
export type GitMutationScope = "index";

export interface GitPanelHandlers {
  onMutate: (scope?: GitMutationScope) => void;
  onConflict: (c: StashConflictPayload) => Promise<void>;
  onHookFailure: (f: GitHookFailurePayload) => void;
  /** 409 index_lock from the API; omit to fall back to a toast. */
  onIndexLock?: (message: string) => void;
}

/* ─── API helpers ─── */

/** Build a repo-scoped API url: repoApi("web", "/git/status"). */
export function repoApi(repoName: string, suffix: string): string {
  return `/api/repos/${encodeURIComponent(repoName)}${suffix}`;
}

export function errorMessageFromBody(body: string, status: number): string {
  try {
    const json = JSON.parse(body) as { error?: string };
    if (json.error) return json.error;
  } catch {
    // fall through
  }
  return body || `HTTP ${status}`;
}

export async function readError(res: Response): Promise<string> {
  const text = await res.text().catch(() => "");
  return errorMessageFromBody(text, res.status);
}

export function parseStashConflict(body: string): StashConflictPayload | null {
  try {
    const json = JSON.parse(body) as Partial<StashConflictPayload>;
    if (json.code !== "stash_conflict") return null;
    return {
      code: "stash_conflict",
      action:
        json.action === "stash-apply"
          ? "stash-apply"
          : json.action === "sync-main"
            ? "sync-main"
          : json.action === "merge-branch"
            ? "merge-branch"
            : json.action === "cherry-pick"
              ? "cherry-pick"
              : json.action === "revert"
                ? "revert"
                : json.action === "pull-rebase"
                  ? "pull-rebase"
                  : json.action === "pull-merge"
                    ? "pull-merge"
                    : json.action === "rebase"
                      ? "rebase"
                      : "checkout",
      branch: typeof json.branch === "string" ? json.branch : undefined,
      switched: Boolean(json.switched),
      conflictFiles: Array.isArray(json.conflictFiles)
        ? json.conflictFiles.filter((f): f is string => typeof f === "string")
        : [],
      error: typeof json.error === "string" ? json.error : "Stash apply left conflicts",
      syncTarget: typeof json.syncTarget === "string" ? json.syncTarget : undefined,
      stashed: Boolean(json.stashed),
    };
  } catch {
    return null;
  }
}

export function parseCheckoutConflict(body: string): CheckoutConflictPayload | null {
  try {
    const json = JSON.parse(body) as Partial<CheckoutConflictPayload>;
    if (json.code !== "checkout_would_conflict" || typeof json.branch !== "string") return null;
    return {
      code: "checkout_would_conflict",
      branch: json.branch,
      error: typeof json.error === "string" ? json.error : "Local changes block checkout",
      canMerge: json.canMerge !== false,
    };
  } catch {
    return null;
  }
}

/**
 * Every branch switch auto-stashes: stash → switch → re-apply (staged stays
 * staged), the way GitKraken does it. The server only stashes when the tree is
 * actually dirty, so a clean switch is still a plain checkout. The old flow
 * tried a bare checkout first and stopped on a two-option dialog whenever Git
 * refused — an interruption for what is nearly always "keep my work".
 * A re-apply that conflicts comes back as a stash conflict, as before.
 */
export const CHECKOUT_AUTOSTASH = { strategy: "stash" } as const;

export function switchedToast(branch: string, stashed: boolean): string {
  return stashed ? `Switched to ${branch} — your changes came with you` : `Switched to ${branch}`;
}

/**
 * Bumped whenever a mutation finishes. A read that started before it may hold
 * pre-mutation state, so reads only share a request within one epoch.
 */
let gitEpoch = 0;
const inflightReads = new Map<string, Promise<unknown>>();

/** Call after a git mutation made outside {@link postGitAction}. */
export function markGitMutation(): void {
  gitEpoch += 1;
}

/**
 * GET a git API payload; throws a user-facing Error on failure.
 *
 * Identical reads in flight share one request. A single commit used to make
 * the workspace, the panel and the graph each fetch status and branches for
 * themselves: three round trips for one answer.
 */
export function fetchGitJson<T>(url: string): Promise<T> {
  const key = `${gitEpoch}:${url}`;
  const pending = inflightReads.get(key);
  if (pending) return pending as Promise<T>;
  const read = async () => {
    const res = await fetch(url);
    if (!res.ok) throw new Error(await readError(res));
    return (await res.json()) as T;
  };
  const request = SLOW_READ.test(url) ? slowLane(read) : fastLane(read);
  inflightReads.set(key, request);
  const forget = () => {
    if (inflightReads.get(key) === request) inflightReads.delete(key);
  };
  request.then(forget, forget);
  return request;
}

/**
 * Reads that go to GitHub or walk the whole history: pull requests, CI,
 * contributors, coupling. They take seconds and nothing waits on them to
 * draw, yet a browser gives a host six connections, and five of these in
 * flight left status and the log (tens of milliseconds each) queueing for up
 * to nine seconds. So: one at a time, newest first, and only while no
 * fast read is in flight.
 */
const SLOW_READ = /\/git\/(?:branch-prs?|ci|people|coupling|commit-context)(?:\?|$)/;
let fastInFlight = 0;
let slowRunning = false;
const slowQueue: (() => void)[] = [];

function pumpSlowLane(): void {
  if (slowRunning || fastInFlight > 0) return;
  const next = slowQueue.pop();
  if (!next) return;
  slowRunning = true;
  next();
}

function fastLane<T>(read: () => Promise<T>): Promise<T> {
  fastInFlight += 1;
  const request = read();
  const done = () => {
    fastInFlight -= 1;
    // Give a follow-up fast read (the diff after status) the first go.
    if (fastInFlight === 0) window.setTimeout(pumpSlowLane, 120);
  };
  request.then(done, done);
  return request;
}

function slowLane<T>(read: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    slowQueue.push(() => {
      const done = () => {
        slowRunning = false;
        pumpSlowLane();
      };
      read().then(resolve, reject).then(done, done);
    });
    window.setTimeout(pumpSlowLane, 0);
  });
}

/**
 * Last status seen per repository. Opening Changes shows this at once and
 * refreshes behind it, instead of a skeleton for every tab switch.
 */
const lastStatus = new Map<string, StatusPayload>();

export function recallStatus(repoName: string): StatusPayload | null {
  return lastStatus.get(repoName) ?? null;
}

/** Read a repository's status and remember it for the next open. */
export async function fetchRepoStatus(repoName: string): Promise<StatusPayload> {
  const status = await fetchGitJson<StatusPayload>(repoApi(repoName, "/git/status"));
  lastStatus.set(repoName, status);
  return status;
}

/** Changes when history could have moved, so callers know to reload branches and the graph. */
export function statusRefsFingerprint(status: StatusPayload): string {
  return `${status.refsStamp ?? 0}:${status.currentBranch}:${status.ahead ?? 0}:${status.behind ?? 0}`;
}

export type GitActionFailure =
  | { kind: "conflict"; conflict: StashConflictPayload }
  | { kind: "checkout-conflict"; conflict: CheckoutConflictPayload; message: string }
  | { kind: "hook"; hook: GitHookFailurePayload }
  | { kind: "index-lock"; message: string }
  | { kind: "error"; message: string; status: number };

export type GitActionResult<T> = { ok: true; json: T } | ({ ok: false } & GitActionFailure);

/** Human-readable message for every failure shape (never throw a raw `kind`). */
export function gitFailureMessage(failure: GitActionFailure): string {
  switch (failure.kind) {
    case "error":
      return failure.message;
    case "index-lock":
      return failure.message;
    case "checkout-conflict":
      return failure.message;
    case "conflict":
      return failure.conflict.error;
    case "hook":
      return failure.hook.summary ?? "Git hook failed.";
  }
}

/**
 * POST a git mutation and classify the three failure shapes the API can
 * return — stash conflicts (409), hook failures (422), and plain errors —
 * so panels don't each re-implement the parse chain.
 */
/** Classify a buffered response body into the shared failure shapes. */
function classifyGitResponse<T>(status: number, text: string): GitActionResult<T> {
  if (status === 409) {
    const conflict = parseStashConflict(text);
    if (conflict) return { ok: false, kind: "conflict", conflict };
    try {
      const payload = JSON.parse(text) as { code?: unknown; error?: unknown };
      if (payload?.code === "index_lock") {
        return {
          ok: false,
          kind: "index-lock",
          message: typeof payload.error === "string" ? payload.error : "Git index is locked.",
        };
      }
    } catch {
      // not JSON — fall through to the generic classifier
    }
    const checkoutConflict = parseCheckoutConflict(text);
    if (checkoutConflict) {
      return {
        ok: false,
        kind: "checkout-conflict",
        conflict: checkoutConflict,
        message: checkoutConflict.error,
      };
    }
  }
  const hook = parseHookFailurePayload(text);
  if (hook) return { ok: false, kind: "hook", hook };
  return { ok: false, kind: "error", message: errorMessageFromBody(text, status), status };
}

interface NdjsonDoneFrame {
  http: number;
  body: unknown;
}

/** Read an NDJSON response: progress frames out via onProgress, done frame returned. */
async function readNdjsonStream(
  body: ReadableStream<Uint8Array>,
  onProgress?: (line: string, elapsedMs: number) => void,
): Promise<NdjsonDoneFrame | null> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let doneFrame: NdjsonDoneFrame | null = null;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let index: number;
    while ((index = buffer.indexOf("\n")) >= 0) {
      const raw = buffer.slice(0, index);
      buffer = buffer.slice(index + 1);
      const trimmed = raw.trim();
      if (!trimmed) continue;
      try {
        const frame = JSON.parse(trimmed) as {
          type?: string;
          line?: unknown;
          elapsedMs?: unknown;
          http?: unknown;
          body?: unknown;
        };
        if (frame.type === "progress" && typeof frame.line === "string") {
          onProgress?.(frame.line, typeof frame.elapsedMs === "number" ? frame.elapsedMs : 0);
        } else if (frame.type === "done") {
          doneFrame = { http: typeof frame.http === "number" ? frame.http : 200, body: frame.body };
        }
      } catch {
        // Partial or malformed line — keep going; the done frame is what matters.
      }
    }
  }
  return doneFrame;
}

/**
 * POST a git mutation and classify the failure shapes the API returns — stash
 * conflicts (409), hook failures (422), plain errors — so panels don't each
 * re-implement the parse chain. Pass `stream: true` to receive NDJSON progress
 * frames for actions that support them (push, pull, fetch…); without it the
 * server buffers the whole response exactly as before.
 */
export async function postGitAction<T = Record<string, unknown>>(
  url: string,
  body: Record<string, unknown>,
  opts?: {
    signal?: AbortSignal;
    stream?: boolean;
    onProgress?: (line: string, elapsedMs: number) => void;
  },
): Promise<GitActionResult<T>> {
  try {
    return await postGitActionInner<T>(url, body, opts);
  } finally {
    markGitMutation();
  }
}

async function postGitActionInner<T = Record<string, unknown>>(
  url: string,
  body: Record<string, unknown>,
  opts?: {
    signal?: AbortSignal;
    stream?: boolean;
    onProgress?: (line: string, elapsedMs: number) => void;
  },
): Promise<GitActionResult<T>> {
  const stream = opts?.stream === true;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(stream ? { Accept: "application/x-ndjson" } : {}),
    },
    body: JSON.stringify(body),
    signal: opts?.signal,
  });
  const contentType = res.headers.get("content-type") ?? "";
  if (stream && contentType.includes("application/x-ndjson") && res.body) {
    const done = await readNdjsonStream(res.body, opts?.onProgress);
    if (!done) {
      return {
        ok: false,
        kind: "error",
        message: "The server closed the progress stream before the operation finished.",
        status: 0,
      };
    }
    if (done.http < 400) {
      return { ok: true, json: (done.body ?? {}) as T };
    }
    return classifyGitResponse<T>(
      done.http,
      typeof done.body === "string" ? done.body : JSON.stringify(done.body ?? {}),
    );
  }
  if (res.ok) {
    const json = (await res.json().catch(() => ({}))) as T;
    return { ok: true, json };
  }
  const text = await res.text().catch(() => "");
  return classifyGitResponse<T>(res.status, text);
}

/* ─── Local preferences ─── */

const FULLSCREEN_PREF_KEY = "devhub.repo-git.fullscreen";
const COMMIT_MODE_PREF_KEY = "devhub.repo-git.commit-mode";

/** Full screen unless the user explicitly chose the smaller dialog (`"0"`). */
export function readFullscreenPref(): boolean {
  try {
    return window.localStorage.getItem(FULLSCREEN_PREF_KEY) !== "0";
  } catch {
    return true;
  }
}

export function writeFullscreenPref(next: boolean) {
  try {
    window.localStorage.setItem(FULLSCREEN_PREF_KEY, next ? "1" : "0");
  } catch {
    // private mode / blocked storage — preference is best-effort
  }
}

export function readCommitModePref(): CommitMode {
  try {
    return window.localStorage.getItem(COMMIT_MODE_PREF_KEY) === "commit-only"
      ? "commit-only"
      : "commit-and-push";
  } catch {
    return "commit-and-push";
  }
}

export function writeCommitModePref(next: CommitMode) {
  try {
    window.localStorage.setItem(COMMIT_MODE_PREF_KEY, next);
  } catch {
    // private mode / blocked storage — preference is best-effort
  }
}

/* ─── Tiny shared UI ─── */

export function IconBtn({
  children,
  label,
  onClick,
  disabled,
  danger,
  title,
}: {
  children: ReactNode;
  label: string;
  onClick: () => void;
  disabled?: boolean;
  danger?: boolean;
  /** Longer explanation; defaults to the aria-label. */
  title?: string;
}) {
  return (
    <button
      type="button"
      className="btn btn-ghost repo-git-icon-btn"
      data-danger={danger || undefined}
      aria-label={label}
      title={title ?? label}
      disabled={disabled}
      onClick={onClick}
    >
      {children}
    </button>
  );
}
