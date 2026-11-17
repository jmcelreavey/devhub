"use client";

import { useEffect } from "react";
import { usePathname, useSearchParams } from "@/lib/navigation";
import { flushUiContext, startUiContextPublisher } from "@/lib/ui-context/publisher";

/**
 * Publishes a cheap text snapshot of the current DevHub view so MCP tools
 * can answer "this" / "here" / "these notes" without a screenshot.
 */
export function UiContextPublisher() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const href = `${pathname}${searchParams.toString() ? `?${searchParams.toString()}` : ""}`;

  useEffect(() => startUiContextPublisher(), []);
  useEffect(() => { flushUiContext(); }, [href]);
  return null;
}
