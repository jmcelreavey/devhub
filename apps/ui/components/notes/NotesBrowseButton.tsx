"use client";

import { FolderOpen } from "lucide-react";
import { useShortcutLabel } from "@/lib/hooks/use-modifier-key";
import { preloadNotesPanel } from "@/lib/panels/preload-side-panels";
import { HoverTip } from "@/components/ui/HoverTip";

export function NotesBrowseButton() {
  const label = useShortcutLabel();
  return (
    <HoverTip label={`Notes (${label("O", true)})`} pos="bottom-end">
      <button
        type="button"
        className="hub-icon-btn"
        onPointerEnter={preloadNotesPanel}
        onFocus={preloadNotesPanel}
        onClick={() => window.dispatchEvent(new Event("devhub:notes-toggle"))}
        aria-label="Open notes side panel"
      >
        <FolderOpen size={14} aria-hidden />
      </button>
    </HoverTip>
  );
}
