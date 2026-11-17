import { describe, expect, it } from "vitest";
import { applySeasonalPreset, contrastRatio, seasonalPaletteContrastIssues, SEASONAL_PACKS, themeNeedsContentMask } from "./seasonal-ambiance";
import type { PublicRuntimeTheme } from "../../../../packages/shared/ui-lib/plugins/runtime-theme-contract";

describe("seasonal ambiance", () => {
  it("keeps seasonal text and status colours at WCAG AA against surfaces", () => {
    for (const pack of Object.values(SEASONAL_PACKS)) expect(seasonalPaletteContrastIssues(pack), pack.id).toEqual([]);
    expect(contrastRatio(SEASONAL_PACKS.christmas.palette.dark.text, SEASONAL_PACKS.christmas.palette.dark.bg)).toBeGreaterThanOrEqual(4.5);
  });

  it("adds the picker emoji and festive swatches without changing other presets", () => {
    const christmas = applySeasonalPreset({
      id: "christmas",
      label: "The Mistletoe Workshop (Christmas)",
      darkSwatch: "#121b17",
      lightSwatch: "#f5f4ed",
      darkAccent: "#a8dcb8",
      lightAccent: "#285b3a",
    });
    expect(christmas.label).toBe("The Mistletoe Workshop (Christmas) 🎄");
    expect(christmas.darkSwatch).toBe(SEASONAL_PACKS.christmas.palette.dark.bg);
    expect(christmas.darkAccent).toBe(SEASONAL_PACKS.christmas.palette.dark.accent);
    const graphite = applySeasonalPreset({ id: "graphite", label: "Graphite", darkSwatch: "#111", lightSwatch: "#fff" });
    expect(graphite.label).toBe("Graphite");
    expect(graphite.darkSwatch).toBe("#111");
  });

  it("masks only readable or room scenes, not edge ornaments", () => {
    const base = { staticLayers: [{ placement: "ornament" }, { placement: "top" }, { placement: "canopy" }] };
    expect(themeNeedsContentMask(base as PublicRuntimeTheme)).toBe(false);
    expect(themeNeedsContentMask({ readableScene: true } as PublicRuntimeTheme)).toBe(true);
    expect(themeNeedsContentMask({ staticLayers: [{ placement: "room-left" }] } as PublicRuntimeTheme)).toBe(true);
  });
});
