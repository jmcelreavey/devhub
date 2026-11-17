"use client";

import { useCallback, useId, useRef, useState, type ReactNode } from "react";
import Link from "@/lib/navigation";
import { openNoteHrefInPanel, wantsFullPage } from "@/lib/notes/open-in-panel";
import { FilePen, FolderGit2, Link as LinkIcon, Plus, X } from "lucide-react";
import { EntityLinkDialog, type PickerKind } from "@/components/EntityLinkDialog";
import { KIND_ICON } from "@/components/EntityLinkChips";
import {
  MENTION_TAIL,
  useMentionSuggestions,
  type MentionSuggestion,
} from "@/components/tasks/useMentionSuggestions";
import { HoverTip } from "@/components/ui/HoverTip";
import { defaultHrefForRef, entityKey, mergeEntityRefs, type EntityRef } from "../../../../packages/shared/ui-lib/entity-note";
import { useToast } from "@/lib/hooks/use-toast";
import { detectBareUrl } from "../../../../packages/shared/ui-lib/tasks/task-text";
import { resolveTaskInput } from "../../../../packages/shared/ui-lib/tasks/resolve-task-input";
import type { Task } from "@shared/tasks/types";
import type { TaskProfileOverview } from "@shared/tasks/profile-types";
import { profileHeaders } from "@shared/tasks/profile-scope";
import { useLive } from "@/lib/hooks/use-fetch";
import { useTaskComposerDraft } from "./useTaskComposerDraft";

const NO_LINKS: readonly EntityRef[] = [];

/**
 * Whether `url` is the one the user already skipped naming. A URL typed by hand
 * is detected a character at a time, so one that grows from (or trims back to)
 * the skipped URL counts as the same link and doesn't re-open the prompt.
 */
export function isSkippedUrl(url: string, skipped: string | null): boolean {
  return skipped !== null && (url.startsWith(skipped) || skipped.startsWith(url));
}

/** The server's `{ error }` when it sent one, else the raw body. */
async function responseError(res: Response): Promise<string> {
  const raw = await res.text().catch(() => "");
  try {
    const problem = JSON.parse(raw) as { error?: unknown };
    if (typeof problem.error === "string") return problem.error;
  } catch {
    // not JSON — fall through to the raw text
  }
  return raw;
}

/**
 * Capture mode: the same input, `@` picker, link chips and URL naming, but
 * every submit path (Enter, ⇧↵, the Add button) POSTs a draft to `endpoint`.
 * There is no "ready" or run variant here, so a capture surface can't start work.
 */
export interface TaskComposerCapture {
  endpoint: string;
  /** Accessible name of the form that wraps the row. */
  formLabel: string;
  inputLabel: string;
  /** Sent with every request — the active task profile scope. */
  headers?: Record<string, string>;
  /** Merged into the JSON body — the destination profile. */
  body?: Record<string, unknown>;
  /** Blocks submitting while the destination isn't confirmed. */
  disabled?: boolean;
  allowedKinds?: readonly PickerKind[];
  describedBy?: string;
  maxLength?: number;
  rowClassName?: string;
  /** Rendered before the input / before the buttons, inside the row. */
  leading?: ReactNode;
  trailing?: ReactNode;
  /** The server's message on failure, or null when a new submit starts. */
  onError?: (message: string | null) => void;
}

export interface TaskComposerProps {
  inputId?: string;
  placeholder?: string;
  /**
   * Links every task from this composer carries without the user adding them —
   * the repo hub pins its own repo. Not shown as removable chips.
   */
  baseLinks?: readonly EntityRef[];
  capture?: TaskComposerCapture;
  /** The created task, after the POST succeeds. */
  onAdded: (task: Task) => void | Promise<void>;
}

/**
 * The Today task composer: `@mention` autocomplete, bare-URL naming,
 * link chips, repo association, and ⇧↵ draft capture.
 *
 * Lifted out of `TaskList` so the repo hub adds tasks with the same tool —
 * a plain input there was why planning kept happening on Today instead.
 */
export function TaskComposer({
  inputId = "task-add-text",
  placeholder = "Add a task… (paste a link or Jira key, @ to link)",
  baseLinks = NO_LINKS,
  capture,
  onAdded,
}: TaskComposerProps) {
  const profile = useLive<TaskProfileOverview>(capture ? null : "/api/tasks/profiles");
  const destination = capture?.headers?.["X-Devhub-Task-Profile"] ?? (profile.data ? profile.data.active ?? "legacy" : undefined);
  const draft = useTaskComposerDraft(destination === undefined ? undefined : JSON.stringify([destination, inputId, baseLinks]));
  const { text: newText, setText: setNewText, links: pendingLinks, setLinks: setPendingLinks } = draft;
  const [detectedUrl, setDetectedUrl] = useState<string | null>(null);
  const [linkName, setLinkName] = useState("");
  const [linkOpen, setLinkOpen] = useState(false);
  /** Open while the text ends in `@fragment` — search anything linkable; a pick becomes a chip. */
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [mentionActive, setMentionActive] = useState(0);
  const [saving, setSaving] = useState(false);
  const inFlight = useRef(false);
  const listId = useId();
  const mentionItems = useMentionSuggestions(mentionQuery, capture?.allowedKinds);
  const inputRef = useRef<HTMLInputElement>(null);
  const linkNameRef = useRef<HTMLInputElement>(null);
  /** The URL whose "Link name" prompt was skipped, so it doesn't keep coming back. */
  const skippedUrl = useRef<string | null>(null);
  const toast = useToast();

  const handleInputChange = useCallback((value: string) => {
    setNewText(value);
    const url = detectBareUrl(value);
    if (url && !isSkippedUrl(url, skippedUrl.current)) {
      setDetectedUrl(url);
    } else {
      setDetectedUrl(null);
      setLinkName("");
    }
  }, [setNewText]);

  const handleTextChange = useCallback((value: string) => {
    handleInputChange(value);
    setMentionQuery(MENTION_TAIL.exec(value)?.[2] ?? null);
    setMentionActive(0);
  }, [handleInputChange]);

  /** Drop the trailing `@fragment` and link the picked entity instead. */
  const applyMention = useCallback((pick: MentionSuggestion) => {
    setNewText((prev) => prev.replace(MENTION_TAIL, "$1"));
    setPendingLinks((prev) => mergeEntityRefs(prev, [pick.ref]));
    setMentionQuery(null);
    inputRef.current?.focus();
  }, [setNewText, setPendingLinks]);

  const confirmLink = useCallback(() => {
    if (!detectedUrl || !linkName.trim()) return;
    const mdLink = `[${linkName.trim()}](${detectedUrl})`;
    setNewText((prev) => prev.replace(detectedUrl, mdLink));
    setDetectedUrl(null);
    setLinkName("");
    inputRef.current?.focus();
  }, [detectedUrl, linkName, setNewText]);

  const dismissLinkPrompt = useCallback(() => {
    skippedUrl.current = detectedUrl;
    setDetectedUrl(null);
    setLinkName("");
    inputRef.current?.focus();
  }, [detectedUrl]);

  /** `asDraft` captures an idea: a draft task plus a context snapshot in its note. */
  const addTask = useCallback(async (asDraft = false) => {
    const { text, links } = resolveTaskInput(newText, mergeEntityRefs([...baseLinks], pendingLinks));
    if (!text || !draft.ready || inFlight.current || capture?.disabled || (!capture && profile.error)) return;
    inFlight.current = true;
    setSaving(true);
    capture?.onError?.(null);
    try {
      const res = await fetch(capture?.endpoint ?? (asDraft ? "/api/tasks/capture" : "/api/tasks"), {
        method: "POST",
        headers: { "Content-Type": "application/json", ...profileHeaders(destination), ...capture?.headers },
        body: JSON.stringify({
          text,
          ...(links.length > 0 ? { links } : {}),
          ...capture?.body,
        }),
      });
      if (!res.ok) throw new Error(await responseError(res));
      const body = (await res.json()) as Task | { task: Task };
      const task = "task" in body ? body.task : body;
      if (asDraft && !capture) toast.success("Captured as a draft — related context is in its note");
      setNewText("");
      setPendingLinks([]);
      skippedUrl.current = null;
      setDetectedUrl(null);
      setLinkName("");
      setMentionQuery(null);
      try { await onAdded(task); }
      catch (error) {
        console.error("refresh after adding task:", error);
        toast.error("Task saved. Refresh the list to see it.");
      }
      inputRef.current?.focus();
    } catch (e) {
      console.error("add task:", e);
      if (capture?.onError) capture.onError(e instanceof Error && e.message ? e.message : "Couldn't save the idea. Try again.");
      else toast.error("Couldn't add task.");
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }, [newText, baseLinks, pendingLinks, capture, draft.ready, profile.error, destination, setNewText, setPendingLinks, toast, onAdded]);

  const repoLinked = [...baseLinks, ...pendingLinks].some((ref) => ref.kind === "repo");

  const listOpen = mentionQuery !== null && mentionItems.length > 0;
  const activeIndex = Math.min(mentionActive, mentionItems.length - 1);

  const row = (
      <div className={capture?.rowClassName ? `task-add-row ${capture.rowClassName}` : "task-add-row"}>
        {capture?.leading}
        <label htmlFor={inputId} className="sr-only">
          {capture?.inputLabel ?? "Add a task"}
        </label>
        <input
          id={inputId}
          ref={inputRef}
          className="input task-add-text"
          placeholder={placeholder}
          aria-describedby={capture?.describedBy}
          aria-autocomplete="list"
          aria-controls={listOpen ? listId : undefined}
          aria-activedescendant={listOpen ? `${listId}-${activeIndex}` : undefined}
          maxLength={capture?.maxLength}
          readOnly={saving || !draft.ready}
          value={newText}
          onChange={(e) => handleTextChange(e.target.value)}
          onBlur={() => {
            setMentionQuery(null);
          }}
          onKeyDown={(e) => {
            if (mentionQuery !== null && mentionItems.length > 0) {
              const active = Math.min(mentionActive, mentionItems.length - 1);
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                const step = e.key === "ArrowDown" ? 1 : -1;
                setMentionActive((active + step + mentionItems.length) % mentionItems.length);
                return;
              }
              if (e.key === "Tab" || e.key === "Enter") {
                e.preventDefault();
                applyMention(mentionItems[active]!);
                return;
              }
              if (e.key === "Escape") {
                e.preventDefault();
                setMentionQuery(null);
                return;
              }
            }
            if (e.key !== "Enter") return;
            const currentText = (e.target as HTMLInputElement).value;
            const bareUrl = detectBareUrl(currentText);
            const freshUrl = detectedUrl || (bareUrl && !isSkippedUrl(bareUrl, skippedUrl.current) ? bareUrl : null);
            if (freshUrl && linkName.trim()) {
              e.preventDefault();
              confirmLink();
            } else if (freshUrl && !detectedUrl) {
              e.preventDefault();
              setDetectedUrl(freshUrl);
              setNewText(currentText);
            } else {
              // A name is optional: Enter with the prompt open (or skipped) saves the bare URL.
              setDetectedUrl(null);
              setLinkName("");
              // Enter must not also submit the capture form around the row.
              e.preventDefault();
              // Shift+Enter captures a draft instead of a ready task.
              void addTask(e.shiftKey);
            }
          }}
        />
        {listOpen && (
          <ul id={listId} className="task-tag-sugs" role="listbox" aria-label="Link suggestions">
            {mentionItems.map((item, i) => {
              const Icon = KIND_ICON[item.kind];
              const active = i === activeIndex;
              return (
                <li key={entityKey(item.ref)}>
                  <button
                    id={`${listId}-${i}`}
                    type="button"
                    role="option"
                    disabled={saving}
                    aria-selected={active}
                    data-active={active || undefined}
                    // mousedown, not click — blur would close the list first
                    onMouseDown={(e) => {
                      e.preventDefault();
                      applyMention(item);
                    }}
                    onMouseEnter={() => setMentionActive(i)}
                  >
                    <Icon size={11} className="mr-1.5 inline-block align-[-1px]" aria-hidden />
                    {item.title}
                    <span className="ml-2 text-text-muted">{item.meta}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {pendingLinks.length > 0 ? (
          <ul className="entity-link-chips" aria-label="Links for this task">
            {pendingLinks.map((ref) => {
              const text = ref.label || ref.id;
              const href = defaultHrefForRef(ref);
              const Icon = KIND_ICON[ref.kind] ?? FolderGit2;
              return (
                <li key={entityKey(ref)} className="entity-link-chip-item" data-entity-chip="">
                  {href ? (
                    <Link href={href} className="entity-link-chip" data-kind={ref.kind} title={text} onClick={(event) => {
                      if (wantsFullPage(event)) return;
                      if (openNoteHrefInPanel(href)) event.preventDefault();
                    }}>
                      <Icon size={10} aria-hidden />
                      <span>{text}</span>
                    </Link>
                  ) : (
                    <span className="entity-link-chip" data-kind={ref.kind} title={text}>
                      <Icon size={10} aria-hidden />
                      <span>{text}</span>
                    </span>
                  )}
                  <button
                    type="button"
                    className="entity-link-chip-remove"
                    aria-label={`Remove ${text} link`}
                    disabled={saving}
                    onClick={() =>
                      setPendingLinks((prev) => prev.filter((r) => entityKey(r) !== entityKey(ref)))
                    }
                  >
                    <X size={10} aria-hidden />
                  </button>
                </li>
              );
            })}
          </ul>
        ) : null}
        <HoverTip label="Associate repo" pos="top-end">
          <button
            type="button"
            className="task-icon-action"
            aria-label="Associate repo"
            disabled={saving}
            aria-haspopup="dialog"
            aria-expanded={linkOpen}
            data-linked={repoLinked || undefined}
            onClick={() => setLinkOpen(true)}
          >
            <FolderGit2 size={14} aria-hidden />
          </button>
        </HoverTip>
        {capture?.trailing}
        {capture ? (
          <button
            type="submit"
            className="btn btn-primary"
            disabled={saving || !draft.ready || !newText.trim() || capture.disabled}
            aria-busy={saving || undefined}
          >
            {saving ? "Saving…" : "Add"}
          </button>
        ) : (
          <>
            <HoverTip label="Capture as draft (⇧↵) — saves related notes, PRs and alerts" pos="top-end">
              <button
                type="button"
                className="task-icon-action"
                onClick={() => void addTask(true)}
                disabled={saving || !draft.ready || !newText.trim() || !!profile.error}
                aria-label="Capture as draft"
              >
                <FilePen size={14} aria-hidden />
              </button>
            </HoverTip>
            <HoverTip label="Add task" pos="top-end">
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => void addTask()}
                disabled={saving || !draft.ready || !newText.trim() || !!profile.error}
                aria-label="Add task"
              >
                <Plus size={14} aria-hidden /> {saving ? "Adding…" : "Add task"}
              </button>
            </HoverTip>
          </>
        )}
      </div>
  );

  return (
    <>
      {capture ? (
        <form
          aria-label={capture.formLabel}
          onSubmit={(e) => {
            e.preventDefault();
            void addTask(true);
          }}
        >
          {row}
        </form>
      ) : row}

      {draft.storageUnavailable ? <p role="status" className="mt-1 text-xs text-warning">Draft recovery is unavailable in this browser. Keep this page open until you save.</p> : null}
      {!capture && profile.error ? <p role="alert" className="mt-1 text-xs text-warning">Couldn’t confirm the task profile. Your draft is kept. <button type="button" className="btn btn-ghost" onClick={() => void profile.mutate()}>Retry</button></p> : null}

      <EntityLinkDialog
        open={linkOpen && !saving}
        onClose={() => setLinkOpen(false)}
        defaultKind="repo"
        allowedKinds={capture?.allowedKinds}
        existing={pendingLinks}
        title="Link repo"
        description="Link a local repository. The task shows up on that repo's hub."
        onSave={async (refs) => {
          if (!inFlight.current) setPendingLinks((prev) => mergeEntityRefs(prev, refs));
        }}
      />

      {detectedUrl && (
        <div
          className="flex items-center gap-2 px-2 py-1.5 rounded bg-bg-elevated"
        >
          <LinkIcon size={12} style={{ color: "var(--accent-text, var(--accent))", flexShrink: 0 }} aria-hidden />
          <span className="text-xs shrink-0 text-text-subtle">
            Link name:
          </span>
          <input
            ref={linkNameRef}
            className="input task-link-name-input"
            placeholder="e.g. Notes"
            value={linkName}
            readOnly={saving}
            onChange={(e) => setLinkName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                // An empty name is the same as Skip; the URL stays as typed.
                if (linkName.trim()) confirmLink();
                else dismissLinkPrompt();
              } else if (e.key === "Escape") {
                dismissLinkPrompt();
              }
            }}
          />
          <button
            type="button"
            className="btn btn-ghost"
            style={{ padding: "2px 6px", fontSize: 12 }}
            onClick={linkName.trim() ? confirmLink : dismissLinkPrompt}
            disabled={saving}
          >
            {linkName.trim() ? "Add" : "Skip"}
          </button>
        </div>
      )}
    </>
  );
}
