import { z } from "zod";

export interface SearchDateRange {
  from?: string;
  to?: string;
}

export const searchDateRangeInput = z.object({
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
}).refine(({ from, to }) => !from || !to || from <= to, {
  message: "From must be on or before To.",
  path: ["to"],
});

export function searchDateBounds({ from, to }: SearchDateRange): { since?: number; before?: number } {
  const end = to ? new Date(`${to}T00:00:00`) : undefined;
  // Calendar days can be 23 or 25 hours when the clocks change.
  if (end) end.setDate(end.getDate() + 1);
  return {
    since: from ? new Date(`${from}T00:00:00`).getTime() : undefined,
    before: end?.getTime(),
  };
}
