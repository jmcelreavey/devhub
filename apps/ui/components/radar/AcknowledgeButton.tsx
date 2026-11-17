"use client";

/**
 * "I've seen this" for a radar row.
 *
 * Deliberately labelled **Seen** rather than Dismiss or Hide. The item is not
 * being deleted: it is hidden only while it stays at the level you saw it, and
 * returns if it grows. A "Dismiss" label promises permanence the behaviour does
 * not have, and the first time a dismissed row reappears the control looks
 * broken instead of clever.
 */
import { useState } from "react";
import { Check, Undo2 } from "lucide-react";
import { useToast } from "@/lib/hooks/use-toast";
import type { AckKind } from "../../../core/src/lib/radar/acknowledgements";

export interface AcknowledgeProps {
  kind: AckKind;
  id: string;
  /** The magnitude currently on screen — see the API route for why the client sends it. */
  watermark: number;
  /** Set when rendering an already-acknowledged row, to offer undo instead. */
  acknowledged?: boolean;
  label?: string;
  onDone: () => void;
}

export function AcknowledgeButton({
  kind,
  id,
  watermark,
  acknowledged = false,
  label = id,
  onDone,
}: AcknowledgeProps) {
  const [busy, setBusy] = useState(false);
  const toast = useToast();

  async function run() {
    setBusy(true);
    try {
      const res = await fetch("/api/radar/acknowledge", {
        method: acknowledged ? "DELETE" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          acknowledged ? { kind, id } : { kind, id, watermark },
        ),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({})) as { error?: string };
        throw new Error(body.error || `Couldn't save review (${res.status})`);
      }
      onDone();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't save review");
    } finally {
      setBusy(false);
    }
  }

  return (
    <button
      type="button"
      className="btn btn-ghost min-h-11 text-xs shrink-0 sm:min-h-8"
      aria-label={acknowledged ? `Undo seen for ${label}` : `Mark ${label} as seen`}
      disabled={busy}
      onClick={() => void run()}
      title={
        acknowledged
          ? "Show this again"
          : `Hide until it grows beyond ${watermark} repo${watermark === 1 ? "" : "s"}`
      }
    >
      {acknowledged ? <Undo2 size={13} /> : <Check size={13} />}
      {acknowledged ? "Undo" : "Seen"}
    </button>
  );
}
