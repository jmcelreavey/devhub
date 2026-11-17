"use client";

import { useEffect, useState } from "react";

/** What Auto does with finished work: keep it local, open a PR, or push straight to the default branch. */
export type AutoPublish = "local" | "pr" | "main";

export function autoPublishFlags(choice: AutoPublish): { createPr: boolean; pushToMain: boolean } {
  return { createPr: choice === "pr", pushToMain: choice === "main" };
}

const STORAGE_PREFIX = "devhub.autoPublish.";
const isChoice = (value: unknown): value is AutoPublish => value === "local" || value === "pr" || value === "main";

/**
 * The publish choice, remembered per repo in this browser so a repo you always ship directly
 * (say, a personal site) keeps that choice. Storage failures just fall back to "local".
 */
export function useAutoPublish(repoName?: string): [AutoPublish, (choice: AutoPublish) => void] {
  const [choice, setChoice] = useState<AutoPublish>("local");
  useEffect(() => {
    if (!repoName) return;
    try {
      const saved = window.localStorage.getItem(STORAGE_PREFIX + repoName);
      if (isChoice(saved)) setChoice(saved);
    } catch { /* storage blocked: keep the default */ }
  }, [repoName]);
  const update = (next: AutoPublish) => {
    setChoice(next);
    if (!repoName) return;
    try { window.localStorage.setItem(STORAGE_PREFIX + repoName, next); } catch { /* not remembered, still used */ }
  };
  return [choice, update];
}

const HINT: Record<AutoPublish, string> = {
  local: "Changes stay uncommitted in the checkout for you to look at.",
  pr: "Commits on a task branch and opens a PR before review and QA run.",
  main: "No PR. Once review and QA pass, DevHub commits the changed files and pushes them to the default branch. Only for repos you ship directly.",
};

export function AutoPublishChoice({ value, onChange, disabled, className = "text-xs" }: { value: AutoPublish; onChange: (choice: AutoPublish) => void; disabled?: boolean; className?: string }) {
  return (
    <div className={`grid gap-1 ${className}`}>
      <label className="flex flex-wrap items-center gap-2">
        <span>When it&apos;s done</span>
        <select className="input w-auto" value={value} disabled={disabled} onChange={(event) => onChange(event.target.value as AutoPublish)}>
          <option value="local">Keep changes local</option>
          <option value="pr">Open a PR</option>
          <option value="main">Push straight to main</option>
        </select>
      </label>
      <p className="text-text-muted">{HINT[value]}</p>
    </div>
  );
}
