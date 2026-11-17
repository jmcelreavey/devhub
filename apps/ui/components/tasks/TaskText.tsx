"use client";

import Link from "@/lib/navigation";
import { openAgentHrefInPanel } from "@/lib/agent-handoff";
import { openNoteHrefInPanel, wantsFullPage } from "@/lib/notes/open-in-panel";
import type { ReactNode } from "react";
import { parseMarkdownLinks, stripTagTokens } from "../../../../packages/shared/ui-lib/tasks/task-text";

/**
 * Task title: markdown links stay live. `#tag` tokens are not a feature
 * anymore, so they are dropped. A title that is nothing but tags keeps them
 * — an empty row would be worse.
 */
export function TaskTextContent({ text, onTextClick }: { text: string; onTextClick?: () => void }) {
  return <>{renderTaskTextNodes(text, onTextClick)}</>;
}

function renderTaskTextNodes(text: string, onTextClick?: () => void): ReactNode {
  const plain = (value: string) => onTextClick ? <button type="button" className="cursor-pointer text-left hover:underline underline-offset-2" aria-haspopup="dialog" onClick={(event) => { event.stopPropagation(); onTextClick(); }} onDoubleClick={(event) => event.stopPropagation()}>{stripTagTokens(value)}</button> : stripTagTokens(value);
  const parts = parseMarkdownLinks(text);
  if (parts.length === 0 || (parts.length === 1 && parts[0].type === "text")) {
    return plain(text);
  }
  return parts.map((part, i) => {
    if (part.type === "link" && part.url) {
      const internal = part.url.startsWith("/");
      return internal ? (
        <Link
          key={i}
          href={part.url}
          onClick={(event) => {
            event.stopPropagation();
            if (wantsFullPage(event)) return;
            if (openAgentHrefInPanel(part.url!) || openNoteHrefInPanel(part.url!)) event.preventDefault();
          }}
          className="text-accent underline underline-offset-2"
        >
          {part.text}
        </Link>
      ) : (
        <a
          key={i}
          href={part.url}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(e) => e.stopPropagation()}
          className="text-accent underline underline-offset-2"
        >
          {part.text}
        </a>
      );
    }
    return <span key={i}>{plain(part.text)}</span>;
  });
}
