"use client";

import { createContext, useContext } from "react";

export interface WorkHeader {
  /** Where the board puts its status (Auto, refresh, settings) on the Work page's header row. Null until mounted. */
  slot: HTMLElement | null;
  /** The same place for the PR reviews tab's status, shown only while that tab is open. */
  reviewsSlot?: HTMLElement | null;
  /** Opens the Jira intake view. Absent when Jira is not connected. */
  openJira?: () => void;
}

/**
 * The Work page's header row, offered to the board it embeds. The standalone
 * Storyboard page provides none, so the board keeps its status in its own toolbar.
 */
export const WorkHeaderContext = createContext<WorkHeader | null>(null);

export function useWorkHeader(): WorkHeader | null {
  return useContext(WorkHeaderContext);
}
