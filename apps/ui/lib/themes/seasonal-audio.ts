import { effectEnabled, type ThemeEffectPreferences } from "../theme-effects";
import { getSeasonalAmbiancePack } from "./seasonal-ambiance";
import type { PublicRuntimeTheme } from "../../../../packages/shared/ui-lib/plugins/runtime-theme-contract";

type Note = readonly [pitch: number, beats: number];
interface Bar { melody: readonly Note[]; chord: readonly number[] }
interface Carol { tempo: number; beats: number; bars: readonly Bar[] }
interface ScoreNote { pitch: number; time: number; duration: number; volume: number }

// Public-domain melodies, arranged here for a small music box and quiet arpeggios.
const CAROLS: readonly Carol[] = [
  { tempo: 92, beats: 3, bars: [
    { melody: [[67, 1], [67, .5], [69, .5], [67, .5], [66, .5]], chord: [43, 50, 59] },
    { melody: [[64, 1], [64, 1], [64, 1]], chord: [48, 55, 60] },
    { melody: [[69, 1], [69, .5], [71, .5], [69, .5], [67, .5]], chord: [45, 52, 61] },
    { melody: [[66, 1], [62, 1], [62, 1]], chord: [50, 57, 62] },
    { melody: [[71, 1], [71, .5], [72, .5], [71, .5], [69, .5]], chord: [47, 54, 62] },
    { melody: [[67, 1], [64, 1], [62, .5], [62, .5]], chord: [48, 55, 64] },
    { melody: [[64, 1], [69, 1], [66, 1]], chord: [50, 57, 60] },
    { melody: [[67, 3]], chord: [43, 50, 59] },
    { melody: [[62, 1], [67, 1], [67, 1]], chord: [43, 50, 59] },
    { melody: [[67, 1], [66, 2]], chord: [50, 57, 62] },
    { melody: [[66, 1], [67, 1], [66, 1]], chord: [50, 57, 60] },
    { melody: [[64, 1], [62, 2]], chord: [43, 50, 59] },
    { melody: [[69, 1], [71, 1], [69, 1]], chord: [45, 52, 61] },
    { melody: [[67, 1], [74, 1], [62, .5], [62, .5]], chord: [47, 55, 62] },
    { melody: [[64, 1], [69, 1], [66, 1]], chord: [50, 57, 60] },
    { melody: [[67, 3]], chord: [43, 50, 59] },
  ] },
  { tempo: 76, beats: 3, bars: [
    { melody: [[67, 1.5], [69, .5], [67, 1]], chord: [48, 55, 64] },
    { melody: [[64, 3]], chord: [48, 55, 64] },
    { melody: [[67, 1.5], [69, .5], [67, 1]], chord: [48, 55, 64] },
    { melody: [[64, 3]], chord: [48, 55, 64] },
    { melody: [[74, 2], [74, 1]], chord: [43, 55, 62] },
    { melody: [[71, 3]], chord: [43, 55, 62] },
    { melody: [[72, 2], [72, 1]], chord: [48, 55, 64] },
    { melody: [[67, 3]], chord: [48, 55, 64] },
    { melody: [[69, 2], [69, 1]], chord: [41, 53, 60] },
    { melody: [[72, 1.5], [71, .5], [69, 1]], chord: [41, 53, 60] },
    { melody: [[67, 1.5], [69, .5], [67, 1]], chord: [48, 55, 64] },
    { melody: [[64, 3]], chord: [48, 55, 64] },
    { melody: [[69, 2], [69, 1]], chord: [41, 53, 60] },
    { melody: [[72, 1.5], [71, .5], [69, 1]], chord: [41, 53, 60] },
    { melody: [[67, 1.5], [69, .5], [67, 1]], chord: [48, 55, 64] },
    { melody: [[64, 3]], chord: [48, 55, 64] },
    { melody: [[74, 2], [74, 1]], chord: [43, 55, 62] },
    { melody: [[77, 1.5], [74, .5], [71, 1]], chord: [43, 55, 62] },
    { melody: [[72, 3]], chord: [48, 55, 64] },
    { melody: [[76, 3]], chord: [48, 55, 64] },
    { melody: [[72, 1], [67, 1], [64, 1]], chord: [43, 55, 62] },
    { melody: [[67, 1.5], [65, .5], [62, 1]], chord: [43, 55, 62] },
    { melody: [[60, 3]], chord: [48, 55, 64] },
  ] },
];

const SCORES = CAROLS.map(carol => {
  const beat = 60 / carol.tempo;
  const notes: ScoreNote[] = [];
  carol.bars.forEach((bar, index) => {
    const start = index * carol.beats * beat;
    let time = start;
    bar.melody.forEach(([pitch, beats]) => {
      notes.push({ pitch: pitch + 12, time, duration: Math.min(2.8, beats * beat + .8), volume: .12 });
      time += beats * beat;
    });
    bar.chord.forEach((pitch, step) => notes.push({ pitch, time: start + step * beat, duration: 2.4, volume: .055 }));
  });
  return { notes: notes.sort((a, b) => a.time - b.time), duration: carol.bars.length * carol.beats * beat + 5 };
});

interface Voice { oscillator: OscillatorNode; gain: GainNode }

/** One opt-in player owns every note, including queued notes and celebration tails. */
export function seasonalAudio(theme: PublicRuntimeTheme, failed: () => void) {
  const pack = getSeasonalAmbiancePack(theme);
  let context: AudioContext | null = null;
  let output: GainNode | null = null;
  let allowed = false;
  let activated = false;
  let disposed = false;
  let timer = 0;
  let epoch = 0;
  let starting = false;
  let song = 0;
  let note = 0;
  let start = 0;
  let lastCelebration = -Infinity;
  const voices = new Set<Voice>();

  function stop() {
    epoch++;
    starting = false;
    window.clearTimeout(timer);
    timer = 0;
    for (const voice of voices) {
      // Disconnect queued notes too: mute must not wait for their scheduled start.
      voice.gain.disconnect();
      voice.oscillator.stop();
    }
    voices.clear();
    note = 0;
  }

  function fail() {
    if (disposed || !allowed) return;
    allowed = false;
    stop();
    failed();
  }

  function pluck(pitch: number, when: number, duration: number, volume: number) {
    if (!context || !output) return;
    const frequency = 440 * 2 ** ((pitch - 69) / 12);
    // A quiet, quickly fading overtone gives each tine an attack without a shrill drone.
    for (const [ratio, level, decay] of [[1, 1, duration], [2, .18, duration * .45], [2.756, .035, .18]]) {
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      const voice = { oscillator, gain };
      oscillator.type = "sine";
      oscillator.frequency.value = frequency * ratio;
      gain.gain.setValueAtTime(0, when);
      gain.gain.linearRampToValueAtTime(volume * level, when + .012);
      gain.gain.exponentialRampToValueAtTime(.0001, when + decay);
      gain.gain.linearRampToValueAtTime(0, when + decay + .04);
      oscillator.connect(gain);
      gain.connect(output);
      voices.add(voice);
      oscillator.onended = () => { oscillator.disconnect(); gain.disconnect(); voices.delete(voice); };
      oscillator.start(when);
      oscillator.stop(when + decay + .05);
    }
  }

  function schedule() {
    if (!context || !allowed || !activated || disposed) return;
    const score = SCORES[song];
    // Audio-clock scheduling avoids timer jitter; only the next 200ms is queued.
    while (note < score.notes.length && start + score.notes[note].time < context.currentTime + .2) {
      const next = score.notes[note++];
      const when = start + next.time;
      if (when >= context.currentTime) pluck(next.pitch, when, next.duration, next.volume);
    }
    if (context.currentTime >= start + score.duration) {
      song = (song + 1) % SCORES.length;
      note = 0;
      start = context.currentTime + .08;
    }
    timer = window.setTimeout(schedule, 80);
  }

  async function play() {
    if (disposed || !allowed || !activated || timer || starting) return;
    starting = true;
    const generation = epoch;
    try {
      const Ctor = window.AudioContext ?? (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) throw new Error("Web Audio unavailable");
      if (!context) {
        context = new Ctor();
        output = context.createGain();
        output.gain.value = .36;
        output.connect(context.destination);
      }
      if (context.state === "suspended") await context.resume();
      if (disposed || !allowed || generation !== epoch) return;
      if (pack?.music === "carols") {
        start = context.currentTime + .08;
        schedule();
      }
    } catch { if (generation === epoch) fail(); }
    finally { if (generation === epoch) starting = false; }
  }

  return {
    configure(preferences: ThemeEffectPreferences, motion: boolean, visible: boolean, userGesture = false) {
      if (disposed) return;
      const soundOn = effectEnabled(theme.id, preferences, "sound", motion);
      allowed = visible && soundOn;
      if (!allowed) {
        if (!soundOn) activated = false;
        stop();
        return;
      }
      if (userGesture) activated = true;
      void play();
    },
    gesture(event: Event) {
      if (!allowed || !event.isTrusted || disposed || (navigator.userActivation && !navigator.userActivation.isActive)) return;
      if (event.target instanceof Element && event.target.closest("button.theme-effect-toggle")) return;
      if (event.type === "keydown" && ((event as KeyboardEvent).repeat || !["Enter", " "].includes((event as KeyboardEvent).key))) return;
      activated = true;
      void play();
    },
    celebrate() {
      if (!allowed || !activated || disposed || !context || context.state !== "running" || context.currentTime - lastCelebration < 2) return;
      lastCelebration = context.currentTime;
      const now = context.currentTime;
      pack?.chime.forEach((pitch, index) => pluck(pitch, now + index * .12, 1.2, .06));
    },
    request(_id: string, _action: "play" | "stop") { /* Host-owned scores accept no plugin audio requests. */ },
    dispose() {
      disposed = true;
      allowed = false;
      stop();
      output?.disconnect();
      if (context && context.state !== "closed") void context.close().catch(error => console.error("Could not close seasonal audio", error));
      context = null;
      output = null;
    },
  };
}
