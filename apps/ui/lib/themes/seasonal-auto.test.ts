import { describe, expect, it } from "vitest";
import {
  overrideChristmasSeason,
  resolveChristmasSeason,
  resolveHollowSeason,
} from "../hollow-theme";

function localDate(value: string): Date {
  const [year, month, day] = value.split("-").map(Number);
  return new Date(year, month - 1, day, 12);
}

const graphite = { preset: "graphite", mode: "system" as const };

describe("Christmas December auto-switch", () => {
  it.each(["2026-12-01", "2026-12-15", "2026-12-31"])("switches on %s when no theme has been chosen", value => {
    expect(resolveChristmasSeason(localDate(value), graphite, null, true, false)).toEqual({
      selection: { preset: "christmas", mode: "system" },
      state: { year: 2026, previous: graphite, overridden: false, restored: false },
    });
  });

  it.each(["2026-11-30", "2027-01-01"])("leaves the current theme outside December: %s", value => {
    expect(resolveChristmasSeason(localDate(value), graphite, null, true, false)).toEqual({
      selection: graphite,
      state: null,
    });
  });

  it("does not switch when the user already has a saved theme", () => {
    const current = { preset: "forest", mode: "dark" as const };
    expect(resolveChristmasSeason(localDate("2026-12-15"), current, null, true, true)).toEqual({
      selection: current,
      state: null,
    });
  });

  it("does not switch when the Christmas theme is unavailable", () => {
    expect(resolveChristmasSeason(localDate("2026-12-15"), graphite, null, false, false)).toEqual({
      selection: graphite,
      state: null,
    });
  });

  it("restores the previous theme after December if the switch was automatic", () => {
    const state = { year: 2026, previous: graphite, overridden: false, restored: false };
    expect(resolveChristmasSeason(localDate("2027-01-01"), { preset: "christmas", mode: "system" }, state, true, true)).toEqual({
      selection: graphite,
      state: { ...state, restored: true },
    });
  });

  it("does not restore after December if the user overrode the season", () => {
    const state = { year: 2026, previous: graphite, overridden: true, restored: false };
    const current = { preset: "christmas", mode: "dark" as const };
    expect(resolveChristmasSeason(localDate("2027-01-01"), current, state, true, true)).toEqual({
      selection: current,
      state: { ...state, restored: true },
    });
  });

  it("marks a manual pick during December as an override, and ignores picks after the season", () => {
    const state = { year: 2026, previous: graphite, overridden: false, restored: false };
    expect(overrideChristmasSeason(localDate("2026-12-15"), state)).toEqual({ ...state, overridden: true });
    expect(overrideChristmasSeason(localDate("2027-01-02"), state)).toEqual(state);
  });

  it("does not re-apply Christmas later in the same December once the year is recorded", () => {
    const state = { year: 2026, previous: graphite, overridden: false, restored: false };
    const current = { preset: "christmas", mode: "system" as const };
    expect(resolveChristmasSeason(localDate("2026-12-20"), current, state, true, true)).toEqual({
      selection: current,
      state,
    });
  });

  it("does not change a Hollow October selection while resolving Christmas", () => {
    const current = { preset: "hollow", mode: "dark" as const };
    expect(resolveChristmasSeason(localDate("2026-10-15"), current, null, true, false)).toEqual({
      selection: current,
      state: null,
    });
    expect(resolveHollowSeason(localDate("2026-12-15"), graphite, null, true, false)).toEqual({
      selection: graphite,
      state: null,
    });
  });
});
