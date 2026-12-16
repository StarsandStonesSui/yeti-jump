/**
 * The generated sounds (amendment 4 §4.10.2, v1.8; Phase 3G, decision D).
 *
 * **Every sound in the game is made in code**, so the whole set works with no
 * files at all - which is the same art-optional rule the drawings follow, and
 * the reason sound could ship in one prompt rather than waiting for a sound
 * designer. A file at `assets/raw/sounds/<id>.m4a` replaces one of these.
 *
 * It is a sample synthesiser rather than a graph of Web Audio nodes, and that
 * is deliberate:
 *
 * - **It is testable.** `renderVoice` is arithmetic over a Float32Array, so
 *   the whole table can be rendered and asserted in Node, where there is no
 *   AudioContext at all.
 * - **It is made once.** Each voice is rendered to a buffer on first use and
 *   reused from then on (`engine.ts`), so a sound that plays fifty times in a
 *   climb costs one render. A node graph per shot would build and tear down
 *   nodes inside the frame budget instead.
 * - **It is the same everywhere.** `OfflineAudioContext` is not implemented
 *   identically across browsers, and Safari on iPhone is one of the three
 *   platforms that has to work.
 *
 * Nothing here reads or writes simulation state - it does not see the
 * simulation at all - and nothing here is random at play time: the noise comes
 * from a counter-seeded generator, so a sound is byte-for-byte the same every
 * time it is rendered.
 */
import { LOOPING_ID, SOUND_IDS, type SoundId } from "./ids.js";

export type Wave = "sine" | "square" | "saw" | "triangle" | "noise";

/**
 * How a partial's loudness moves over its life.
 *
 * `pluck` is the sharpest and `decay` the ordinary one; `swell` rises and
 * falls, which is what a wind-up or a chime wants; `flat` holds, for a loop.
 */
export type Shape = "pluck" | "decay" | "swell" | "flat";

export interface Partial {
  readonly wave: Wave;
  /** Hz at the start. */
  readonly from: number;
  /** Hz at the end; `from` when omitted, so a steady tone needs one number. */
  readonly to?: number;
  /** Peak amplitude, before the voice is normalised. */
  readonly gain: number;
  /** ms into the voice that this partial starts. */
  readonly at?: number;
  /** ms it lasts. To the end of the voice when omitted. */
  readonly ms?: number;
  readonly shape?: Shape;
  /** Wobble, in Hz and in cents of pitch. Both or neither. */
  readonly vibratoHz?: number;
  readonly vibratoCents?: number;
  /** A one-pole low-pass, in Hz. Mostly what makes noise into a thud. */
  readonly lowpass?: number;
}

export interface Voice {
  /** How long the whole sound is, in ms. */
  readonly ms: number;
  readonly partials: readonly Partial[];
  /** Looping voices are crossfaded end to start so the seam cannot be heard. */
  readonly loop?: boolean;
}

/** Longest a one-shot may be. A sound longer than this is a tune, not a cue. */
export const MAX_VOICE_MS = 700;

/** Fade in and out of every one-shot, to kill the click at each end. */
const EDGE_MS = 3;

/**
 * A counter-seeded value generator for the noise partials.
 *
 * Not `Math.random`: a sound that differed between two renders would be a
 * sound that could not be tested, and two engines rendering the same id
 * should produce the same bytes. It never touches the simulation's generator
 * (spec 3.2), which is a different thing entirely and may not be used here.
 */
const hashNoise = (index: number, salt: number): number => {
  let h = (index + salt * 0x9e3779b9) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  h = (h ^ (h >>> 16)) >>> 0;
  return (h / 0x80000000 - 1) as number;
};

const waveAt = (wave: Wave, phase: number, index: number, salt: number): number => {
  switch (wave) {
    case "sine":
      return Math.sin(phase * Math.PI * 2);
    case "square":
      return phase % 1 < 0.5 ? 1 : -1;
    case "saw":
      return 2 * (phase % 1) - 1;
    case "triangle":
      return 4 * Math.abs((phase % 1) - 0.5) - 1;
    case "noise":
      return hashNoise(index, salt);
  }
};

const shapeAt = (shape: Shape, t: number): number => {
  switch (shape) {
    case "pluck":
      return Math.exp(-14 * t);
    case "decay":
      return Math.exp(-5 * t);
    case "swell":
      return Math.sin(Math.PI * Math.min(1, t));
    case "flat":
      return 1;
  }
};

/**
 * Renders one voice to mono samples at `sampleRate`.
 *
 * Frequencies glide exponentially from `from` to `to`, which is how a pitch
 * bend is heard; amplitudes are summed and then normalised to a fixed peak, so
 * a voice with four partials is no louder than one with one and the mix can be
 * written in whatever numbers read clearly.
 */
export const renderVoice = (voice: Voice, sampleRate: number): Float32Array => {
  const total = Math.max(1, Math.round((voice.ms / 1000) * sampleRate));
  const out = new Float32Array(total);

  for (const [slot, partial] of voice.partials.entries()) {
    const startAt = Math.round(((partial.at ?? 0) / 1000) * sampleRate);
    const length = Math.min(
      total - startAt,
      Math.round(((partial.ms ?? voice.ms - (partial.at ?? 0)) / 1000) * sampleRate),
    );
    if (length <= 0) continue;

    const from = partial.from;
    const to = partial.to ?? partial.from;
    const shape = partial.shape ?? "decay";
    // The one-pole low-pass, as a per-sample coefficient.
    const k =
      partial.lowpass === undefined
        ? 1
        : Math.min(1, (2 * Math.PI * partial.lowpass) / sampleRate);
    let filtered = 0;
    let phase = 0;

    for (let i = 0; i < length; i += 1) {
      const t = i / length;
      // An exponential glide, which is how the ear hears a bend. Guarded for
      // a partial that bends to or from silence.
      const hz = from <= 0 || to <= 0 ? from + (to - from) * t : from * (to / from) ** t;
      const wobble =
        partial.vibratoHz === undefined || partial.vibratoCents === undefined
          ? 1
          : 2 **
            ((partial.vibratoCents / 1200) *
              Math.sin((2 * Math.PI * partial.vibratoHz * i) / sampleRate));
      phase += (hz * wobble) / sampleRate;
      const raw = waveAt(partial.wave, phase, i, slot + 1);
      filtered += k * (raw - filtered);
      out[startAt + i] = (out[startAt + i] as number) + filtered * partial.gain * shapeAt(shape, t);
    }
  }

  // The edges first, then the normalisation, so the peak the buffer is scaled
  // to is the peak that will be heard: fading after scaling would make a very
  // short sound quieter than the number says, which is exactly what a 70 ms
  // tap is.
  const shaped = voice.loop ? seamless(out, sampleRate) : faded(out, sampleRate);

  let peak = 0;
  for (const sample of shaped) peak = Math.max(peak, Math.abs(sample));
  if (peak > 0) {
    const scale = 0.85 / peak;
    for (let i = 0; i < shaped.length; i += 1) shaped[i] = (shaped[i] as number) * scale;
  }
  return shaped;
};

/** Fades a one-shot in and out, which is what stops a click at each end. */
const faded = (samples: Float32Array, sampleRate: number): Float32Array => {
  const total = samples.length;
  const edge = Math.min(Math.round((EDGE_MS / 1000) * sampleRate), total >> 1);
  for (let i = 0; i < edge; i += 1) {
    const gain = i / edge;
    samples[i] = (samples[i] as number) * gain;
    samples[total - 1 - i] = (samples[total - 1 - i] as number) * gain;
  }
  return samples;
};

/**
 * Makes a loop join itself: the tail is mixed into the head and then dropped,
 * so the buffer is shorter by the crossfade and its last sample runs straight
 * into its first.
 *
 * A loop cannot be faded at the edges - that is a gap once a frame - and a
 * straight cut is a click every half second, which is the one sound nobody
 * authored.
 */
const seamless = (samples: Float32Array, sampleRate: number): Float32Array => {
  const total = samples.length;
  const fade = Math.min(Math.round(0.02 * sampleRate), total >> 2);
  if (fade <= 0) return samples;
  const kept = total - fade;
  const out = new Float32Array(kept);
  for (let i = 0; i < kept; i += 1) out[i] = samples[i] as number;
  for (let i = 0; i < fade; i += 1) {
    const mix = i / fade;
    out[i] = (samples[i] as number) * mix + (samples[kept + i] as number) * (1 - mix);
  }
  return out;
};

/**
 * One voice per id. Short, distinct, and cartoon-shaped: a bounce goes up, a
 * defeat goes down, a collect is two notes climbing, a defeat is one falling.
 *
 * The families are deliberate, because forty-six sounds a player cannot tell
 * apart is forty-six sounds that say nothing: **collects** are bright two-note
 * rises, **defeats** are falls with the enemy's own colour (a yelp, a clang, a
 * power-down, a squelch), **weapons** are one transient each, and the four run
 * sounds are the only ones allowed to be chords.
 */
export const VOICES: Readonly<Record<SoundId, Voice>> = {
  // --- Movement ------------------------------------------------------------
  jump: {
    ms: 120,
    partials: [
      { wave: "sine", from: 420, to: 760, gain: 1, shape: "pluck" },
      { wave: "square", from: 840, to: 1240, gain: 0.18, shape: "pluck" },
    ],
  },
  spring: {
    ms: 190,
    partials: [
      { wave: "triangle", from: 300, to: 1150, gain: 1, shape: "swell", vibratoHz: 26, vibratoCents: 60 },
      { wave: "sine", from: 600, to: 2300, gain: 0.22, shape: "pluck" },
    ],
  },
  spring_shoes_bounce: {
    ms: 240,
    partials: [
      { wave: "sine", from: 260, to: 1500, gain: 1, shape: "swell", vibratoHz: 18, vibratoCents: 90 },
      { wave: "square", from: 520, to: 2600, gain: 0.16, shape: "pluck" },
    ],
  },
  angled_deflect: {
    ms: 110,
    partials: [
      { wave: "saw", from: 950, to: 320, gain: 0.8, shape: "pluck", lowpass: 4000 },
      { wave: "noise", from: 1, gain: 0.3, shape: "pluck", lowpass: 5200 },
    ],
  },
  solid_bonk: {
    ms: 130,
    partials: [
      { wave: "square", from: 190, to: 120, gain: 0.9, shape: "pluck" },
      { wave: "noise", from: 1, gain: 0.5, shape: "pluck", lowpass: 900 },
    ],
  },
  platform_break: {
    ms: 220,
    partials: [
      { wave: "noise", from: 1, gain: 1, shape: "decay", lowpass: 2600 },
      { wave: "square", from: 170, to: 70, gain: 0.5, shape: "pluck" },
    ],
  },
  platform_vanish: {
    ms: 180,
    partials: [
      { wave: "sine", from: 820, to: 2500, gain: 0.9, shape: "decay" },
      { wave: "noise", from: 1, gain: 0.2, shape: "pluck", lowpass: 3600 },
    ],
  },
  fall: {
    ms: 420,
    partials: [
      { wave: "saw", from: 720, to: 90, gain: 0.9, shape: "decay", lowpass: 2600, vibratoHz: 7, vibratoCents: 70 },
      { wave: "sine", from: 360, to: 60, gain: 0.3, shape: "decay" },
    ],
  },

  // --- Weapons -------------------------------------------------------------
  ninja_stars_throw: {
    ms: 90,
    partials: [
      { wave: "noise", from: 1, gain: 0.8, shape: "pluck", lowpass: 6000 },
      { wave: "sine", from: 2200, to: 1300, gain: 0.5, shape: "pluck" },
    ],
  },
  flintlock_fire: {
    ms: 240,
    partials: [
      { wave: "noise", from: 1, gain: 1, shape: "decay", lowpass: 3200 },
      { wave: "square", from: 230, to: 60, gain: 0.6, shape: "pluck" },
    ],
  },
  barrier_activate: {
    ms: 340,
    partials: [
      { wave: "sine", from: 180, to: 360, gain: 1, shape: "swell" },
      { wave: "sine", from: 540, gain: 0.3, shape: "swell" },
      { wave: "triangle", from: 900, gain: 0.12, shape: "swell", at: 60 },
    ],
  },
  sword_swing: {
    ms: 160,
    partials: [
      { wave: "noise", from: 1, gain: 0.9, shape: "swell", lowpass: 4200 },
      { wave: "saw", from: 1300, to: 380, gain: 0.3, shape: "decay", lowpass: 3000 },
    ],
  },
  agent_pistol_fire: {
    ms: 140,
    partials: [
      { wave: "noise", from: 1, gain: 0.9, shape: "pluck", lowpass: 4600 },
      { wave: "square", from: 960, to: 220, gain: 0.5, shape: "pluck" },
    ],
  },
  balloon_craft: {
    ms: 240,
    partials: [
      { wave: "sine", from: 320, to: 880, gain: 0.8, shape: "flat", vibratoHz: 34, vibratoCents: 140 },
    ],
  },
  balloon_release: {
    ms: 180,
    partials: [
      { wave: "sine", from: 1250, to: 420, gain: 0.9, shape: "decay", vibratoHz: 24, vibratoCents: 120 },
    ],
  },
  ray_gun_fire: {
    ms: 240,
    partials: [
      { wave: "saw", from: 400, to: 1900, gain: 0.9, shape: "decay", lowpass: 4600 },
      { wave: "square", from: 800, to: 3400, gain: 0.2, shape: "pluck" },
    ],
  },
  crossbow_fire: {
    ms: 110,
    partials: [
      { wave: "square", from: 1450, to: 480, gain: 0.8, shape: "pluck" },
      { wave: "noise", from: 1, gain: 0.4, shape: "pluck", lowpass: 2600 },
    ],
  },
  crossbow_reload: {
    ms: 150,
    partials: [
      { wave: "square", from: 300, to: 420, gain: 0.6, shape: "pluck", ms: 50 },
      { wave: "square", from: 520, to: 700, gain: 0.5, shape: "pluck", at: 70, ms: 60 },
      { wave: "noise", from: 1, gain: 0.25, shape: "pluck", lowpass: 3000, ms: 40 },
    ],
  },
  tiny_witch_cast: {
    ms: 150,
    partials: [
      { wave: "sine", from: 1600, to: 2700, gain: 0.8, shape: "pluck" },
      { wave: "sine", from: 2400, to: 3600, gain: 0.3, shape: "pluck", at: 40 },
    ],
  },
  /**
   * The Baguette leaving the hand (v1.9, decision G): **a soft whooshing
   * whirl**, which is the owner's phrase and the brief for the sound.
   *
   * Two parts, and each is half of the phrase. The whoosh is noise under a
   * low lowpass, swelling and gone - air rather than a crack, so it never
   * sounds like a gunshot beside the Flintlock and the Agent Pistol. The
   * whirl is a low sine wobbling at 16 Hz, which is close to the one turn
   * every 20 frames the loaf is drawn spinning at (3 Hz at 60 fps, and its
   * harmonics are what the ear hears as a whirl rather than a wobble).
   */
  baguette_throw: {
    ms: 210,
    partials: [
      { wave: "noise", from: 1, gain: 0.75, shape: "swell", lowpass: 1500 },
      { wave: "sine", from: 330, to: 190, gain: 0.4, shape: "decay", vibratoHz: 16, vibratoCents: 220 },
    ],
  },
  weapon_ready: {
    ms: 120,
    partials: [
      { wave: "sine", from: 880, gain: 0.7, shape: "pluck", ms: 60 },
      { wave: "sine", from: 1320, gain: 0.5, shape: "pluck", at: 55 },
    ],
  },

  // --- Hits ----------------------------------------------------------------
  hit: {
    ms: 90,
    partials: [
      { wave: "square", from: 520, to: 300, gain: 0.8, shape: "pluck" },
      { wave: "noise", from: 1, gain: 0.45, shape: "pluck", lowpass: 3400 },
    ],
  },
  pug_defeat: {
    ms: 260,
    partials: [
      { wave: "saw", from: 520, to: 200, gain: 0.9, shape: "decay", lowpass: 3000, vibratoHz: 16, vibratoCents: 110 },
      { wave: "sine", from: 780, to: 300, gain: 0.25, shape: "decay" },
    ],
  },
  pug_helmet_defeat: {
    ms: 300,
    partials: [
      { wave: "square", from: 420, to: 170, gain: 0.7, shape: "decay" },
      { wave: "noise", from: 1, gain: 0.5, shape: "pluck", lowpass: 5200 },
      { wave: "saw", from: 300, to: 140, gain: 0.3, shape: "decay", at: 90, lowpass: 2200 },
    ],
  },
  robot_defeat: {
    ms: 360,
    partials: [
      { wave: "saw", from: 300, to: 60, gain: 0.9, shape: "decay", lowpass: 2200 },
      { wave: "square", from: 150, to: 40, gain: 0.4, shape: "decay" },
      { wave: "noise", from: 1, gain: 0.2, shape: "decay", lowpass: 1200, at: 120 },
    ],
  },
  squid_defeat: {
    ms: 280,
    partials: [
      { wave: "sine", from: 720, to: 200, gain: 0.8, shape: "decay", vibratoHz: 12, vibratoCents: 140 },
      { wave: "noise", from: 1, gain: 0.4, shape: "decay", lowpass: 1300 },
    ],
  },
  robot_punch: {
    ms: 200,
    partials: [
      { wave: "square", from: 120, to: 220, gain: 0.55, shape: "swell", lowpass: 1600 },
      { wave: "saw", from: 240, to: 440, gain: 0.2, shape: "swell", lowpass: 2000 },
    ],
  },
  squid_reach: {
    ms: 220,
    partials: [
      { wave: "sine", from: 380, to: 900, gain: 0.5, shape: "swell", lowpass: 1800 },
      { wave: "noise", from: 1, gain: 0.3, shape: "swell", lowpass: 900 },
    ],
  },

  // --- Power-ups -----------------------------------------------------------
  spring_shoes_collect: {
    ms: 200,
    partials: [
      { wave: "sine", from: 600, to: 760, gain: 0.8, shape: "pluck", ms: 90 },
      { wave: "sine", from: 900, to: 1150, gain: 0.6, shape: "pluck", at: 80 },
    ],
  },
  bubble_collect: {
    ms: 200,
    partials: [
      { wave: "sine", from: 500, to: 1050, gain: 0.8, shape: "swell" },
      { wave: "sine", from: 1500, gain: 0.2, shape: "pluck", at: 90 },
    ],
  },
  rocket_collect: {
    ms: 260,
    partials: [
      { wave: "saw", from: 300, to: 1250, gain: 0.8, shape: "swell", lowpass: 3600 },
      { wave: "square", from: 600, to: 2400, gain: 0.15, shape: "pluck", at: 60 },
    ],
  },
  halo_collect: {
    ms: 320,
    partials: [
      { wave: "sine", from: 1046, gain: 0.7, shape: "decay", ms: 160 },
      { wave: "sine", from: 1568, gain: 0.5, shape: "decay", at: 110 },
    ],
  },
  ray_gun_collect: {
    ms: 220,
    partials: [
      { wave: "square", from: 700, to: 1000, gain: 0.5, shape: "pluck", ms: 90 },
      { wave: "saw", from: 1100, to: 1700, gain: 0.4, shape: "pluck", at: 80, lowpass: 4200 },
    ],
  },
  crossbow_collect: {
    ms: 220,
    partials: [
      { wave: "square", from: 480, to: 620, gain: 0.6, shape: "pluck", ms: 80 },
      { wave: "square", from: 760, to: 940, gain: 0.45, shape: "pluck", at: 80 },
      { wave: "noise", from: 1, gain: 0.2, shape: "pluck", lowpass: 2600, ms: 40 },
    ],
  },
  tiny_witch_collect: {
    ms: 240,
    partials: [
      { wave: "sine", from: 1300, to: 1600, gain: 0.7, shape: "pluck", ms: 90 },
      { wave: "sine", from: 1900, to: 2500, gain: 0.5, shape: "pluck", at: 80 },
      { wave: "sine", from: 2600, to: 3200, gain: 0.2, shape: "pluck", at: 150 },
    ],
  },
  bubble_pop: {
    ms: 110,
    partials: [
      { wave: "sine", from: 1500, to: 600, gain: 0.9, shape: "pluck" },
      { wave: "noise", from: 1, gain: 0.3, shape: "pluck", lowpass: 4200, ms: 30 },
    ],
  },
  bubble_expire: {
    ms: 260,
    partials: [
      { wave: "sine", from: 900, to: 440, gain: 0.5, shape: "decay", vibratoHz: 9, vibratoCents: 60 },
      { wave: "noise", from: 1, gain: 0.15, shape: "decay", lowpass: 1400 },
    ],
  },
  rocket_burn: {
    ms: 500,
    loop: true,
    partials: [
      { wave: "noise", from: 1, gain: 0.8, shape: "flat", lowpass: 950 },
      { wave: "square", from: 90, gain: 0.2, shape: "flat", lowpass: 400 },
    ],
  },
  rocket_end: {
    ms: 320,
    partials: [
      { wave: "noise", from: 1, gain: 0.8, shape: "decay", lowpass: 1600 },
      { wave: "saw", from: 620, to: 120, gain: 0.4, shape: "decay", lowpass: 2600 },
    ],
  },
  halo_rescue: {
    ms: 420,
    partials: [
      { wave: "sine", from: 784, to: 1175, gain: 0.8, shape: "swell" },
      { wave: "sine", from: 1568, gain: 0.35, shape: "decay", at: 140 },
      { wave: "triangle", from: 2350, gain: 0.12, shape: "decay", at: 240 },
    ],
  },
  halo_revive: {
    ms: 260,
    partials: [
      { wave: "sine", from: 1175, to: 1568, gain: 0.7, shape: "pluck", ms: 110 },
      { wave: "sine", from: 1568, to: 2093, gain: 0.5, shape: "pluck", at: 100 },
    ],
  },

  // --- The run -------------------------------------------------------------
  band_enter: {
    ms: 320,
    partials: [
      { wave: "sine", from: 660, to: 990, gain: 0.7, shape: "swell" },
      { wave: "sine", from: 990, gain: 0.25, shape: "swell", at: 80 },
      { wave: "triangle", from: 1320, gain: 0.1, shape: "swell", at: 140 },
    ],
  },
  thorny_hit: {
    ms: 180,
    partials: [
      { wave: "saw", from: 300, to: 900, gain: 0.8, shape: "pluck", lowpass: 4200 },
      { wave: "noise", from: 1, gain: 0.5, shape: "pluck", lowpass: 3600 },
    ],
  },
  run_over: {
    ms: 460,
    partials: [
      { wave: "saw", from: 420, to: 110, gain: 0.9, shape: "decay", lowpass: 2400 },
      { wave: "square", from: 210, to: 55, gain: 0.35, shape: "decay" },
    ],
  },
  summit: {
    ms: 520,
    partials: [
      { wave: "sine", from: 523, gain: 0.7, shape: "decay", ms: 220 },
      { wave: "sine", from: 784, gain: 0.6, shape: "decay", at: 150, ms: 240 },
      { wave: "sine", from: 1046, gain: 0.5, shape: "decay", at: 290 },
      { wave: "triangle", from: 1568, gain: 0.2, shape: "decay", at: 380 },
    ],
  },

  // --- The interface -------------------------------------------------------
  ui_tap: {
    ms: 70,
    partials: [{ wave: "sine", from: 900, to: 820, gain: 0.6, shape: "pluck" }],
  },
  run_start: {
    ms: 200,
    partials: [
      { wave: "sine", from: 660, to: 760, gain: 0.7, shape: "pluck", ms: 90 },
      { wave: "sine", from: 990, to: 1320, gain: 0.5, shape: "pluck", at: 80 },
    ],
  },
};

/** Every id has a voice: the set works with no files at all. */
export const voiceOf = (id: SoundId): Voice => VOICES[id];

/** The ids in the table, for the test that says none is missing or extra. */
export const VOICED_IDS = SOUND_IDS;

/** Which id loops. One, and it is the Rocket's burn. */
export const loops = (id: SoundId): boolean => id === LOOPING_ID;
