import type { PublicRuntimeTheme } from "../../../../packages/shared/ui-lib/plugins/runtime-theme-contract";
import type { ThemePresetMeta } from "./presets-types";
import type { PluginThemeEffects } from "@shared/themes/effects-types";

/** Host-owned seasonal artwork and effects share the same lifecycle and accessibility rules. */
export interface SeasonalAmbiancePack {
  id: string;
  label: string;
  atmosphere: "lights" | "embers" | "petals" | "clover" | "hearts" | "stars";
  chime: readonly number[];
  music?: "carols";
  brand: { dark: string; light: string };
  palette: Record<"dark" | "light", Record<string, string>>;
  /** Pack-only CSS variables (for example `xmas-red`), merged after the palette. */
  festive?: Record<"dark" | "light", Record<string, string>>;
  effects: PluginThemeEffects;
}

/** Shared base for the quieter seasonal packs; Christmas has its own brighter palette below. */
const SEASONAL_BASE_PALETTE = {
  dark: {
    bg: "#0c1611",
    "bg-sidebar": "#09110d",
    "bg-surface": "#15231c",
    "bg-elevated": "#1c2d24",
    "bg-overlay": "#24362c",
    border: "#3d5a48",
    "border-muted": "#2a3f34",
    text: "#f6f3ea",
    "text-muted": "#d5d0c3",
    "text-subtle": "#c4beae",
    "control-border": "#c4beae",
    info: "#b4ccd3",
    accent: "#e0b45a",
    "accent-hover": "#f0c878",
    "accent-text": "#e8c36a",
    "accent-text-hover": "#f3d68a",
    "accent-dim": "rgba(224, 180, 90, 0.18)",
    "accent-fg": "#1a1408",
    success: "#6dbe7a",
    "success-dim": "rgba(109, 190, 122, 0.16)",
    warning: "#e8b86d",
    "warning-dim": "rgba(232, 184, 109, 0.16)",
    danger: "#e87070",
    "danger-dim": "rgba(224, 86, 86, 0.16)",
  },
  light: {
    bg: "#f5f1e8",
    "bg-sidebar": "#e8eee6",
    "bg-surface": "#fffdf8",
    "bg-elevated": "#edf0e9",
    "bg-overlay": "#e2e8dd",
    border: "#98a899",
    "border-muted": "#c2cdc2",
    text: "#17251b",
    "text-muted": "#344c3b",
    "text-subtle": "#455d4b",
    "control-border": "#657d6b",
    info: "#264f78",
    accent: "#8a5a12",
    "accent-hover": "#6b4a12",
    "accent-text": "#8a5a12",
    "accent-text-hover": "#6b4a12",
    "accent-dim": "rgba(138, 90, 18, 0.14)",
    "accent-fg": "#fffdf8",
    success: "#1f6b38",
    "success-dim": "rgba(31, 107, 56, 0.14)",
    warning: "#7a4e0b",
    "warning-dim": "rgba(122, 78, 11, 0.14)",
    danger: "#9b1c28",
    "danger-dim": "rgba(155, 28, 40, 0.14)",
  },
} as const;

/**
 * Christmas is the loud one: Santa red, snow white and tinsel gold, with the
 * sidebar painted red. The accent stays gold so primary actions never read as
 * destructive; the `xmas-*` tokens carry the extra colour into stripes, lights
 * and icons, and `xmas-side-*` (in CHRISTMAS_FESTIVE) retint text inside the red sidebar.
 */
const CHRISTMAS_PALETTE = {
  dark: {
    bg: "#170a0e",
    "bg-sidebar": "#a50f22",
    "bg-surface": "#241016",
    "bg-elevated": "#2f141c",
    "bg-overlay": "#3d1922",
    border: "#6e3240",
    "border-muted": "#43202a",
    text: "#fff6f3",
    "text-muted": "#f0d8d5",
    "text-subtle": "#e2c2be",
    "control-border": "#e2c2be",
    info: "#9fdcff",
    accent: "#ffc53d",
    "accent-hover": "#ffd76e",
    "accent-text": "#ffcf5c",
    "accent-text-hover": "#ffe08f",
    "accent-dim": "rgba(255, 197, 61, 0.18)",
    "accent-fg": "#2a1a00",
    success: "#6ee39a",
    "success-dim": "rgba(110, 227, 154, 0.16)",
    warning: "#ffa65c",
    "warning-dim": "rgba(255, 166, 92, 0.16)",
    danger: "#ff8a80",
    "danger-dim": "rgba(255, 138, 128, 0.16)",
  },
  light: {
    bg: "#fffaf7",
    "bg-sidebar": "#d0102c",
    "bg-surface": "#ffffff",
    "bg-elevated": "#fbf1ee",
    "bg-overlay": "#f5e3df",
    border: "#d4b0aa",
    "border-muted": "#ecd7d2",
    text: "#2a1215",
    "text-muted": "#57323a",
    "text-subtle": "#6b4048",
    "control-border": "#8a5a62",
    info: "#175e8c",
    accent: "#9a5b00",
    "accent-hover": "#7d4900",
    "accent-text": "#8f5400",
    "accent-text-hover": "#6e4000",
    "accent-dim": "rgba(224, 161, 0, 0.18)",
    "accent-fg": "#ffffff",
    success: "#157a42",
    "success-dim": "rgba(21, 122, 66, 0.14)",
    warning: "#a14a00",
    "warning-dim": "rgba(161, 74, 0, 0.14)",
    danger: "#b0122b",
    "danger-dim": "rgba(176, 18, 43, 0.12)",
  },
} as const;

/** Extra Christmas-only tokens; emitted as CSS variables but kept out of the theme schema. */
const CHRISTMAS_FESTIVE = {
  dark: {
    "xmas-red": "#ff3347",
    "xmas-red-deep": "#c8102e",
    "xmas-gold": "#ffc53d",
    "xmas-snow": "#fff6f0",
    "xmas-ice": "#9fdcff",
    "xmas-stripe": "#fff6f0",
    "xmas-selection": "#c8102e",
    "xmas-title-end": "#ff6b78",
    "xmas-foil-hi": "#ffe38f",
    "xmas-foil-lo": "#f2a516",
    "xmas-foil-ink": "#2a1a00",
    "xmas-flake": "rgba(255, 255, 255, 0.92)",
    "xmas-star": "rgba(255, 255, 255, 0.2)",
    "xmas-aurora-1": "rgba(255, 51, 71, 0.22)",
    "xmas-aurora-2": "rgba(255, 197, 61, 0.12)",
    "xmas-aurora-3": "rgba(200, 16, 46, 0.2)",
    "xmas-side-text": "#ffffff",
    "xmas-side-muted": "#fff0ee",
    "xmas-side-subtle": "#ffe6e2",
    "xmas-side-line": "rgba(255, 255, 255, 0.22)",
    "xmas-side-hover": "rgba(255, 255, 255, 0.12)",
    "xmas-side-active": "rgba(255, 255, 255, 0.2)",
    "xmas-side-glow": "rgba(255, 255, 255, 0.10)",
    "xmas-side-shade": "rgba(60, 0, 10, 0.35)",
  },
  light: {
    "xmas-red": "#d0102c",
    "xmas-red-deep": "#a50f22",
    "xmas-gold": "#e9a800",
    "xmas-snow": "#ffffff",
    "xmas-ice": "#2b9be0",
    "xmas-stripe": "#ffffff",
    "xmas-selection": "#c8102e",
    "xmas-title-end": "#c8102e",
    "xmas-foil-hi": "#ffdd7a",
    "xmas-foil-lo": "#f0a800",
    "xmas-foil-ink": "#2a1a00",
    "xmas-flake": "rgba(96, 156, 206, 0.6)",
    "xmas-star": "rgba(208, 16, 44, 0.13)",
    "xmas-aurora-1": "rgba(208, 16, 44, 0.09)",
    "xmas-aurora-2": "rgba(233, 168, 0, 0.11)",
    "xmas-aurora-3": "rgba(43, 155, 224, 0.06)",
    "xmas-side-text": "#ffffff",
    "xmas-side-muted": "#fff0ee",
    "xmas-side-subtle": "#ffe6e2",
    "xmas-side-line": "rgba(255, 255, 255, 0.28)",
    "xmas-side-hover": "rgba(255, 255, 255, 0.14)",
    "xmas-side-active": "rgba(255, 255, 255, 0.22)",
    "xmas-side-glow": "rgba(255, 255, 255, 0.14)",
    "xmas-side-shade": "rgba(90, 0, 15, 0.3)",
  },
} as const;

export const SEASONAL_PACKS: Record<string, SeasonalAmbiancePack> = {
  christmas: {
    id: "christmas",
    label: "The Mistletoe Workshop (Christmas) 🎄",
    atmosphere: "lights",
    chime: [79, 83, 86],
    music: "carols",
    brand: {
      dark: "/seasonal/christmas/mark.png",
      light: "/seasonal/christmas/mark.png",
    },
    palette: CHRISTMAS_PALETTE,
    festive: CHRISTMAS_FESTIVE,
    effects: {
      title: "The Mistletoe Workshop",
      description: "Santa red, snow white, tinsel gold and a lot of Christmas cheer.",
      mark: "brand",
      taskMessage: "Done! Another one under the tree.",
      mergeMessage: "Merged! Ho ho ho.",
      effects: [
        { id: "atmosphere", label: "Twinkling fairy lights", description: "Multicolour lights along the window edge that softly twinkle. They hold still when motion is reduced.", group: "Atmosphere", reducedMotion: "static", default: true },
        { id: "snowfall", label: "Gentle snowfall", description: "Snow drifting around the edges of the window. The middle stays clear for reading.", group: "Atmosphere", reducedMotion: "off", default: true },
        { id: "ornaments", label: "Little Christmas workshop", description: "A snowy workshop and a countdown to Christmas in the sidebar. Hover for a little chimney smoke.", group: "Atmosphere", reducedMotion: "static", default: true },
        { id: "celebrations", label: "All wrapped up", description: "A burst of baubles and stars for completed tasks and merged PRs.", group: "Feedback", reducedMotion: "off", default: true },
        { id: "cursor", label: "Snowflake pointer", description: "A snowflake cursor with a colourful trail, and a sprinkle of sparkles when you click a button. Hold either mouse button over empty space and move to make it snow. Keeps editors and terminals native.", group: "Pointer", reducedMotion: "off", default: true },
        { id: "sound", label: "Christmas music box", description: "Soft arrangements of We Wish You a Merry Christmas and Silent Night. Pauses when you leave the tab.", group: "Extras", reducedMotion: "unchanged", default: false },
      ],
    },
  },
};

interface SeasonalPackOptions {
  id: string;
  label: string;
  title: string;
  description: string;
  atmosphere: SeasonalAmbiancePack["atmosphere"];
  atmosphereLabel: string;
  scene: string;
  animation: string;
  completion: string;
  chime: readonly number[];
  dark: Record<string, string>;
  light: Record<string, string>;
}

function seasonalPack(options: SeasonalPackOptions): SeasonalAmbiancePack {
  const { id, title, description, scene, animation } = options;
  return {
    id, label: options.label, atmosphere: options.atmosphere, chime: options.chime,
    brand: { dark: `/seasonal/${id}/mark.png`, light: `/seasonal/${id}/mark.png` },
    palette: {
      dark: { ...SEASONAL_BASE_PALETTE.dark, danger: "#f08383", ...options.dark },
      light: { ...SEASONAL_BASE_PALETTE.light, ...options.light },
    },
    effects: {
      title, description, mark: "brand", taskMessage: options.completion, mergeMessage: "Merged. Nicely done.",
      effects: [
        { id: "atmosphere", label: options.atmosphereLabel, description: "A small seasonal detail along the window edge.", group: "Atmosphere", reducedMotion: "static", default: true },
        { id: "ornaments", label: scene, description: `A little scene in the sidebar. Hover for ${animation}.`, group: "Atmosphere", reducedMotion: "static", default: true },
        { id: "celebrations", label: "Finishing touches", description: "A small seasonal mark for completed tasks and merged PRs.", group: "Feedback", reducedMotion: "off", default: true },
        { id: "cursor", label: "Seasonal pointer", description: "A matching pointer and short trail. Keeps text and resize cursors, editors and terminals native.", group: "Pointer", reducedMotion: "off", default: true },
        { id: "sound", label: "Completion chime", description: "A quiet chime when a task is finished or a PR is merged.", group: "Extras", reducedMotion: "unchanged", default: false },
      ],
    },
  };
}

const ADDITIONAL_SEASONAL_PACKS: SeasonalPackOptions[] = [
  {
    id: "hollow", label: "Hollow (Halloween) 🎃", title: "The candlelit hollow",
    description: "Plum shadows, old copper and a light in the window.", atmosphere: "embers", atmosphereLabel: "Lantern embers",
    scene: "The crooked cottage", animation: "a little lantern light", completion: "Done. One less thing haunting you.", chime: [72, 75, 79],
    dark: { bg: "#17121d", "bg-sidebar": "#110d16", "bg-surface": "#241c2c", "bg-elevated": "#302438", "bg-overlay": "#3c2e46", border: "#67516f", "border-muted": "#44344f", accent: "#edb975", "accent-hover": "#f6cd97", "accent-text": "#f0c68d", "accent-text-hover": "#ffe0b8", "accent-dim": "rgba(237,185,117,0.16)", "accent-fg": "#211523" },
    light: { bg: "#f3ede5", "bg-sidebar": "#e8dfd8", "bg-surface": "#fffaf3", "bg-elevated": "#eee5df", "bg-overlay": "#e3d6d2", text: "#2c2031", "text-muted": "#544457", "text-subtle": "#66536a", border: "#a897a8", "border-muted": "#d3c6d0", accent: "#81441c", "accent-hover": "#633013", "accent-text": "#81441c", "accent-text-hover": "#633013", "accent-dim": "rgba(129,68,28,0.10)" },
  },
  {
    id: "velvet-warren", label: "The Velvet Warren (Easter) 🐣", title: "The Velvet Warren",
    description: "Lilac ink, butter-yellow light and a little spring garden.", atmosphere: "petals", atmosphereLabel: "Pressed petals",
    scene: "The spring burrow", animation: "a little spring breeze", completion: "Done. Room for something new.", chime: [77, 81, 84],
    dark: { bg: "#1c1725", "bg-sidebar": "#15111d", "bg-surface": "#282032", "bg-elevated": "#342a40", "bg-overlay": "#41354e", border: "#665575", "border-muted": "#443750", accent: "#d7bee9", "accent-hover": "#e6d2f3", "accent-text": "#dfc9ef", "accent-text-hover": "#f2e4fa", "accent-dim": "rgba(215,190,233,0.14)", "accent-fg": "#291d32" },
    light: { bg: "#f7f1f8", "bg-sidebar": "#eee5f1", "bg-surface": "#fffafd", "bg-elevated": "#f0e8f3", "bg-overlay": "#e6dbeb", text: "#2e2235", "text-muted": "#56455f", "text-subtle": "#685572", border: "#afa0b9", "border-muted": "#d7cadf", accent: "#71498b", "accent-hover": "#56356c", "accent-text": "#71498b", "accent-text-hover": "#56356c", "accent-dim": "rgba(113,73,139,0.10)" },
  },
  {
    id: "clover-room", label: "The Clover Room (St Patrick’s Day) ☘️", title: "The Clover Room",
    description: "Emerald glass, limestone paper and a touch of brass.", atmosphere: "clover", atmosphereLabel: "Clover leaves",
    scene: "The clover garden", animation: "a gentle garden breeze", completion: "Done. A little good fortune.", chime: [74, 78, 81],
    dark: { bg: "#101b17", "bg-sidebar": "#0b1410", "bg-surface": "#192b22", "bg-elevated": "#24392d", "bg-overlay": "#304737", border: "#55735d", "border-muted": "#354f3d", accent: "#bed59a", "accent-hover": "#d2e4b3", "accent-text": "#c7dfa4", "accent-text-hover": "#e1efc6", "accent-dim": "rgba(190,213,154,0.14)", "accent-fg": "#182416" },
    light: { bg: "#f3f3e9", "bg-sidebar": "#e5ecdf", "bg-surface": "#fffdf4", "bg-elevated": "#eaf0e1", "bg-overlay": "#dde7d2", border: "#99aa8e", "border-muted": "#c8d4bc", accent: "#386436", "accent-hover": "#274a26", "accent-text": "#386436", "accent-text-hover": "#274a26", "accent-dim": "rgba(56,100,54,0.10)" },
  },
  {
    id: "love-letters", label: "Love Letters (Valentine’s Day) 💌", title: "Love Letters",
    description: "Rose ink, warm stationery and a wax seal.", atmosphere: "hearts", atmosphereLabel: "Paper hearts",
    scene: "The letter desk", animation: "a little candlelight", completion: "Done. Sealed with care.", chime: [72, 76, 83],
    dark: { bg: "#21151c", "bg-sidebar": "#190f15", "bg-surface": "#30212a", "bg-elevated": "#3d2c36", "bg-overlay": "#4b3743", border: "#785869", "border-muted": "#503a47", accent: "#e8abbc", "accent-hover": "#f2c2ce", "accent-text": "#efbbca", "accent-text-hover": "#ffe0e8", "accent-dim": "rgba(232,171,188,0.14)", "accent-fg": "#311724" },
    light: { bg: "#fbf0ed", "bg-sidebar": "#f0e2e3", "bg-surface": "#fffbf6", "bg-elevated": "#f5e6e7", "bg-overlay": "#ebd8dc", text: "#35222b", "text-muted": "#60434f", "text-subtle": "#73535f", border: "#b99aa6", "border-muted": "#dfc8d0", accent: "#98465f", "accent-hover": "#793449", "accent-text": "#98465f", "accent-text-hover": "#793449", "accent-dim": "rgba(152,70,95,0.10)" },
  },
  {
    id: "midnight-toast", label: "The Midnight Toast (New Year) ✨", title: "The Midnight Toast",
    description: "Midnight blue, champagne gold and a fresh page.", atmosphere: "stars", atmosphereLabel: "Midnight stars",
    scene: "The midnight clock", animation: "a little golden sparkle", completion: "Done. Here’s to the next one.", chime: [74, 78, 85],
    dark: { bg: "#101622", "bg-sidebar": "#0b101a", "bg-surface": "#1a2332", "bg-elevated": "#253044", "bg-overlay": "#323e55", border: "#52627d", "border-muted": "#34425a", text: "#f3f2ed", "text-muted": "#cdd2df", "text-subtle": "#b6c0d1", accent: "#e1c486", "accent-hover": "#f0d7a3", "accent-text": "#ead39f", "accent-text-hover": "#fff0c9", "accent-dim": "rgba(225,196,134,0.14)", "accent-fg": "#201b12" },
    light: { bg: "#f4f2ec", "bg-sidebar": "#e7e9ee", "bg-surface": "#fffdf6", "bg-elevated": "#ebedf1", "bg-overlay": "#dfe3ea", text: "#202b3e", "text-muted": "#42516a", "text-subtle": "#53637b", border: "#9da9bd", "border-muted": "#c9d0dc", accent: "#80602a", "accent-hover": "#62471b", "accent-text": "#80602a", "accent-text-hover": "#62471b", "accent-dim": "rgba(128,96,42,0.10)" },
  },
];
for (const options of ADDITIONAL_SEASONAL_PACKS) SEASONAL_PACKS[options.id] = seasonalPack(options);

export function getSeasonalAmbiancePack(theme: { id: string } | null | undefined): SeasonalAmbiancePack | null {
  return theme ? SEASONAL_PACKS[theme.id] ?? null : null;
}

export function seasonalBrandAssetUrl(theme: PublicRuntimeTheme | { id: string }, mode: "dark" | "light"): string | undefined {
  return getSeasonalAmbiancePack(theme)?.brand[mode];
}

export function seasonalPalette(theme: PublicRuntimeTheme | { id: string }, mode: "dark" | "light"): Record<string, string> | undefined {
  const pack = getSeasonalAmbiancePack(theme);
  return pack ? { ...pack.palette[mode], ...pack.festive?.[mode] } : undefined;
}

export function applySeasonalPreset<T extends Pick<ThemePresetMeta, "id" | "label" | "darkSwatch" | "lightSwatch"> & { darkAccent?: string; lightAccent?: string }>(preset: T): T {
  const pack = getSeasonalAmbiancePack(preset);
  if (!pack) return preset;
  return {
    ...preset,
    label: pack.label,
    darkSwatch: pack.palette.dark.bg,
    lightSwatch: pack.palette.light.bg,
    darkAccent: pack.palette.dark.accent,
    lightAccent: pack.palette.light.accent,
  };
}

function channel(value: number): number {
  const c = value / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

export function relativeLuminance(hex: string): number {
  const raw = hex.replace("#", "");
  const n = parseInt(raw, 16);
  const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

export function contrastRatio(a: string, b: string): number {
  const first = relativeLuminance(a), second = relativeLuminance(b);
  const hi = Math.max(first, second), lo = Math.min(first, second);
  return (hi + 0.05) / (lo + 0.05);
}

/** Text and status tokens must be WCAG AA against their surfaces. */
export function seasonalPaletteContrastIssues(pack: SeasonalAmbiancePack = SEASONAL_PACKS.christmas): string[] {
  const issues: string[] = [];
  for (const mode of ["dark", "light"] as const) {
    const p = pack.palette[mode];
    const surfaces = [p.bg, p["bg-surface"], p["bg-elevated"]];
    for (const token of ["text", "text-muted", "text-subtle", "accent-text", "success", "warning", "danger"] as const) {
      const worst = Math.min(...surfaces.map(surface => contrastRatio(p[token], surface)));
      if (worst < 4.5) issues.push(`${mode} ${token} ${worst.toFixed(2)}`);
    }
    if (contrastRatio(p["accent-fg"], p.accent) < 4.5) issues.push(`${mode} accent-fg ${contrastRatio(p["accent-fg"], p.accent).toFixed(2)}`);
  }
  return issues;
}

/** Readable scenes and room layers need a content mask; edge ornaments do not. */
export function themeNeedsContentMask(theme: PublicRuntimeTheme): boolean {
  return Boolean(theme.readableScene || theme.staticLayers?.some(layer => layer.placement.startsWith("room")));
}
