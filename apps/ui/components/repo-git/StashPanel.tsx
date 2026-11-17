"use client";

import { useConfirm,usePrompt } from "@/components/shell/ConfirmDialog";
import { SkeletonRows } from "@/components/ui/SkeletonRows";
import { launchAgentJob } from "@/lib/agent/job";
import { useStoredFraction } from "@/lib/hooks/use-stored-state";
import { useToast } from "@/lib/hooks/use-toast";
import type { DiffLine } from "../../../../packages/shared/ui-lib/repos/git-parsers";
import { agentStashMessagePrompt } from "@/lib/terminal-launch";
import { Download,Trash2 } from "lucide-react";
import { useCallback,useEffect,useState } from "react";
import { DiffMaximizeModal } from "./DiffMaximizeModal";
import { DIFF_CONTEXT_LINES,DiffToolbar,useDiffViewMode,type DiffContextMode } from "./DiffToolbar";
import { GitDiffView } from "./GitDiffView";
import { RepoSplit } from "./SplitResize";
import {
fetchGitJson,
gitFailureMessage,
IconBtn,
postGitAction,
readError,
repoApi,
type GitPanelHandlers,
} from "./shared";

interface StashEntry {
  ref: string;
  index: number;
  branch: string | null;
  message: string;
  detail: string;
}

export function StashPanel({
  repoName,
  repoPath,
  onMutate,
  onConflict,
}: Pick<GitPanelHandlers, "onMutate" | "onConflict"> & {
  repoName: string;
  repoPath: string;
}) {
  const toast = useToast();
  const confirm = useConfirm();
  const prompt = usePrompt();
  const [stashes, setStashes] = useState<StashEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<string | null>(null);
  const [diffLines, setDiffLines] = useState<DiffLine[]>([]);
  const [diffLoading, setDiffLoading] = useState(false);
  const [acting, setActing] = useState<string | null>(null);
  const [contextMode, setContextMode] = useState<DiffContextMode>("default");
  const [diffView, setDiffView] = useDiffViewMode();
  const [listFr, setListFr] = useStoredFraction("devhub:repo-git:stash-list-fr", 0.42);
  const [diffMaximized, setDiffMaximized] = useState(false);
  const closeMaximized = useCallback(() => setDiffMaximized(false), []);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const json = await fetchGitJson<{ stashes: StashEntry[] }>(repoApi(repoName, "/git/stash"));
      const next = json.stashes ?? [];
      setStashes(next);
      setSelected((prev) => {
        if (prev && next.some((s) => s.ref === prev)) return prev;
        return next[0]?.ref ?? null;
      });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Stash list failed");
    } finally {
      setLoading(false);
    }
  }, [repoName, toast]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (!selected) {
      setDiffLines([]);
      return;
    }
    let cancelled = false;
    setDiffLines([]);
    setDiffLoading(true);
    void (async () => {
      try {
        const qs = new URLSearchParams({ stash: selected });
        if (contextMode === "full") qs.set("full", "1");
        else qs.set("context", String(DIFF_CONTEXT_LINES[contextMode]));
        const json = await fetchGitJson<{ lines: DiffLine[] }>(
          repoApi(repoName, `/git/diff?${qs}`),
        );
        if (!cancelled) setDiffLines(json.lines ?? []);
      } catch (err) {
        if (!cancelled) {
          setDiffLines([]);
          toast.error(err instanceof Error ? err.message : "Stash show failed");
        }
      } finally {
        if (!cancelled) setDiffLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [selected, repoName, toast, contextMode]);

  async function act(action: string, ref?: string, message?: string) {
    if ((action === "drop" || action === "pop") && ref) {
      const dropping = action === "drop";
      const ok = await confirm({
        title: dropping ? `Drop ${ref}?` : `Pop ${ref}?`,
        message: dropping
          ? "git stash drop. Permanently removes the stash entry without applying it."
          : "git stash pop. Applies the stash, then deletes the stash entry. Conflicts open in the Conflicts tab.",
        confirmLabel: dropping ? "Drop" : "Pop",
        variant: "danger",
      });
      if (!ok) return;
    }
    setActing(action);
    try {
      const result = await postGitAction(repoApi(repoName, "/git/stash"), { action, ref, message });
      if (!result.ok) {
        if (result.kind === "conflict") {
          await onConflict(result.conflict);
          onMutate();
          await refresh();
          return;
        }
        throw new Error(gitFailureMessage(result));
      }
      toast.success(
        action === "save"
          ? "Stashed"
          : action === "pop"
            ? "Popped"
            : action === "apply"
              ? "Applied"
              : "Dropped",
      );
      if (action !== "show") {
        setSelected(null);
        onMutate();
        await refresh();
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Stash action failed");
    } finally {
      setActing(null);
    }
  }

  async function draftStashMessage(): Promise<string> {
    const res = await fetch(repoApi(repoName, "/git/stash-message"), { method: "POST" });
    if (res.status === 503) {
      const ok = await confirm({
        title: "AI not configured in-app",
        message: "Hand off to your agent CLI to draft a stash description from the working tree?",
        confirmLabel: "Open agent",
      });
      if (ok) {
        await launchAgentJob({
          title: `stash msg · ${repoName}`,
          kind: "agent",
          cwd: repoPath,
          repoName,
          promptText: agentStashMessagePrompt(repoName),
          mode: "oneshot",
          alreadyConfirmed: true,
        });
        throw new Error("Drafting in agent CLI — paste the result here when ready.");
      }
      throw new Error("AI not configured in-app");
    }
    if (!res.ok) throw new Error(await readError(res));
    const json = (await res.json()) as { message: string };
    if (!json.message?.trim()) throw new Error("AI returned an empty message");
    return json.message.trim();
  }

  async function saveNamed() {
    const message = await prompt({
      title: "Stash changes",
      message: "Optional message for this stash. Leave blank for git’s default WIP label.",
      input: {
        placeholder: "WIP before experiment",
        defaultValue: "",
        generateAi: {
          label: "Generate with AI",
          onGenerate: draftStashMessage,
        },
      },
      confirmLabel: "Stash",
    });
    if (message === null) return;
    await act("save", undefined, message.trim() || undefined);
  }

  if (loading && stashes.length === 0) return <SkeletonRows count={4} height={32} />;

  const selectedEntry = stashes.find((s) => s.ref === selected) ?? null;

  return (
    <div className="repo-git-stash">
      <div className="repo-git-changes-toolbar">
        <button type="button" className="btn btn-ghost" disabled={acting !== null} onClick={() => void saveNamed()}>
          <Download size={11} /> Stash working tree
        </button>
        <div className="repo-git-spacer" />
        <span className="text-xs text-text-subtle">
          {stashes.length} stash{stashes.length === 1 ? "" : "es"}
        </span>
      </div>
      {stashes.length === 0 ? (
        <div className="repo-git-empty">
          <Download size={18} className="text-text-subtle" />
          <div>No stashes</div>
          <div style={{ color: "var(--text-subtle)", fontSize: 11 }}>
            Save a named WIP when you need to set work aside for a clean tree.
          </div>
        </div>
      ) : (
        <RepoSplit
          className="repo-git-changes-split"
          primaryFr={listFr}
          onPrimaryFrChange={setListFr}
          minPrimaryFr={0.22}
          maxPrimaryFr={0.62}
          handleLabel="Resize stash list and diff"
          primary={
            <div className="repo-git-file-cols">
              {stashes.map((s) => (
                <div key={s.ref} className="repo-git-stash-row" data-active={selected === s.ref || undefined}>
                  <button type="button" className="repo-git-stash-main" onClick={() => setSelected(s.ref)}>
                    <span className="font-mono text-accent">{s.ref}</span>
                    <span className="truncate" title={s.message}>
                      {s.message}
                    </span>
                    {s.branch && <span className="repo-git-ref-chip">{s.branch}</span>}
                  </button>
                  <div className="repo-git-file-actions">
                    <IconBtn label="Apply" onClick={() => void act("apply", s.ref)} disabled={acting !== null}>
                      Apply
                    </IconBtn>
                    <IconBtn label="Pop" onClick={() => void act("pop", s.ref)} disabled={acting !== null}>
                      Pop
                    </IconBtn>
                    <IconBtn label="Drop" danger onClick={() => void act("drop", s.ref)} disabled={acting !== null}>
                      <Trash2 size={10} />
                    </IconBtn>
                  </div>
                </div>
              ))}
            </div>
          }
          secondary={
            <div className="repo-git-diff-pane">
              <div className="repo-git-diff-head">
                {selected ? (
                  <span className="font-mono truncate" title={selectedEntry?.message}>
                    {selected}
                    {selectedEntry?.message ? ` · ${selectedEntry.message}` : ""}
                  </span>
                ) : (
                  <span className="text-text-subtle">Select a stash to preview</span>
                )}
                <DiffToolbar
                  mode={contextMode}
                  onModeChange={setContextMode}
                  view={diffView}
                  onViewChange={setDiffView}
                  onMaximize={() => setDiffMaximized(true)}
                  maximizeDisabled={!selected}
                />
              </div>
              <div key={selected ?? "none"} className="repo-git-diff-body">
                {diffLoading ? (
                  <SkeletonRows count={6} height={14} />
                ) : (
                  <GitDiffView
                    lines={diffLines}
                    view={diffView}
                    emptyMessage="Empty stash or binary-only changes."
                  />
                )}
              </div>
            </div>
          }
        />
      )}
      <DiffMaximizeModal
        maximized={diffMaximized}
        canOpen={Boolean(selected)}
        onClose={closeMaximized}
        title={selected ?? "Stash"}
        description={selectedEntry?.message}
        mode={contextMode}
        onModeChange={setContextMode}
        view={diffView}
        onViewChange={setDiffView}
      >
        {diffLoading ? (
          <SkeletonRows count={12} height={14} />
        ) : (
          <GitDiffView
            lines={diffLines}
            view={diffView}
            emptyMessage="Empty stash or binary-only changes."
          />
        )}
      </DiffMaximizeModal>
    </div>
  );
}
