import { afterEach, expect, it, vi } from "vitest";
import { replaceRuntimeThemes } from "../plugins/runtime-theme-client";
import type { PublicRuntimeTheme } from "../../../../packages/shared/ui-lib/plugins/runtime-theme-contract";
import { SEASONAL_PACKS } from "./seasonal-ambiance";
import { seasonalAudio } from "./seasonal-audio";

afterEach(() => { vi.unstubAllGlobals(); });

it("requires activation and honours mute while the browser is still resuming audio", async () => {
  const pack = SEASONAL_PACKS.christmas;
  const theme = {
    id: pack.id, plugin: "christmas", revision: "0".repeat(64), label: pack.label,
    description: pack.effects.description, dark: pack.palette.dark, light: pack.palette.light,
    effects: pack.effects,
  } as PublicRuntimeTheme;
  let resume!: () => void;
  const resumed = new Promise<void>(resolve => { resume = resolve; });
  const oscillator = vi.fn();
  const opened = vi.fn();
  const failed = vi.fn();
  class PendingAudioContext {
    state = "suspended";
    currentTime = 0;
    destination = {};
    constructor() { opened(); }
    createGain() { return { gain: { value: 0 }, connect() {}, disconnect() {} }; }
    createOscillator = oscillator;
    resume() { return resumed; }
    close() { return Promise.resolve(); }
  }
  vi.stubGlobal("window", { AudioContext: PendingAudioContext, setTimeout, clearTimeout, dispatchEvent: vi.fn() });
  replaceRuntimeThemes([theme]);
  const player = seasonalAudio(theme, failed);
  const preferences = { master: true, sound: true };
  try {
    player.configure(preferences, true, true);
    expect(opened).not.toHaveBeenCalled();
    player.configure(preferences, true, true, true);
    expect(opened).toHaveBeenCalledOnce();
    player.configure({ ...preferences, sound: false }, true, true);
    resume();
    await resumed;
    expect(oscillator).not.toHaveBeenCalled();
    expect(failed).not.toHaveBeenCalled();
  } finally {
    player.dispose();
    replaceRuntimeThemes([]);
  }
});
