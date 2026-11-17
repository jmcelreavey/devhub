import { afterEach, expect, it, vi } from "vitest";
import { searchDateBounds, searchDateRangeInput } from "./search-date-range";

afterEach(() => vi.unstubAllEnvs());

it("rejects impossible dates and backwards ranges while accepting either open end", () => {
  for (const input of [{ from: "2026-02-29" }, { to: "2026-11-31" }, { from: "2026-11-05", to: "2026-11-04" }]) {
    expect(searchDateRangeInput.safeParse(input).success).toBe(false);
  }
  for (const input of [{}, { from: "2024-02-29" }, { to: "2026-11-05" }, { from: "2026-11-05", to: "2026-11-05" }]) {
    expect(searchDateRangeInput.safeParse(input).success).toBe(true);
  }
});

it("includes the whole final calendar day", () => {
  const bounds = searchDateBounds({ from: "2026-11-05", to: "2026-11-05" });
  expect(bounds.since).toBe(new Date("2026-11-05T00:00:00").getTime());
  expect(bounds.before).toBe(new Date("2026-11-06T00:00:00").getTime());
});

it("uses local calendar days across both clock changes", () => {
  vi.stubEnv("TZ", "Europe/London");
  const spring = searchDateBounds({ from: "2026-03-29", to: "2026-03-29" });
  const autumn = searchDateBounds({ from: "2026-10-25", to: "2026-10-25" });
  expect(spring.before! - spring.since!).toBe(23 * 60 * 60 * 1000);
  expect(autumn.before! - autumn.since!).toBe(25 * 60 * 60 * 1000);
});
