"use client";

import { Database, GitBranch, SquareArrowOutUpRight } from "lucide-react";
import type { ReactNode } from "react";
import Link from "@/lib/navigation";
import { GitHubPage, type GitHubRequest } from "@/app/git/client";
import { DbWorkspace } from "@/components/db/DbWorkspace";
import { SidePanel, SidePanelControls } from "@/components/shell/SidePanel";
import { HoverTip } from "@/components/ui/HoverTip";
import { PanelVisibilityContext } from "@/lib/hooks/panel-visibility";

/**
 * Git and Databases as panels rather than pages.
 *
 * Both are tools you dip into from whatever you were doing, and both run
 * things that take a while (a pull, a worktree removal, a long query). As a
 * page, leaving meant losing your place and the operation's result. As a
 * panel that stays mounted, closing it is minimising: the work carries on and
 * the panel reopens exactly where it was.
 */
function ToolPanel({
  open,
  onClose,
  title,
  icon,
  pageHref,
  storageKey,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  icon: ReactNode;
  pageHref: string;
  storageKey: string;
  children: ReactNode;
}) {
  return (
    <SidePanel
      open={open}
      onClose={onClose}
      storageKey={storageKey}
      defaultWidth={1000}
      minWidth={560}
      ariaLabel={title}
      keepMounted
    >
      {/* Hidden panels keep their state but stop polling. */}
      <PanelVisibilityContext.Provider value={open}>
        <div data-panel-drag-handle className="tool-panel-head">
          {icon}
          <span className="tool-panel-title">{title}</span>
          <HoverTip label={`Open ${title} as a full page`}>
            <Link href={pageHref} className="hub-icon-btn" aria-label={`Open ${title} as a full page`} onClick={onClose}>
              <SquareArrowOutUpRight size={14} aria-hidden />
            </Link>
          </HoverTip>
          <div className="ml-auto">
            <SidePanelControls closeLabel={`Minimise ${title} (it keeps running)`} />
          </div>
        </div>
        <div className="tool-panel-body">{children}</div>
      </PanelVisibilityContext.Provider>
    </SidePanel>
  );
}

export function GitOverlay({ open, onClose, request }: { open: boolean; onClose: () => void; request: GitHubRequest | null }) {
  return (
    <ToolPanel open={open} onClose={onClose} title="Git" icon={<GitBranch size={14} aria-hidden />} pageHref="/git" storageKey="git-panel-width">
      <GitHubPage request={request} />
    </ToolPanel>
  );
}

export function DbOverlay({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <ToolPanel open={open} onClose={onClose} title="Databases" icon={<Database size={14} aria-hidden />} pageHref="/db" storageKey="db-panel-width">
      <DbWorkspace />
    </ToolPanel>
  );
}
