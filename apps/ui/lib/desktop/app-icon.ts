import { isDesktop, setDesktopIcon } from "./bridge";
import { getThemeSelectionFromDom, subscribeThemeSelection } from "@/lib/themes/presets";

/** Matches IconPicker storage sentinels. */
const DEVHUB_VALUE = "__devhub__";
const BOTTLE_VALUE = "__bottle__";

export type DesktopIconKind = "default" | "plugin" | "halloween" | "christmas" | "easter" | "stpatrick" | "valentine" | "newyear";

const SEASONAL_ICONS: Readonly<Record<string, DesktopIconKind>> = {
  hollow: "halloween",
  christmas: "christmas",
  "velvet-warren": "easter",
  "clover-room": "stpatrick",
  "love-letters": "valentine",
  "midnight-toast": "newyear",
};

/**
 * Which OS icon the current in-app logo corresponds to.
 *
 * Seasonal themes temporarily override every brand. Otherwise decorative picks keep
 * the last brand, and `__devhub__` restores the bundled mark even with a plugin.
 */
export function desktopIconKind(
  stored: string,
  hasPluginBrand: boolean = Boolean(runtimeBrandLogo),
  preset: string = "graphite",
): DesktopIconKind | null {
  if (Object.hasOwn(SEASONAL_ICONS, preset)) return SEASONAL_ICONS[preset];
  if (stored === DEVHUB_VALUE) return "default";
  if (stored === BOTTLE_VALUE || stored === "") {
    return hasPluginBrand ? "plugin" : "default";
  }
  return null;
}

async function fetchPng(url: string): Promise<Uint8Array | null> {
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50) return buf;
    const bitmap = await createImageBitmap(new Blob([buf.buffer as ArrayBuffer], { type: res.headers.get("content-type") ?? "image/webp" }));
    try {
      const canvas = document.createElement("canvas");
      canvas.width = bitmap.width; canvas.height = bitmap.height;
      const context = canvas.getContext("2d");
      if (!context) return null;
      context.drawImage(bitmap, 0, 0);
      const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/png"));
      return blob ? new Uint8Array(await blob.arrayBuffer()) : null;
    } finally { bitmap.close(); }
  } catch {
    return null;
  }
}

let runtimeBrandLogo: string | null = null;
let syncVersion = 0;

export function setDesktopBrandLogo(logo: string | null): void {
  runtimeBrandLogo = logo;
  if (typeof window !== "undefined") {
    let stored = "";
    try { stored = localStorage.getItem("devhub-logo-icon") ?? ""; } catch { /* storage is optional */ }
    void syncDesktopAppIcon(stored);
  }
}
let baseKind: DesktopIconKind = "default";

/** Sync the bootstrapped theme on mount and follow manual, seasonal and cross-tab changes. */
export function subscribeDesktopAppIcon(stored: string): () => void {
  const sync = () => { void syncDesktopAppIcon(stored); };
  sync();
  return subscribeThemeSelection(sync);
}

/** No-op in a browser tab. Failures are cosmetic — never break the picker. */
export async function syncDesktopAppIcon(stored: string): Promise<void> {
  if (typeof window === "undefined" || !isDesktop()) return;
  const version = ++syncVersion;
  baseKind = desktopIconKind(stored) ?? baseKind;
  const kind = desktopIconKind(stored, Boolean(runtimeBrandLogo), getThemeSelectionFromDom().preset) ?? baseKind;
  if (kind === "plugin") {
    const png = runtimeBrandLogo ? await fetchPng(runtimeBrandLogo) : null;
    if (version !== syncVersion) return;
    if (!png) {
      await setDesktopIcon("default");
      return;
    }
    await setDesktopIcon("plugin", png);
    return;
  }
  await setDesktopIcon(kind);
}
