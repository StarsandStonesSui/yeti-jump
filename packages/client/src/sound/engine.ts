/**
 * The audio output (amendment 4 §4.10.4 and §4.10.5, v1.8; Phase 3G,
 * decisions D and E).
 *
 * Two things live here and nothing else does: **how a sound is made audible**,
 * and **the player's two settings**. What each sound is belongs to
 * `voices.ts`; when each one happens belongs to `observer.ts`, which drives
 * this through the narrow `SoundOutput` interface so that the whole of "every
 * event fires its sound exactly once" can be tested against a fake.
 *
 * Three properties the rest of the client depends on:
 *
 * - **Nothing is heard before the player's first tap.** Phones require it, and
 *   `unlock` is the only thing that creates an `AudioContext`. Until then
 *   every `play` is dropped rather than queued: a run that starts with a
 *   backlog of sounds the player never triggered is worse than silence.
 * - **Every sound is made once.** A voice is rendered to an `AudioBuffer` the
 *   first time it is needed and kept, and the whole table is warmed in idle
 *   time after the unlock, so no climb renders one inside a frame.
 * - **A file wins over the generated sound, once it has arrived.** The
 *   manifest's files are fetched and decoded in the background; until one is
 *   decoded its id plays generated, which is what makes the set art-optional
 *   rather than half-silent while it loads.
 *
 * **Music lives here too, since prompt M1**, because the one thing it shares
 * with the sound effects is the thing this file is about: how a sound is made
 * audible. Three gains, not one - `effects` and `music` under the `master`
 * that mute already silences - so that each slider moves its own bus and mute
 * still takes both. *Which* track plays and *when* is `music.ts`'s, exactly as
 * *which* sound and *when* is `observer.ts`'s, and for the same reason: it can
 * then be tested against a fake.
 *
 * A music track is a 90-second loop whose file is half a second of its own
 * ending, then the loop, then half a second of its own beginning. It is played
 * with `loop`, `loopStart` and `loopEnd` from the sidecar published beside it,
 * started at `loopStart`. Because the padding is the loop's own audio, a
 * decoder that adds a few milliseconds of silence at the front still loops
 * seamlessly. **Never an `<audio>` element**, whose `loop` leaves a gap at
 * every repeat in most browsers.
 */
import { type SoundId, isSoundId } from "./ids.js";
import { MAX_VOICE_MS, VOICES, loops as idLoops, renderVoice, voiceOf } from "./voices.js";

/**
 * What the observer is handed. Deliberately two methods and no state:
 * anything that can play a sound and stop a loop can stand in for the real
 * output, which is how the "exactly once" tests are written.
 */
export interface SoundOutput {
  /** Plays a one-shot now. Ignored when it cannot be heard. */
  play: (id: SoundId) => void;
  /** Starts or stops the one looping sound. Idempotent. */
  loop: (id: SoundId, on: boolean) => void;
}

/** The sounds manifest the pipeline writes, as the client reads it. */
export interface SoundManifest {
  /** id -> file path, relative to the manifest. */
  readonly sounds: Readonly<Record<string, string>>;
}

/**
 * What the music director is handed (prompt M1).
 *
 * Narrow for the same reason `SoundOutput` is narrow: everything about *which*
 * track and *when* is policy, and policy that can only be exercised through a
 * real `AudioContext` is policy nobody tests. A fake that records the calls is
 * enough to ask every question milestone 2 asks.
 *
 * Nothing here takes a band number. The director names tracks by their band's
 * opaque slug, because how many bands there are is secret and this layer is
 * not told (amendment 4.2.2).
 */
export interface MusicOutput {
  /** Whether a context exists yet: false until the player's first tap. */
  readonly musicReady: boolean;
  /**
   * False when sound is muted or music is at zero. **Nothing is fetched
   * then** (ground rule 7): a player who has turned music off should not be
   * paying for 20 MB they will not hear.
   */
  readonly musicAudible: boolean;
  /** The slugs with a decoded track resident. At most two (ground rule 6). */
  readonly musicResident: readonly string[];
  /** The slug playing, or null. */
  readonly musicPlaying: string | null;
  /** Fetches and decodes a track, in the background. Idempotent. */
  prepareMusic: (slug: string) => void;
  /** Crossfades to a resident track. A no-op if it is not resident yet. */
  playMusic: (slug: string, seconds: number) => void;
  /** Rides the music bus to this fraction of the player's own setting. */
  duckMusic: (level: number, seconds: number) => void;
  /** Fades out and freezes. `resumeMusic` picks up where it left off. */
  pauseMusic: () => void;
  resumeMusic: () => void;
}

export const MUTE_KEY = "cosmic-jump:muted";
/**
 * The sound effects level. Named `volume` because it *was* the only volume
 * (Phase 3G, decision E), and renaming it would silently reset every device
 * that has already set one. Prompt M1 made it the effects level and gave
 * music its own key.
 */
export const VOLUME_KEY = "cosmic-jump:volume";
export const DEFAULT_VOLUME = 0.7;
export const MUSIC_VOLUME_KEY = "cosmic-jump:music-volume";
/**
 * Lower than the effects by default (prompt M1), so a jump and a pickup stay
 * clear over the music. A player who wants more can have more.
 */
export const DEFAULT_MUSIC_VOLUME = 0.5;

/**
 * The two settings, remembered per device (decision E).
 *
 * `localStorage` rather than anything shared: a device's volume is a fact
 * about the room the player is in, not about the player, and there is no
 * account to hang it on. A browser that refuses storage - private mode, a
 * blocked origin - gets the defaults and stays audible, which is why every
 * access is wrapped rather than trusted.
 */
export const readMuted = (): boolean => {
  try {
    return localStorage.getItem(MUTE_KEY) === "1";
  } catch {
    return false;
  }
};

const readLevel = (key: string, fallback: number): number => {
  try {
    const raw = localStorage.getItem(key);
    // Nothing stored is not a volume of nothing: `Number(null)` is 0, which
    // would read as a device muted by a setting it had never been given.
    if (raw === null) return fallback;
    const stored = Number(raw);
    if (!Number.isFinite(stored) || stored < 0 || stored > 1) return fallback;
    return stored;
  } catch {
    return fallback;
  }
};

export const readVolume = (): number => readLevel(VOLUME_KEY, DEFAULT_VOLUME);

/**
 * The music level, remembered per device like the other two (prompt M1).
 *
 * A device that has played before has a `cosmic-jump:volume` and no music key,
 * and gets the default - which is the right answer rather than a compromise:
 * the effects level that player chose was chosen for effects, and music they
 * have never heard should not arrive at it.
 */
export const readMusicVolume = (): number => readLevel(MUSIC_VOLUME_KEY, DEFAULT_MUSIC_VOLUME);

const remember = (key: string, value: string): void => {
  try {
    localStorage.setItem(key, value);
  } catch {
    // A device that will not remember still plays. Nothing else depends on it.
  }
};

/** How many one-shots may overlap. Past this the oldest is left to finish. */
const MAX_VOICES = 10;
/**
 * Two of the same sound inside this window are heard as one, so the second is
 * dropped: it costs a node and adds nothing. A climb that lands a piercing
 * shot through four enemies on one frame is the case this is for.
 */
const REPEAT_MS = 25;

type ContextCtor = new () => AudioContext;

/** At most two decoded tracks resident: the one playing and the next one. */
export const MAX_RESIDENT_TRACKS = 2;
/**
 * Where the music is published (prompt M1, rule 4).
 *
 * **Absolute, like `/scene`.** Yeti Jump is served at `/yeti/play`, so a
 * relative `music/` resolves to `/yeti/music/` there and every track is a
 * 404 - which is exactly what the browser suite caught, because it drives
 * both editions. The folder is public; the names in it are not guessable, and
 * a client asks for one only once the server has told it that band exists.
 */
const MUSIC_BASE = "/music/";
/** How many points an equal-power crossfade curve is drawn with. */
const CURVE_POINTS = 48;

/** A decoded track and the two numbers that make it loop seamlessly. */
interface MusicTrack {
  readonly buffer: AudioBuffer;
  readonly loopStart: number;
  readonly loopEnd: number;
}

/** A track that is sounding: its source, and the gain it is faded with. */
interface MusicVoice {
  readonly slug: string;
  readonly source: AudioBufferSourceNode;
  readonly gain: GainNode;
}

/**
 * An equal-power crossfade curve (prompt M1).
 *
 * Two tracks faded on straight lines sum to a dip in the middle, because
 * power goes as the square of amplitude: at the halfway point both are at 0.5
 * and the pair is 3 dB down, which is audible as a sag. `sin` and `cos` of a
 * quarter turn sum in power to 1 the whole way across, so the pair holds its
 * loudness and only its content changes.
 */
const equalPower = (rising: boolean): Float32Array => {
  const curve = new Float32Array(CURVE_POINTS);
  for (let i = 0; i < CURVE_POINTS; i += 1) {
    const t = (i / (CURVE_POINTS - 1)) * (Math.PI / 2);
    curve[i] = rising ? Math.sin(t) : Math.cos(t);
  }
  return curve;
};

/** What a sidecar holds, as the client reads it. Two numbers, nothing else. */
const loopPointsFrom = (value: unknown, buffer: AudioBuffer): Omit<MusicTrack, "buffer"> => {
  const raw = (value ?? {}) as { loopStart?: unknown; loopEnd?: unknown };
  const start = Number(raw.loopStart);
  const end = Number(raw.loopEnd);
  // A sidecar that is missing, malformed or describes a different file loops
  // the whole thing instead. That is a seam at the repeat rather than
  // silence, which is the right way for this to fail.
  const usable =
    Number.isFinite(start) &&
    Number.isFinite(end) &&
    start >= 0 &&
    end > start &&
    end <= buffer.duration + 0.001;
  return usable
    ? { loopStart: start, loopEnd: Math.min(end, buffer.duration) }
    : { loopStart: 0, loopEnd: buffer.duration };
};

/**
 * The real output. Created at start-up and silent until `unlock`.
 *
 * It never reads or writes simulation state - it never sees the simulation -
 * and it holds no frame counter: everything about *when* is the observer's.
 */
export class WebAudioOutput implements SoundOutput, MusicOutput {
  private context: AudioContext | null = null;
  private master: GainNode | null = null;
  /** The sound effects bus. Every one-shot and the one loop go through it. */
  private effects: GainNode | null = null;
  /** The music bus, which is also what a duck rides. */
  private musicBus: GainNode | null = null;
  private readonly buffers = new Map<SoundId, AudioBuffer>();
  private readonly lastPlayed = new Map<SoundId, number>();
  private live = 0;
  private looping: AudioBufferSourceNode | null = null;
  private loopingId: SoundId | null = null;
  private files: Readonly<Record<string, string>> = {};
  private base = "";
  private muted = readMuted();
  private level = readVolume();
  private warming = false;

  // --- Music (prompt M1) ---------------------------------------------------
  private musicLevel = readMusicVolume();
  /** Decoded tracks by slug, newest last. Never more than two. */
  private readonly tracks = new Map<string, MusicTrack>();
  /** Slugs being fetched, so a tick that asks again does not ask twice. */
  private readonly fetching = new Set<string>();
  /** What is sounding. More than one only during a crossfade. */
  private voices: MusicVoice[] = [];
  private wanted: string | null = null;
  /** The fraction of the player's setting the bus is riding at. */
  private duck = 1;
  private frozen = false;

  /** Whether the context exists yet: false until the player's first tap. */
  get ready(): boolean {
    return this.context !== null;
  }

  get isMuted(): boolean {
    return this.muted;
  }

  get volume(): number {
    return this.level;
  }

  get musicVolume(): number {
    return this.musicLevel;
  }

  get musicReady(): boolean {
    return this.context !== null;
  }

  get musicAudible(): boolean {
    return !this.muted && this.musicLevel > 0;
  }

  get musicResident(): readonly string[] {
    return [...this.tracks.keys()];
  }

  /**
   * How much decoded audio the music is holding, in bytes.
   *
   * Float32 per sample per channel, which is what a `AudioBuffer` costs. Here
   * so that ground rule 6's budget can be *read* rather than argued from
   * arithmetic: a 90-second stereo loop is about 32 MB, and two of them is
   * what this game is allowed.
   */
  get musicBytes(): number {
    let total = 0;
    for (const track of this.tracks.values()) {
      total += track.buffer.length * track.buffer.numberOfChannels * 4;
    }
    return total;
  }

  get musicPlaying(): string | null {
    return this.wanted;
  }

  /**
   * Creates the context, on a user gesture. Safe to call again: a second tap
   * resumes a context the browser suspended rather than building another.
   */
  unlock(): void {
    if (!this.context) {
      const ctor =
        (globalThis as { AudioContext?: ContextCtor; webkitAudioContext?: ContextCtor })
          .AudioContext ??
        (globalThis as { webkitAudioContext?: ContextCtor }).webkitAudioContext;
      if (!ctor) return;
      try {
        this.context = new ctor();
      } catch {
        return;
      }
      /**
       * Three gains, since prompt M1.
       *
       * `master` is what mute silences, and it is now a switch rather than a
       * level: the two buses under it carry the player's two settings, so
       * each slider moves its own and mute still takes both. Putting the
       * effects level on the master would have meant the music slider and
       * the effects slider multiplying each other.
       */
      this.master = this.context.createGain();
      this.master.gain.value = this.muted ? 0 : 1;
      this.master.connect(this.context.destination);
      this.effects = this.context.createGain();
      this.effects.gain.value = this.level;
      this.effects.connect(this.master);
      this.musicBus = this.context.createGain();
      this.musicBus.gain.value = this.musicLevel * this.duck;
      this.musicBus.connect(this.master);
      this.warm();
      void this.decodeFiles();
    }
    if (this.context.state === "suspended" && !this.frozen) void this.context.resume();
  }

  /**
   * The files the pipeline found, as `{ id: path }` relative to `base`.
   *
   * Called before or after `unlock`; decoding needs a context, so it waits
   * for one. Ids that are not sound ids are ignored here as well as in the
   * pipeline, because a manifest is a file on a server and this is a client.
   */
  useFiles(manifest: SoundManifest, base: string): void {
    const kept: Record<string, string> = {};
    for (const [id, path] of Object.entries(manifest.sounds)) {
      if (isSoundId(id) && typeof path === "string") kept[id] = path;
    }
    this.files = kept;
    this.base = base;
    if (this.context) void this.decodeFiles();
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    remember(MUTE_KEY, muted ? "1" : "0");
    this.applyGain();
    // A mute with the Rocket burning has to take the loop with it, or the one
    // sound that is not retriggered would keep playing under a muted master
    // and come back when the player unmuted into a Rocket that had ended.
    if (muted) this.loop(this.loopingId ?? "rocket_burn", false);
  }

  setVolume(level: number): void {
    this.level = Math.max(0, Math.min(1, level));
    remember(VOLUME_KEY, String(this.level));
    this.applyGain();
  }

  /**
   * The music level (prompt M1). Moving it changes nothing else: a slider
   * that moved two gains would be a slider nobody could reason about.
   */
  setMusicVolume(level: number): void {
    this.musicLevel = Math.max(0, Math.min(1, level));
    remember(MUSIC_VOLUME_KEY, String(this.musicLevel));
    this.applyGain();
    // Dropping music to zero releases what was decoded, because holding
    // 60 MB of audio nobody can hear is the one thing ground rule 6 is about.
    if (this.musicLevel === 0) this.releaseMusic();
  }

  private applyGain(): void {
    const context = this.context;
    if (!context) return;
    // A ramp rather than a jump: a gain written straight to zero mid-sound is
    // a click, and a click is the one sound nobody authored.
    const ramp = (node: GainNode | null, target: number): void => {
      if (node) node.gain.setTargetAtTime(target, context.currentTime, 0.015);
    };
    ramp(this.master, this.muted ? 0 : 1);
    ramp(this.effects, this.level);
    ramp(this.musicBus, this.musicLevel * this.duck);
  }

  play(id: SoundId): void {
    const context = this.context;
    // The effects bus since prompt M1, not the master: the master is mute,
    // and what a sound effect is connected to is the effects level.
    const bus = this.effects;
    if (!context || !bus || this.muted || this.level === 0) return;
    if (idLoops(id)) {
      this.loop(id, true);
      return;
    }
    const now = context.currentTime * 1000;
    const last = this.lastPlayed.get(id);
    if (last !== undefined && now - last < REPEAT_MS) return;
    if (this.live >= MAX_VOICES) return;
    const buffer = this.bufferFor(id);
    if (!buffer) return;
    this.lastPlayed.set(id, now);
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(bus);
    this.live += 1;
    source.onended = (): void => {
      this.live -= 1;
      source.disconnect();
    };
    source.start();
  }

  loop(id: SoundId, on: boolean): void {
    const context = this.context;
    const bus = this.effects;
    if (!on) {
      if (this.looping) {
        try {
          this.looping.stop();
        } catch {
          // Already finished. Nothing to stop.
        }
        this.looping.disconnect();
      }
      this.looping = null;
      this.loopingId = null;
      return;
    }
    if (!context || !bus || this.muted || this.level === 0) return;
    if (this.looping && this.loopingId === id) return;
    this.loop(id, false);
    const buffer = this.bufferFor(id);
    if (!buffer) return;
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.loop = true;
    source.connect(bus);
    source.start();
    this.looping = source;
    this.loopingId = id;
  }

  // --- Music (prompt M1) ---------------------------------------------------

  /**
   * Fetches and decodes a band's track, in the background.
   *
   * Cheap to call repeatedly - the director calls it a few times a second -
   * because a slug already resident or already in flight returns at once.
   * **Nothing is fetched while music cannot be heard** (ground rule 7).
   */
  prepareMusic(slug: string): void {
    // Before the player's first tap there is no context to decode into, and
    // nothing is queued for later: ground rule 5 is about what a player hears
    // on the frame after the tap, and a backlog is the opposite of it.
    if (slug === "" || !this.context || !this.musicAudible) return;
    if (this.tracks.has(slug) || this.fetching.has(slug)) return;
    this.fetching.add(slug);
    void this.decodeTrack(slug).finally(() => {
      this.fetching.delete(slug);
    });
  }

  private async decodeTrack(slug: string): Promise<void> {
    const context = this.context;
    if (!context) return;
    try {
      // The sidecar and the track together: two numbers are no use without
      // the audio, and the audio loops wrong without the two numbers.
      const [points, audio] = await Promise.all([
        fetch(`${MUSIC_BASE}${slug}.json`).then((response) =>
          response.ok ? (response.json() as Promise<unknown>) : null,
        ),
        fetch(`${MUSIC_BASE}${slug}.mp3`),
      ]);
      if (!audio.ok) return;
      const buffer = await context.decodeAudioData(await audio.arrayBuffer());
      // The setting may have changed while 1.8 MB was in flight.
      if (!this.musicAudible) return;
      this.tracks.set(slug, { buffer, ...loopPointsFrom(points, buffer) });
      this.evictTracks();
    } catch {
      // A track that will not load leaves the climb to the sounds it already
      // has. Music is the one part of this game that may simply be absent.
    }
  }

  /**
   * Keeps at most two decoded tracks (ground rule 6).
   *
   * One 90-second stereo loop is about 32 MB decoded, so three would be most
   * of a phone's budget for the whole page. The oldest goes first, except
   * whatever is sounding: a crossfade reads from two buffers at once, and
   * freeing one mid-fade is a click.
   */
  private evictTracks(): void {
    const sounding = new Set(this.voices.map((voice) => voice.slug));
    while (this.tracks.size > MAX_RESIDENT_TRACKS) {
      const stale = [...this.tracks.keys()].find(
        (slug) => !sounding.has(slug) && slug !== this.wanted,
      );
      if (stale === undefined) return;
      this.tracks.delete(stale);
    }
  }

  /** Stops every track and releases the buffers. */
  private releaseMusic(): void {
    for (const voice of this.voices) this.endVoice(voice, 0);
    this.voices = [];
    this.tracks.clear();
    this.wanted = null;
  }

  private endVoice(voice: MusicVoice, seconds: number): void {
    const context = this.context;
    if (!context) return;
    const now = context.currentTime;
    try {
      voice.gain.gain.cancelScheduledValues(now);
      if (seconds > 0) {
        voice.gain.gain.setValueCurveAtTime(equalPower(false), now, seconds);
      } else {
        voice.gain.gain.setValueAtTime(0, now);
      }
      // Stopped a beat after it is silent, never before: a source stopped
      // while its gain is still coming down is the click the curve exists to
      // avoid.
      voice.source.stop(now + seconds + 0.05);
      voice.source.onended = (): void => {
        voice.source.disconnect();
        voice.gain.disconnect();
      };
    } catch {
      // Already finished. Nothing to stop.
    }
  }

  /**
   * Crossfades to a track, over `seconds`, on an equal-power curve.
   *
   * A no-op when the track is not decoded yet, which is deliberate: the
   * director asks again on its next tick, so a band reached before its music
   * arrived keeps the track that is playing and changes over as soon as it
   * can (prompt M1, milestone 2).
   */
  playMusic(slug: string, seconds: number): void {
    const context = this.context;
    const bus = this.musicBus;
    if (!context || !bus || !this.musicAudible) return;
    if (this.wanted === slug) return;
    const track = this.tracks.get(slug);
    if (!track) return;

    const now = context.currentTime;
    const gain = context.createGain();
    gain.gain.value = 0;
    gain.connect(bus);
    const source = context.createBufferSource();
    source.buffer = track.buffer;
    source.loop = true;
    source.loopStart = track.loopStart;
    source.loopEnd = track.loopEnd;
    source.connect(gain);
    // Started *at* `loopStart`, so the half second of the loop's own ending
    // that pads the front of the file is never heard - it is there so that a
    // decoder which adds silence at the front still has audio to loop over.
    source.start(now, track.loopStart);

    const fade = seconds > 0 ? seconds : 0.001;
    gain.gain.setValueCurveAtTime(equalPower(true), now, fade);
    for (const voice of this.voices) this.endVoice(voice, fade);
    this.voices = [{ slug, source, gain }];
    this.wanted = slug;
    this.evictTracks();
  }

  /**
   * Rides the music bus to a fraction of the player's own setting.
   *
   * The result screen dips the music rather than stopping it, so the run that
   * just ended keeps its own music under its own result.
   */
  duckMusic(level: number, seconds: number): void {
    this.duck = Math.max(0, Math.min(1, level));
    const context = this.context;
    const bus = this.musicBus;
    if (!context || !bus) return;
    bus.gain.cancelScheduledValues(context.currentTime);
    bus.gain.setTargetAtTime(
      this.musicLevel * this.duck,
      context.currentTime,
      Math.max(0.01, seconds / 3),
    );
  }

  /**
   * The tab went away: fade out, then freeze (prompt M1, milestone 2).
   *
   * Suspending the context is what makes "it resumes where it was" exact
   * rather than approximate - the source's own position is frozen with
   * everything else, so the player comes back to the bar they left. The fade
   * runs first so that the last thing heard is not a track cut off.
   */
  pauseMusic(): void {
    const context = this.context;
    const bus = this.musicBus;
    if (!context || !bus || this.frozen) return;
    this.frozen = true;
    bus.gain.cancelScheduledValues(context.currentTime);
    bus.gain.setTargetAtTime(0, context.currentTime, 0.08);
    setTimeout(() => {
      // Visible again already: `resumeMusic` has run and this is stale.
      if (!this.frozen) return;
      void context.suspend();
    }, 300);
  }

  resumeMusic(): void {
    const context = this.context;
    const bus = this.musicBus;
    if (!context || !bus || !this.frozen) return;
    this.frozen = false;
    if (context.state === "suspended") void context.resume();
    bus.gain.cancelScheduledValues(context.currentTime);
    bus.gain.setTargetAtTime(this.musicLevel * this.duck, context.currentTime, 0.12);
  }

  /** The buffer for an id, rendering it the first time it is asked for. */
  private bufferFor(id: SoundId): AudioBuffer | null {
    const context = this.context;
    if (!context) return null;
    const held = this.buffers.get(id);
    if (held) return held;
    const samples = renderInto(context, id);
    if (!samples) return null;
    this.buffers.set(id, samples);
    return samples;
  }

  /**
   * Renders the whole table in idle time, a few voices at a time.
   *
   * Lazy rendering alone would put a few hundred microseconds of arithmetic on
   * the frame a sound is first heard on, which is exactly the frame something
   * interesting is happening. Warming moves all of it off the frame budget.
   */
  private warm(): void {
    if (this.warming) return;
    this.warming = true;
    const queue = Object.keys(VOICES) as SoundId[];
    const idle = (globalThis as { requestIdleCallback?: (cb: () => void) => void })
      .requestIdleCallback;
    const next = (): void => {
      for (let i = 0; i < 6; i += 1) {
        const id = queue.pop();
        if (!id) return;
        this.bufferFor(id);
      }
      if (idle) idle(next);
      else setTimeout(next, 0);
    };
    if (idle) idle(next);
    else setTimeout(next, 0);
  }

  /** Fetches and decodes whatever files the manifest named, in the background. */
  private async decodeFiles(): Promise<void> {
    const context = this.context;
    if (!context) return;
    for (const [id, path] of Object.entries(this.files)) {
      if (!isSoundId(id)) continue;
      try {
        const response = await fetch(`${this.base}${path}`);
        if (!response.ok) continue;
        const bytes = await response.arrayBuffer();
        const decoded = await context.decodeAudioData(bytes);
        this.buffers.set(id, decoded);
      } catch {
        // A file that will not load leaves the generated sound in place, which
        // is the whole of "art-optional": the game is never silent for it.
      }
    }
  }
}

/** Renders a voice into a context's own buffer format. */
const renderInto = (context: BaseAudioContext, id: SoundId): AudioBuffer | null => {
  const voice = voiceOf(id);
  if (!voice) return null;
  // Guards the table rather than the caller: a voice longer than this is a
  // tune, and a tune played on a landing would cover the next three.
  const ms = Math.min(voice.ms, idLoops(id) ? voice.ms : MAX_VOICE_MS);
  const samples = renderVoice({ ...voice, ms }, context.sampleRate);
  const buffer = context.createBuffer(1, samples.length, context.sampleRate);
  // `copyToChannel` wants a Float32Array over a plain ArrayBuffer, which is
  // what `renderVoice` returns; the cast is the DOM typings, not a doubt.
  buffer.copyToChannel(samples as Float32Array<ArrayBuffer>, 0);
  return buffer;
};
