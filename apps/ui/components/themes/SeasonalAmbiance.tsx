"use client";

import { useEffect } from "react";
import { useTheme } from "@/components/shell/ThemeToggle";
import { effectEnabled, type ThemeEffectPreferences } from "@/lib/theme-effects";
import { getSeasonalAmbiancePack } from "@/lib/themes/seasonal-ambiance";
import { getThemeNow } from "@/lib/themes/presets";
import type { PublicRuntimeTheme } from "../../../../packages/shared/ui-lib/plugins/runtime-theme-contract";

const LIGHTS = Array.from({ length: 16 }, (_, index) => index);
const MOTIFS = {
  embers: "M8 1C9 6 14 7 14 11a6 6 0 0 1-12 0c0-3 2-5 4-6-1 3 0 4 1 4 2-2 1-5 1-8Z",
  petals: "M8 8C-1 8 1 0 5 2c2 1 3 4 3 6C8-1 16 1 14 5c-1 2-4 3-6 3 9 0 7 8 3 6-2-1-3-4-3-6 0 9-8 7-6 3 1-2 4-3 6-3Z",
  clover: "M8 8C0 10 0 2 4 3 2-3 12-3 11 3c6-2 7 7-1 6l2 6H9L8 8Z",
  hearts: "M8 14 2 8C-3 2 5-1 8 4c3-5 11-2 6 4Z",
  stars: "m8 0 2 6 6 2-6 2-2 6-2-6-6-2 6-2Z",
};

export function SeasonalAmbiance({
  theme, preferences, motion, visible,
}: {
  theme: PublicRuntimeTheme;
  preferences: ThemeEffectPreferences;
  motion: boolean;
  visible: boolean;
}) {
  const pack = getSeasonalAmbiancePack(theme);
  const atmosphere = Boolean(pack && effectEnabled(theme.id, preferences, "atmosphere", motion));
  const snowfall = Boolean(pack && effectEnabled(theme.id, preferences, "snowfall", motion));

  useEffect(() => {
    if (!pack) return;
    const root = document.documentElement;
    root.setAttribute("data-seasonal-ambiance", pack.id);
    return () => {
      if (root.getAttribute("data-seasonal-ambiance") === pack.id) root.removeAttribute("data-seasonal-ambiance");
      root.removeAttribute("data-seasonal-paused");
    };
  }, [pack]);

  useEffect(() => {
    document.documentElement.toggleAttribute("data-seasonal-paused", Boolean(pack) && !visible);
  }, [pack, visible]);

  if (!pack || (!atmosphere && !snowfall)) return null;

  return (
    <div data-seasonal-root={pack.id} data-seasonal-mounted="1" aria-hidden="true" className="seasonal-ambiance">
      {snowfall && <div className="seasonal-snow"><i /><i /><i /></div>}
      {!atmosphere ? null : pack.atmosphere === "lights" ? (
        <div className="seasonal-lights">
          {LIGHTS.map(index => (
            <span key={index} className="seasonal-light-drop">
              <svg viewBox="0 0 100 20" preserveAspectRatio="none" focusable="false"><path d="M0 3Q50 26 100 3" /></svg>
              <i className="seasonal-light" />
            </span>
          ))}
        </div>
      ) : <div className={`seasonal-edge seasonal-edge-${pack.atmosphere}`}>
        {LIGHTS.filter(index => index % 2 === 0).map(index => <svg key={index} viewBox="0 0 16 16" focusable="false"><path d={MOTIFS[pack.atmosphere as keyof typeof MOTIFS]} /></svg>)}
      </div>}
    </div>
  );
}

/** Lives in the sidebar flow so ornaments cannot cover a toolbar or a task. */
export function SeasonalOrnaments({ hidden }: { hidden: boolean }) {
  const { preset } = useTheme();
  const pack = getSeasonalAmbiancePack({ id: preset });
  if (hidden || !pack) return null;

  return <div className="seasonal-sidebar-ornaments" aria-hidden="true">
    <div className="seasonal-scene">
      <img src={`/seasonal/${pack.id}/scene.png`} width="192" height="192" alt="" draggable={false} />
      <img className="seasonal-scene-animation" src={`/seasonal/${pack.id}/scene-motion.png`} width="4800" height="192" alt="" draggable={false} />
    </div>
    {pack.id === "christmas" && <p className="seasonal-countdown">{christmasCountdown(getThemeNow())}</p>}
  </div>;
}

/** Counted in sleeps, so DST changes can't make it off by one. */
export function christmasCountdown(now: Date): string {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const sleeps = Math.round((new Date(now.getFullYear(), 11, 25).getTime() - today.getTime()) / 86_400_000);
  if (sleeps > 1) return `${sleeps} sleeps till Christmas`;
  if (sleeps === 1) return "1 more sleep till Christmas";
  if (sleeps === 0) return "Merry Christmas!";
  return "Happy holidays!";
}
