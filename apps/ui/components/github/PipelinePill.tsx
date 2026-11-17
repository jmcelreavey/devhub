"use client";

import { Check, CircleDashed, X } from "lucide-react";
import { HoverTip } from "@/components/ui/HoverTip";
import { openInBrowser } from "@/lib/desktop/bridge";
import { linkedPipeline } from "@/lib/github/linked-pipeline";
import { useLinkedPrIndex } from "@/lib/github/use-linked-pr-index";
import type { LinkedPrSource } from "../../../../packages/shared/ui-lib/github/pr-review-state";
import type { GithubPrRow } from "@shared/github/pr-types";

const LABEL = { failing: "Failing", pending: "Running", passing: "Passing" } as const;

/** CI for a task's linked PR as its own pill: failing is the loud one, and a click opens the Checks tab. */
export function PipelinePill({ links, prUrl, prState }: { links?: readonly LinkedPrSource[] | null; prUrl?: string; prState?: GithubPrRow["prState"] }) {
  const pipeline = linkedPipeline(links, useLinkedPrIndex(), prUrl, prState);
  if (!pipeline) return null;
  const { state, href, label, counts } = pipeline;
  const detail = counts ? `${counts.failed} failed · ${counts.pending} running · ${counts.passed} passed` : `Pipeline ${LABEL[state].toLowerCase()}`;
  const Icon = state === "failing" ? X : state === "pending" ? CircleDashed : Check;
  return (
    <HoverTip label={`${label} checks · ${detail}`}>
      <a
        href={href}
        className="task-agent-chip pipeline-pill"
        data-entity-chip=""
        data-ci={state}
        target="_blank"
        rel="noopener noreferrer"
        aria-label={`Pipeline ${LABEL[state].toLowerCase()} on ${label}. Open checks on GitHub`}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          void openInBrowser(href);
        }}
      >
        <Icon size={11} aria-hidden />
        {LABEL[state]}
      </a>
    </HoverTip>
  );
}
