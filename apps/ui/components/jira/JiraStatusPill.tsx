"use client";
import { useState, useCallback, useEffect, useId, useRef } from "react";
import { Loader2 } from "lucide-react";
import { preload } from "swr";
import { SeverityPill } from "@/components/ui/Severity";
import { statusTone } from "@/components/jira/JiraWidget";
import { HoverTip } from "@/components/ui/HoverTip";
import { defaultFetcher, useLive } from "@/lib/hooks/use-fetch";
import { useJiraTransition } from "@/lib/hooks/use-jira-transition";
import { useTransitionOverride } from "@/lib/jira/transition-state";

interface Transition {
  id: string;
  name: string;
  to: string;
}

interface JiraStatusPillProps {
  ticketKey: string;
  status: string;
  onChanged?: () => void;
  profile?: string;
}

/**
 * Colour-coded Jira status. Hover warms the transition list; click opens a
 * menu of available transitions (one request per ticket, no polling). Moves
 * are optimistic and roll back when the API errors.
 */
export function JiraStatusPill({ ticketKey, status, onChanged, profile }: JiraStatusPillProps) {
  const [open, setOpen] = useState(false);
  const [warm, setWarm] = useState(false);
  const move = useJiraTransition();
  const override = useTransitionOverride(ticketKey);
  const shown = override?.status ?? status;
  const pending = override?.pending === true;
  const menuId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const { data, error, isLoading, mutate } = useLive<{ transitions?: Transition[] }>(
    warm || open ? `/api/jira/ticket/${encodeURIComponent(ticketKey)}/transitions` : null,
    { refreshInterval: 0, dedupingInterval: 60_000, shouldRetryOnError: false },
  );
  const transitions = data?.transitions ?? [];

  const warmList = () => {
    setWarm(true);
    void preload(`/api/jira/ticket/${encodeURIComponent(ticketKey)}/transitions`, defaultFetcher).catch(() => undefined);
  };

  const apply = useCallback((transitionId: string, to: string) => {
    setOpen(false);
    void move(ticketKey, { transitionId }, { to, onChanged, profile });
  }, [ticketKey, move, onChanged, profile]);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onPointer, true);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer, true);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={rootRef} className="jira-status-pill" style={{ position: "relative", display: "inline-flex" }}>
      <HoverTip label="Change Jira status" pos="top-end">
        <button
          type="button"
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            if (!pending) setOpen((value) => !value);
          }}
          onPointerDown={(event) => event.stopPropagation()}
          onMouseEnter={warmList}
          onFocus={warmList}
          disabled={pending}
          aria-busy={pending}
          aria-haspopup="menu"
          aria-expanded={open}
          aria-controls={open ? menuId : undefined}
          aria-label={pending ? `${ticketKey} moving to ${shown}` : `Change Jira status from ${shown}`}
          style={{ border: "none", background: "none", padding: 0, cursor: pending ? "progress" : "pointer", borderRadius: 999 }}
        >
          <SeverityPill tone={statusTone(shown)}>
            {pending && <Loader2 size={10} className="animate-spin" aria-hidden />}
            {shown}
          </SeverityPill>
        </button>
      </HoverTip>
      {open ? (
        <div
          id={menuId}
          role="menu"
          aria-label={`Transitions for ${ticketKey}`}
          className="jira-status-menu"
          style={{
            position: "absolute",
            top: "calc(100% + 4px)",
            left: 0,
            zIndex: 20,
            minWidth: 160,
            padding: 4,
            borderRadius: 8,
            border: "1px solid var(--border)",
            background: "var(--bg-elevated)",
            boxShadow: "var(--shadow-menu, 0 8px 24px rgba(0,0,0,.24))",
          }}
        >
          {isLoading && !data ? <p className="px-2 py-1.5 text-xs text-text-subtle">Loading transitions…</p> : null}
          {error ? (
            <button type="button" role="menuitem" className="btn btn-ghost text-xs" onClick={() => void mutate()}>
              Couldn’t load transitions. Retry
            </button>
          ) : null}
          {!isLoading && !error && transitions.length === 0 ? (
            <p className="px-2 py-1.5 text-xs text-text-subtle">No transitions available.</p>
          ) : null}
          {transitions.map((item) => (
            <button
              key={item.id}
              type="button"
              role="menuitem"
              className="jira-status-menu-item"
              title={item.name !== item.to ? `${item.to} (${item.name})` : item.to}
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                apply(item.id, item.to);
              }}
              style={{
                display: "block",
                width: "100%",
                textAlign: "left",
                border: "none",
                background: "none",
                borderRadius: 6,
                padding: "6px 8px",
                fontSize: 12,
                color: "var(--text)",
                cursor: "pointer",
              }}
            >
              {item.to}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
