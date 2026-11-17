"use client";

import { usePathname, useSearchParams } from "@/lib/navigation";
import { useEffect, useState } from "react";
import { Bot, Database, GitBranch } from "lucide-react";
import type { ReactNode } from "react";
import { NotesBrowseButton } from "@/components/notes/NotesBrowseButton";
import { TasksBrowseButton } from "@/components/tasks/TasksBrowseButton";
import { DiagramsBrowseButton } from "@/components/diagrams/DiagramsBrowseButton";
import { TerminalDockButton } from "@/components/shell/TerminalDock";
import { TopBarMoreMenu } from "@/components/shell/TopBarMoreMenu";
import { HoverTip } from "@/components/ui/HoverTip";
import { useLive } from "@/lib/hooks/use-fetch";

/**
 * Notes, tasks and diagrams are one family: side panels. They sit inline when
 * the bar has room and fold into a Panels button when it does not. Terminal
 * stays visible either way — its badge is status. The container query in
 * globals.css (`.hub-panel-actions` / `.hub-panels-menu`) shows exactly one of
 * the inline row or the menu.
 */
export function QuickActions() {
  const pathname = usePathname();
  const params = useSearchParams();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  useEffect(() => {
    const change = (event: Event) => setSidebarOpen((event as CustomEvent<boolean>).detail);
    window.addEventListener("devhub:agents-sidebar", change);
    return () => window.removeEventListener("devhub:agents-sidebar", change);
  }, []);
  const { data: connection, error } = useLive<{ connected: boolean; error?: string }>(
    "/api/agent/connection",
    {
      // TODO(event): managed-service actions need to emit; Paseo can also disconnect independently.
      refreshInterval: (data) => data?.connected ? 60_000 : 10_000,
    },
  );
  const active = pathname === "/agents" && params.get("view") !== "connection" && params.get("view") !== "usage";
  const available = connection?.connected === true && !error;
  const label = available ? "Chat" : `Chat: ${connection?.error ?? (error ? "Could not check the Paseo connection" : "Checking Paseo connection…")}`;

  return (
    <>
      <span className="hub-panel-actions">
        <NotesBrowseButton />
        <TasksBrowseButton />
        <DiagramsBrowseButton />
        <ToolPanelButton label="Git" event="devhub:git-toggle" icon={<GitBranch size={14} aria-hidden />} />
        <ToolPanelButton label="Databases" event="devhub:db-toggle" icon={<Database size={14} aria-hidden />} />
      </span>
      <TopBarMoreMenu />
      <TerminalDockButton />
      <HoverTip label={label} pos="bottom-end">
        {available ? (
          <button type="button" className="hub-icon-btn" data-active={active || sidebarOpen || undefined} aria-expanded={sidebarOpen} aria-label={label} onClick={() => window.dispatchEvent(new Event("devhub:agents-toggle"))}>
            <Bot size={14} aria-hidden />
          </button>
        ) : (
          <button type="button" className="hub-icon-btn opacity-50" data-active={active || undefined} aria-label={label} aria-disabled="true">
            <Bot size={14} aria-hidden />
          </button>
        )}
      </HoverTip>
    </>
  );
}

/** Git and Databases open as side panels, like notes and tasks. */
function ToolPanelButton({ label, event, icon }: { label: string; event: string; icon: ReactNode }) {
  return (
    <HoverTip label={label} pos="bottom-end">
      <button
        type="button"
        className="hub-icon-btn"
        onClick={() => window.dispatchEvent(new Event(event))}
        aria-label={`Open ${label} side panel`}
      >
        {icon}
      </button>
    </HoverTip>
  );
}
