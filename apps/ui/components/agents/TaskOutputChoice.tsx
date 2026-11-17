"use client";

import { useId } from "react";
import type { TaskOutputFormat } from "@shared/ui-lib/tasks/output-format";

export function TaskOutputChoice({ value, onChange, disabled }: { value: TaskOutputFormat; onChange: (value: TaskOutputFormat) => void; disabled?: boolean }) {
  const descriptionId = useId();
  return <div className="space-y-1 text-sm">
    <label className="flex items-center gap-2">
      <input type="checkbox" checked={value === "webpage"} disabled={disabled} aria-describedby={descriptionId} onChange={(event) => onChange(event.target.checked ? "webpage" : "notes")} />
      Output notes as a webpage
    </label>
    <p id={descriptionId} className="text-xs text-text-muted">Save the detailed report as portable HTML, link it from the task note and open it in your browser. Workflow status and checks stay in Notes.</p>
  </div>;
}
