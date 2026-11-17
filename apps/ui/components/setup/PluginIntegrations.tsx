"use client";

import { useState } from "react";
import { RuntimeSlotView, useRuntimeSlots } from "@/components/plugins/RuntimeSlots";
import { FetchError } from "@/components/ui/FetchError";
import { SkeletonRows } from "@/components/ui/SkeletonRows";

export function PluginIntegrations() {
  const catalog = useRuntimeSlots("setup");
  const [loaded, setLoaded] = useState<Record<string, boolean>>({});
  if (catalog.error || catalog.invalid) return <FetchError message="Couldn't load plugin integrations." onRetry={() => void catalog.mutate()} />;
  if (catalog.isLoading) return <div className="mb-4" aria-label="Loading plugin integrations"><SkeletonRows count={1} height={40} /></div>;
  return <div className="space-y-3 mb-4">{catalog.slots.map((entry) => {
    const key = `${entry.plugin}/${entry.id}/${entry.revision}`;
    return <details key={key} className="card" onToggle={(event) => {
      if (event.currentTarget.open) setLoaded((current) => current[key] ? current : { ...current, [key]: true });
    }}>
      <summary className="cursor-pointer px-4 py-3 text-sm font-medium">
        {entry.label}<span className="ml-2 text-xs font-normal text-text-subtle">Optional integration</span>
      </summary>
      {loaded[key] && <div className="card-body border-t border-border"><RuntimeSlotView entry={entry} context={{ location: "setup" }} /></div>}
    </details>;
  })}</div>;
}
