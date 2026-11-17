"use client";

import { useState } from "react";
import { createOrOpenVaultNote } from "@/lib/create-vault-note";
import { useToast } from "@/lib/hooks/use-toast";
import { useRouter } from "@/lib/navigation";

const PERSONAL_RADAR_MARKDOWN = `# Personal technology radar

Keep each decision as a bullet under one of these headings. Include a reason and a review date where useful.

## Adopt
Use by default for new work.

## Trial
Try on a small project before committing to wider use.

## Assess
Investigate before deciding whether to try it.

## Hold
Avoid for new work for now. Record why and when to reconsider.
`;

export function PersonalRadarNoteAction({ exists }: { exists?: boolean }) {
  const [busy, setBusy] = useState(false);
  const router = useRouter();
  const toast = useToast();

  async function open() {
    setBusy(true);
    try {
      const note = await createOrOpenVaultNote({ path: "radar/personal-radar", markdown: PERSONAL_RADAR_MARKDOWN });
      router.push(note.href);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't open personal radar");
    } finally {
      setBusy(false);
    }
  }

  return (
    <button type="button" className="btn btn-ghost min-h-11 text-xs sm:min-h-8" disabled={busy} onClick={() => void open()}>
      {busy ? "Opening…" : exists === false ? "Create personal radar" : exists ? "Edit technology choices" : "Open personal radar"}
    </button>
  );
}
