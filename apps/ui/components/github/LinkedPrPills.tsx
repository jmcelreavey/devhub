"use client";

import { GitMerge, GitPullRequest } from "lucide-react";
import { useMemo, type MouseEvent, type PointerEvent } from "react";
import { ContextMenu, useContextMenu, type ContextMenuGroup } from "@/components/shell/ContextMenu";
import { openInBrowser } from "@/lib/desktop/bridge";
import { useLinkedPrIndex } from "@/lib/github/use-linked-pr-index";
import type { GithubPrRow } from "@shared/github/pr-types";
import {
  collectLinkedPrs,
  lookupGithubPr,
  pickPrimaryLinkedPr,
  PR_REVIEW_STATE_LABEL,
  prReviewState,
  shortPrLabel,
  type LinkedPrRef,
  type LinkedPrSource,
  type PrReviewState,
} from "../../../../packages/shared/ui-lib/github/pr-review-state";

function stopRow(event: MouseEvent | PointerEvent) {
  event.stopPropagation();
}

function prHref(pr: LinkedPrRef, row?: GithubPrRow): string {
  return row?.url || pr.href;
}

function resolveState(
  pr: LinkedPrRef,
  index: Map<string, GithubPrRow>,
  row?: GithubPrRow,
  prState?: "open" | "merged" | "closed",
): { cached?: GithubPrRow; state?: PrReviewState } {
  const cached = row && row.number === pr.number ? row : lookupGithubPr(index, pr.repo, pr.number);
  return { cached, state: prReviewState(cached, prState) };
}

export function LinkedPrPills({
  links,
  prUrl,
  prState,
  row,
  className,
}: {
  links?: readonly LinkedPrSource[] | null;
  prUrl?: string | null;
  prState?: "open" | "merged" | "closed";
  /** When the surface already has the GitHub row (PR reviews). */
  row?: GithubPrRow;
  className?: string;
}) {
  const index = useLinkedPrIndex();
  const prs = useMemo(() => {
    if (row) {
      return [{ repo: row.repo, number: row.number, href: row.url, label: shortPrLabel(row.repo, row.number) }];
    }
    return collectLinkedPrs({ links, prUrl });
  }, [links, prUrl, row]);
  const menu = useContextMenu<LinkedPrRef>();

  const resolved = useMemo(
    () => prs.map((pr) => ({ pr, ...resolveState(pr, index, row, !prUrl || pr.href === prUrl ? prState : undefined) })),
    [prs, index, row, prState, prUrl],
  );
  const primary = useMemo(
    () => pickPrimaryLinkedPr(resolved, (item) => item.state) ?? resolved[0],
    [resolved],
  );

  if (!primary) return null;

  const extras = resolved.filter((item) => item.pr !== primary.pr);
  const failing = resolved.some((item) => item.state !== "merged" && item.state !== "closed" && item.cached?.checks === "failing");
  const state = primary.state;
  const stateLabel = state ? PR_REVIEW_STATE_LABEL[state] : "PR";
  const conflicts = resolved.filter((item) => item.cached?.mergeable === "CONFLICTING" && item.state !== "merged" && item.state !== "closed");
  const conflict = conflicts[0];
  const tooltip = resolved
    .map((item) => `${item.state ? `${item.pr.label} · ${PR_REVIEW_STATE_LABEL[item.state]}` : item.pr.label}${conflicts.includes(item) ? " · Merge conflicts" : ""}`)
    .join("\n");
  const href = prHref(primary.pr, primary.cached);
  const aria = extras.length
    ? `Open ${primary.pr.label} on GitHub, ${stateLabel}. ${resolved.length} pull requests.`
    : `Open ${primary.pr.label} on GitHub, ${stateLabel}`;

  const extraGroups: ContextMenuGroup[] = extras.length
    ? [
        {
          id: "linked-prs",
          items: resolved.map((item) => ({
            id: `${item.pr.repo}#${item.pr.number}`,
            label: item.state ? `${item.pr.label} · ${PR_REVIEW_STATE_LABEL[item.state]}` : item.pr.label,
            onSelect: () => {
              void openInBrowser(prHref(item.pr, item.cached));
            },
          })),
        },
      ]
    : [];

  return (
    <ul className={`entity-link-chips linked-pr-pills ${className ?? ""}`.trim()} aria-label="Linked pull requests">
      <li>
        <a
          href={href}
          className="entity-link-chip linked-pr-pill"
          data-entity-chip=""
          data-kind="pr"
          data-review-state={state ?? "unknown"}
          data-ci={failing ? "failing" : undefined}
          target="_blank"
          rel="noopener noreferrer"
          title={tooltip}
          aria-label={aria}
          onPointerDown={stopRow}
          onClick={(event) => {
            event.preventDefault();
            stopRow(event);
            void openInBrowser(href);
          }}
        >
          <GitPullRequest size={10} aria-hidden />
          <span className="linked-pr-pill-state">{stateLabel}</span>
          {failing ? <span className="linked-pr-pill-ci" aria-label="CI failing" /> : null}
        </a>
      </li>
      {conflict ? (
        <li>
          <a
            href={prHref(conflict.pr, conflict.cached)}
            className="entity-link-chip linked-pr-pill"
            data-entity-chip=""
            data-kind="pr"
            data-merge-conflicts=""
            target="_blank"
            rel="noopener noreferrer"
            title={conflicts.map((item) => `${item.pr.label} has merge conflicts`).join("\n")}
            aria-label={`Open ${conflict.pr.label} on GitHub, merge conflicts`}
            onPointerDown={stopRow}
            onClick={(event) => {
              event.preventDefault();
              stopRow(event);
              void openInBrowser(prHref(conflict.pr, conflict.cached));
            }}
          >
            <GitMerge size={10} aria-hidden />
            <span className="linked-pr-pill-state">Conflicts</span>
          </a>
        </li>
      ) : null}
      {extras.length > 0 ? (
        <li>
          <button
            type="button"
            className="entity-link-chip entity-link-chip-more linked-pr-pill-count"
            data-entity-chip=""
            data-kind="pr"
            aria-label={`${resolved.length} pull requests`}
            title={tooltip}
            onPointerDown={stopRow}
            onClick={(event) => {
              event.preventDefault();
              stopRow(event);
              menu.openAtPoint(event.clientX, event.clientY, primary.pr, event.currentTarget);
            }}
          >
            {resolved.length}
          </button>
          <ContextMenu
            open={menu.target !== null}
            position={menu.position}
            groups={extraGroups}
            onClose={menu.close}
            label="Linked pull requests"
          />
        </li>
      ) : null}
    </ul>
  );
}
