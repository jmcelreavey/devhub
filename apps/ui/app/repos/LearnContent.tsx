"use client";

import Link from "@/lib/navigation";
import { useSearchParams } from "@/lib/navigation";
import { useEffect, useState, type ReactNode } from "react";
import {
  AlertCircle,
  BookOpen,
  Check,
  ClipboardCopy,
  FileDown,
  FileText,
  RefreshCw,
  ScrollText,
  TerminalSquare,
} from "lucide-react";
import { EmptyState, SearchInput, SkeletonRows } from "@/components";
import { FetchError } from "@/components/ui/FetchError";
import { RepoLearnTutor } from "@/components/repos/RepoLearnTutor";
import { RepoRadarSection } from "./RepoRadarSection";
import { LabMarkdown } from "@/components/capability/LabMarkdown";
import { REPO_LEARN_NOT_CONFIGURED_MSG, repoLearnApiPath } from "../../../../packages/shared/ui-lib/repos/learn-constants";
import { openAgentHandoff } from "@/lib/agent-handoff";
import { copyTextToClipboard } from "@/lib/clipboard";
import { useLive } from "@/lib/hooks/use-fetch";
import { useToast } from "@/lib/hooks/use-toast";
import type { RepoLearnApiPayload, ReposApiPayload } from "@shared/repos/types";

export function parseFetchErrorMessage(error: unknown): string {
  if (!(error instanceof Error)) return "Couldn't load repo learn data.";
  const raw = error.message;
  const marker = ": ";
  const bodyIndex = raw.indexOf(marker);
  if (bodyIndex === -1) return raw;
  const maybeJson = raw.slice(bodyIndex + marker.length).trim();
  try {
    const parsed = JSON.parse(maybeJson) as { error?: string };
    if (parsed.error) return parsed.error;
  } catch {
    // fall through
  }
  return raw;
}

/** The minimum a learn view needs to know about the repo. */
export interface LearnRepo {
  name: string;
  path: string;
}

/**
 * The learning experience body — detected facts, generated brief, Socratic
 * tutor, NotebookLM pack, and the repo-level Capability Radar. Shared by the
 * /repos side panel (LearnPanel) and the dedicated /repos/learn/[name] screen.
 * Panel variant is a skim; page variant shows the full stack.
 */
export function LearnContent({
  repo,
  focusLab,
  domain,
  ownedRepo,
  variant = "page",
}: {
  repo: LearnRepo;
  focusLab?: string;
  domain?: string;
  ownedRepo?: string;
  variant?: "panel" | "page";
}) {
  const toast = useToast();
  const [copied, setCopied] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const learnQuery = new URLSearchParams();
  if (domain) learnQuery.set("domain", domain);
  if (ownedRepo) learnQuery.set("owned", ownedRepo);
  const learnPath = `${repoLearnApiPath(repo.name)}${learnQuery.size ? `?${learnQuery}` : ""}`;
  const { data, error, isLoading, mutate } = useLive<RepoLearnApiPayload>(learnPath, {
    refreshInterval: 0,
    revalidateOnFocus: false,
  });
  const context = data?.context;
  const artifacts = data?.artifacts;
  const initialLoading = isLoading && !data;

  useEffect(() => {
    if (!domain || !ownedRepo) return;
    const [owner, name] = ownedRepo.split("/");
    if (!owner || !name) return;
    void fetch(`/api/own/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/gaps`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "learn-opened", domainId: domain }),
    });
  }, [domain, ownedRepo]);

  async function copyText(id: string, text: string) {
    try {
      await copyTextToClipboard(text);
      setCopied(id);
      window.setTimeout(() => setCopied(null), 1500);
      toast.success("Copied.");
    } catch {
      toast.error("Could not copy to clipboard.");
    }
  }

  async function refreshLearn() {
    setRefreshing(true);
    try {
      const res = await fetch(`${learnPath}${learnPath.includes("?") ? "&" : "?"}refresh=1`);
      const json = (await res.json()) as RepoLearnApiPayload;
      if (!res.ok) throw new Error((json as { error?: string }).error ?? "Refresh failed");
      await mutate(json, { revalidate: false });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not refresh.");
    } finally {
      setRefreshing(false);
    }
  }

  async function downloadPackZip() {
    try {
      const res = await fetch(repoLearnApiPath(repo.name, "/pack.zip"));
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error ?? "Download failed");
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${repo.name}-notebooklm-pack.zip`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not download pack.");
    }
  }

  function handoffToAgent() {
    if (!context) return;
    openAgentHandoff({
      cwd: repo.path,
      title: `Learn · ${repo.name}`,
      repoName: repo.name,
      prompt: context.openCodePrompt,
      worktree: false,
    });
  }

  const aiBlocked = data && !data.aiConfigured;
  const aiError = data?.code === "error";
  const briefLoading = data?.aiConfigured && !artifacts?.briefMarkdown && !aiError && (initialLoading || refreshing);

  return (
    <div className="space-y-4">
      {initialLoading && <RepoLearnLoading repoName={repo.name} />}
      {error && <FetchError message={parseFetchErrorMessage(error)} onRetry={() => mutate()} />}
      {context && (
        <>
          {aiBlocked && (
            <div className="card card-body flex gap-2 items-start" style={{ borderColor: "var(--warning)" }}>
              <AlertCircle size={14} style={{ color: "var(--warning)", marginTop: 2 }} aria-hidden />
              <div>
                <div className="text-xs font-medium text-text">AI not configured</div>
                <p className="mt-1 text-xs leading-relaxed text-text-subtle">
                  {REPO_LEARN_NOT_CONFIGURED_MSG} Repo facts below are still available.{" "}
                  <Link href="/setup" className="underline underline-offset-2 text-accent">
                    Open Setup
                  </Link>
                </p>
              </div>
            </div>
          )}

          <div className="card card-body">
            <div className="text-xs font-medium mb-2 text-text-muted">Detected facts</div>
            <p className="text-xs leading-relaxed mb-2 text-text-subtle">{context.headline}</p>
            <div className="flex flex-wrap gap-1.5">
              {context.primaryStack.map((item) => (
                <FactChip key={item} label={item} />
              ))}
              {context.packageManager && <FactChip label={context.packageManager} />}
              {context.keyDirectories.slice(0, 4).map((dir) => (
                <FactChip key={dir} label={dir} mono />
              ))}
            </div>
            {data.ownership && (
              <div className="mt-3 border-t pt-3" style={{ borderColor: "var(--border)" }}>
                <div className="mb-1.5 text-[11px] font-medium text-text-muted">Ownership familiarity</div>
                <div className="flex flex-wrap gap-1.5">
                  {data.ownership.gaps.slice(0, 6).map((gap) => (
                    <FactChip key={gap.domainId} label={`${gap.label} · ${Math.round(gap.familiarity * 100)}%`} mono />
                  ))}
                </div>
              </div>
            )}
          </div>

          <div className="card card-body">
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-2 text-sm font-semibold text-text">
                  <ScrollText size={14} aria-hidden /> Generated brief
                </div>
                {artifacts && (
                  <p className="mt-1 text-xs text-text-subtle">
                    {artifacts.cached ? "Cached" : "Fresh"} · {new Date(artifacts.generatedAt).toLocaleString()}
                  </p>
                )}
              </div>
              <button
                type="button"
                className="btn btn-ghost"
                style={{ fontSize: 12, padding: "3px 8px" }}
                disabled={refreshing || !data?.aiConfigured}
                onClick={() => void refreshLearn()}
              >
                <RefreshCw size={12} className={refreshing ? "animate-spin" : undefined} /> Refresh
              </button>
            </div>
            {aiError && (
              <div className="mt-2 space-y-2 text-xs">
                <p role="alert" className="text-danger">{data?.message}</p>
                <Link href="/setup" className="text-accent underline underline-offset-2">
                  Change AI provider
                </Link>
              </div>
            )}
            {artifacts?.briefMarkdown ? (
              <div className="mt-3 rounded p-3" style={{ background: "var(--bg-elevated)" }}>
                {/* LabMarkdown (not SimpleMarkdown): briefs are command-heavy, so
                    fenced ```bash blocks need real, copyable code rendering.
                    fileBase makes file mentions clickable (opens in Cursor). */}
                <LabMarkdown text={artifacts.briefMarkdown} fileBase={repo.path} />
              </div>
            ) : briefLoading ? (
              <BriefLoading />
            ) : aiBlocked ? (
              <p className="mt-2 text-xs text-text-subtle">Brief requires an AI provider.</p>
            ) : null}
            {artifacts?.briefMarkdown && (
              <div className="mt-3 flex flex-wrap gap-2">
                <PanelAction
                  icon={<ClipboardCopy size={12} />}
                  copied={copied === "brief"}
                  label="Copy brief"
                  onClick={() => copyText("brief", artifacts.briefMarkdown)}
                />
                <PanelAction
                  icon={<TerminalSquare size={12} />}
                  label="Ask agent"
                  onClick={handoffToAgent}
                />
              </div>
            )}
          </div>

          {variant === "panel" ? (
            <div className="card card-body">
              <p className="text-xs leading-relaxed text-text-subtle">
                Quiz, NotebookLM pack, and capability labs live on the full learning screen.
              </p>
              <Link
                href={`/repos/learn/${encodeURIComponent(repo.name)}`}
                className="btn btn-primary mt-3 inline-flex"
                style={{ fontSize: 12, padding: "6px 12px" }}
              >
                Open full learn
              </Link>
            </div>
          ) : (
            <>
              <div className="card card-body">
                <div className="flex items-center gap-2 text-sm font-semibold text-text">
                  <BookOpen size={14} aria-hidden /> Quiz me
                </div>
                <p className="mt-1 text-xs leading-relaxed text-text-subtle">
                  Socratic tutor - answer questions, get follow-ups until something you don&apos;t know gets explained.
                </p>
                <div className="mt-3">
                  <RepoLearnTutor repoName={repo.name} aiConfigured={data?.aiConfigured === true} />
                </div>
              </div>

              <div className="card card-body">
                <div className="flex items-center gap-2 text-sm font-semibold text-text">
                  <FileText size={14} aria-hidden /> NotebookLM source pack
                </div>
                <p className="mt-1 text-xs leading-relaxed text-text-subtle">
                  Download a ZIP of curated Markdown sources. NotebookLM does not accept ZIP natively - use the NotebookLM Tools extension or unzip and upload files manually (free plan: 50 sources).
                </p>
                {artifacts?.packFiles && artifacts.packFiles.length > 0 && (
                  <ul className="mt-2 space-y-0.5 text-xs font-mono text-text-subtle">
                    {artifacts.packFiles.map((file) => (
                      <li key={file.path}>
                        {file.path} ({formatBytes(file.sizeBytes)})
                      </li>
                    ))}
                  </ul>
                )}
                <div className="mt-3 flex flex-wrap gap-2">
                  <PanelAction
                    icon={<FileDown size={12} />}
                    copied={false}
                    label="Download ZIP"
                    onClick={() => void downloadPackZip()}
                    disabled={!artifacts?.packFiles.length}
                  />
                  {artifacts?.overviewMarkdown && (
                    <PanelAction
                      icon={<ClipboardCopy size={12} />}
                      copied={copied === "overview"}
                      label="Copy overview"
                      onClick={() => copyText("overview", artifacts.overviewMarkdown!)}
                    />
                  )}
                </div>
              </div>

              <RepoRadarSection repoName={repo.name} autoOpenSignal={focusLab} />
            </>
          )}
        </>
      )}
    </div>
  );
}

function RepoLearnLoading({ repoName }: { repoName?: string }) {
  return (
    <div className="card card-body">
      <div className="flex items-start gap-3">
        <div className="skeleton shrink-0" style={{ width: 36, height: 36, borderRadius: "var(--radius-sm)" }} />
        <div className="min-w-0 flex-1">
          <div className="text-sm font-semibold text-text">
            Building the repo learning pack{repoName ? ` for ${repoName}` : ""}
          </div>
          <p className="mt-1 text-xs leading-relaxed text-text-subtle">
            This scans the repo, summarizes the shape of the codebase, then asks AI for the brief and NotebookLM source pack. It can take a bit. Hide the panel if you want to keep moving around.
          </p>
          <div className="mt-4 space-y-2">
            <LoadingStep label="Scanning repo files and manifests" width="78%" />
            <LoadingStep label="Building detected facts" width="62%" />
            <LoadingStep label="Generating brief and source pack" width="86%" />
          </div>
        </div>
      </div>
    </div>
  );
}

function LoadingStep({ label, width }: { label: string; width: string }) {
  return (
    <div>
      <div className="mb-1 text-[11px] text-text-subtle">{label}</div>
      <div className="skeleton" style={{ height: 8, width, borderRadius: 999 }} />
    </div>
  );
}

function BriefLoading() {
  return (
    <div className="mt-3 rounded p-3" style={{ background: "var(--bg-elevated)" }}>
      <div className="mb-2 text-xs font-medium text-text-subtle">Generating the brief...</div>
      <div className="space-y-1.5">
        <div className="skeleton" style={{ height: 10, width: "100%" }} />
        <div className="skeleton" style={{ height: 10, width: "92%" }} />
        <div className="skeleton" style={{ height: 10, width: "72%" }} />
      </div>
    </div>
  );
}

function FactChip({ label, mono }: { label: string; mono?: boolean }) {
  return (
    <span
      className="badge text-[10px]"
      style={{
        fontFamily: mono ? "var(--font-mono)" : undefined,
        color: "var(--text-subtle)",
      }}
    >
      {label}
    </span>
  );
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function PanelAction({
  icon,
  label,
  copied,
  onClick,
  disabled,
}: {
  icon: ReactNode;
  label: string;
  copied?: boolean;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      className="btn btn-ghost"
      style={{
        fontSize: 12,
        padding: "4px 9px",
        color: copied ? "var(--success)" : undefined,
      }}
      disabled={disabled}
      onClick={onClick}
    >
      {copied ? <Check size={12} className="text-success" /> : icon}
      {copied ? "Copied" : label}
    </button>
  );
}

export function RepoLearning() {
  const selectedName = useSearchParams().get("repo");
  const [query, setQuery] = useState("");
  const [showRepos, setShowRepos] = useState(false);
  const { data, error, isLoading, mutate } = useLive<ReposApiPayload>("/api/repos", { refreshInterval: 0 });
  const repos = data?.repos ?? [];
  const selected = repos.find((repo) => repo.name === selectedName);
  const needle = query.trim().toLowerCase();
  const visible = needle ? repos.filter((repo) => repo.name.toLowerCase().includes(needle)) : repos;

  return (
    <section aria-label="Repo learning">
      <div className="mb-4">
        <h2 className="text-base font-semibold text-text">Repo learning</h2>
        <p className="mt-1 text-xs text-text-subtle">Explore a local repo&apos;s structure, brief and learning resources.</p>
      </div>
      {error ? <FetchError message={error.message} onRetry={() => void mutate()} /> : null}
      {isLoading && !data ? <SkeletonRows count={5} height={44} variant="list" /> : null}
      {data && repos.length === 0 ? (
        <EmptyState icon={<BookOpen size={16} />} title="No local repos yet" subtitle="Add or clone a repo to explore it here." />
      ) : data ? (
        <div className="grid gap-5 lg:grid-cols-[18rem_minmax(0,1fr)]">
          <nav aria-label="Repos to learn" className="min-w-0">
            {selected ? (
              <div className="lg:hidden">
                <button
                  type="button"
                  className="btn btn-ghost text-xs min-h-11"
                  aria-expanded={showRepos}
                  aria-controls="learn-repo-list"
                  onClick={() => setShowRepos((value) => !value)}
                >
                  {showRepos ? "Hide repo list" : "Change repo"}
                </button>
              </div>
            ) : null}
            <div id="learn-repo-list" className={selected && !showRepos ? "hidden lg:block" : ""}>
              <SearchInput value={query} onChange={setQuery} placeholder="Filter repos" wrapperClassName="mb-2" />
              <div className="max-h-40 space-y-0.5 overflow-y-auto overscroll-contain lg:max-h-[calc(100dvh-16rem)]">
                {visible.map((repo) => (
                  <Link
                    key={repo.name}
                    href={`/repos?view=learn&repo=${encodeURIComponent(repo.name)}`}
                    scroll={false}
                    aria-current={selected?.name === repo.name ? "page" : undefined}
                    className="block truncate rounded-[var(--radius)] px-3 py-2 text-sm text-text hover:bg-[var(--bg-elevated)]"
                    style={{ background: selected?.name === repo.name ? "var(--accent-dim)" : undefined }}
                    onClick={() => setShowRepos(false)}
                  >
                    {repo.name}
                  </Link>
                ))}
                {visible.length === 0 ? <p className="px-3 py-2 text-xs text-text-muted">{`No repo matches “${query}”.`}</p> : null}
              </div>
            </div>
          </nav>
          <div className="min-w-0">
            {selected ? (
              <>
                <div className="mb-3 min-w-0">
                  <h3 className="truncate text-sm font-semibold text-text">{selected.name}</h3>
                  <p className="truncate text-xs text-text-subtle">{selected.path}</p>
                </div>
                <LearnContent key={selected.name} repo={selected} />
              </>
            ) : (
              <EmptyState
                icon={<BookOpen size={16} />}
                title={selectedName ? `No local repo named “${selectedName}”` : "Pick a repo"}
                subtitle="Choose a local repo to see its facts, brief and learning resources."
              />
            )}
          </div>
        </div>
      ) : null}
    </section>
  );
}
