/**
 * Which track plays, and when (prompt M1, milestone 2).
 *
 * Written the way the sound observer's tests are written: against a fake
 * output that records what it was asked to do. Every rule in the brief is a
 * rule about *calls* - what was fetched, what was crossfaded, how many
 * buffers are resident - so a fake answers the question exactly, and a real
 * `AudioContext` would only answer it more slowly and less certainly.
 *
 * The fake is told which bands "the server has mentioned", because that is
 * the whole of what the director is allowed to know (amendment 4.2.2): it
 * never sees a band count, and the summit's track is therefore asked for only
 * once the summit band has been learned, without anything here naming it.
 */
import { BAND_METRES } from "@cosmic-jump/core";
import { beforeEach, describe, expect, it } from "vitest";
import { MAX_RESIDENT_TRACKS, type MusicOutput } from "../src/sound/engine.js";
import { CROSSFADE_SECONDS, MusicDirector, RESULT_DUCK } from "../src/sound/music.js";
import { PREFETCH_FRACTION } from "../src/scene/assets.js";

/** Opaque, unordered, and not the real ones: the director never derives them. */
const SLUGS = [
  "aa11",
  "bb22",
  "cc33",
  "dd44",
  "ee55",
  "ff66",
  "gg77",
  "hh88",
  "ii99",
  "jj00",
  "kkaa",
];

interface Call {
  readonly what: "prepare" | "play" | "duck" | "pause" | "resume";
  readonly slug?: string;
  readonly seconds?: number;
  readonly level?: number;
}

/**
 * A fake output. It decodes nothing: `prepare` records the request, and a
 * test calls `arrive` to say the decode landed, which is how "the player got
 * there before the music did" is written down.
 */
class FakeOutput implements MusicOutput {
  readonly calls: Call[] = [];
  musicReady = true;
  muted = false;
  level = 0.5;
  private readonly resident: string[] = [];
  private playing: string | null = null;

  get musicAudible(): boolean {
    return !this.muted && this.level > 0;
  }

  get musicResident(): readonly string[] {
    return this.resident;
  }

  get musicPlaying(): string | null {
    return this.playing;
  }

  prepareMusic(slug: string): void {
    // The real engine refuses to fetch before the first tap or while music
    // cannot be heard, and the fake has to refuse too, or a test would pass
    // against a fake that is more permissive than the thing it stands for.
    if (!this.musicReady || !this.musicAudible) return;
    if (this.resident.includes(slug)) return;
    this.calls.push({ what: "prepare", slug });
  }

  /** The decode landed. Evicts to two, as the engine does. */
  arrive(slug: string): void {
    if (!this.resident.includes(slug)) this.resident.push(slug);
    while (this.resident.length > MAX_RESIDENT_TRACKS) {
      const stale = this.resident.findIndex((held) => held !== this.playing);
      if (stale < 0) break;
      this.resident.splice(stale, 1);
    }
  }

  playMusic(slug: string, seconds: number): void {
    if (!this.musicAudible) return;
    if (this.playing === slug) return;
    if (!this.resident.includes(slug)) return;
    this.calls.push({ what: "play", slug, seconds });
    this.playing = slug;
  }

  duckMusic(level: number, seconds: number): void {
    this.calls.push({ what: "duck", level, seconds });
  }

  pauseMusic(): void {
    this.calls.push({ what: "pause" });
  }

  resumeMusic(): void {
    this.calls.push({ what: "resume" });
  }

  /** What was asked for, by kind, so a test can read one thread of it. */
  of(what: Call["what"]): Call[] {
    return this.calls.filter((call) => call.what === what);
  }

  get played(): string[] {
    return this.of("play").map((call) => call.slug ?? "");
  }

  get prepared(): string[] {
    return this.of("prepare").map((call) => call.slug ?? "");
  }
}

/** How much of the climb the server has told this client about. */
let learned = 0;

const directorOver = (output: FakeOutput): MusicDirector =>
  new MusicDirector({
    output,
    // `""` for a band nobody has mentioned, exactly as `theme.ts` answers.
    slugFor: (band) => (band < learned ? (SLUGS[band] ?? "") : ""),
    topKnownBand: () => learned - 1,
  });

/** Climbs to a height, in the steps the real tick would take. */
const climbTo = (director: MusicDirector, metres: number, output: FakeOutput): void => {
  for (let at = 0; at <= metres; at += 50) {
    director.atMetres(at);
    // Everything asked for arrives at once, which is the ordinary case: the
    // prefetch is half a band ahead of the player.
    for (const slug of output.prepared) output.arrive(slug);
    director.atMetres(at);
  }
};

const middleOf = (band: number): number => band * BAND_METRES + BAND_METRES / 2;

beforeEach(() => {
  learned = 1;
});

describe("the music director", () => {
  it("plays the bottom band's track once the client has been told about it", () => {
    const output = new FakeOutput();
    const director = directorOver(output);

    // Nothing is known yet: a first visit, before any climb has been opened.
    learned = 0;
    director.rewind();
    expect(output.calls.filter((call) => call.what !== "duck")).toEqual([]);

    // The first chunk arrives, and with it the bottom band.
    learned = 1;
    director.tick(0, false);
    expect(output.prepared).toEqual([SLUGS[0]]);
    output.arrive(SLUGS[0] as string);
    director.tick(0, false);
    expect(output.played).toEqual([SLUGS[0]]);
    // The first track of all does not fade in from a track that is not there.
    expect(output.of("play")[0]?.seconds).toBe(0);
  });

  it("plays the right track for each height", () => {
    const output = new FakeOutput();
    const director = directorOver(output);
    learned = SLUGS.length;

    for (const band of [0, 1, 2, 5, 8, 10]) {
      climbTo(director, middleOf(band), output);
      expect(director.band, `band ${band}`).toBe(band);
      expect(output.musicPlaying, `band ${band}`).toBe(SLUGS[band]);
    }
    // The summit's track, reached by climbing to it and never by counting.
    expect(output.musicPlaying).toBe(SLUGS[10]);
  });

  it("never moves down a band during a run", () => {
    const output = new FakeOutput();
    const director = directorOver(output);
    learned = SLUGS.length;

    climbTo(director, middleOf(3), output);
    expect(output.musicPlaying).toBe(SLUGS[3]);
    const sofar = output.played.length;

    // Bouncing back and forth across the boundary below, as a climber does.
    for (const metres of [1_499, 1_501, 1_480, 1_502, 1_200, 1_505]) {
      director.atMetres(metres);
      for (const slug of output.prepared) output.arrive(slug);
      director.atMetres(metres);
    }
    expect(director.band).toBe(3);
    expect(output.musicPlaying).toBe(SLUGS[3]);
    expect(output.played.length, "nothing changed over").toBe(sofar);
  });

  it("crossfades exactly once per band change", () => {
    const output = new FakeOutput();
    const director = directorOver(output);
    learned = SLUGS.length;

    climbTo(director, middleOf(4), output);
    // Five tracks for five bands, each one once, in climb order.
    expect(output.played).toEqual(SLUGS.slice(0, 5));
    // The first was not a crossfade; the four changes each took three
    // seconds, which is what the brief asks for.
    const seconds = output.of("play").map((call) => call.seconds);
    expect(seconds).toEqual([0, ...Array(4).fill(CROSSFADE_SECONDS)]);
  });

  it("keeps playing when the player arrives before the music does", () => {
    const output = new FakeOutput();
    const director = directorOver(output);
    learned = SLUGS.length;

    climbTo(director, middleOf(0), output);
    expect(output.musicPlaying).toBe(SLUGS[0]);

    // Into the next band with nothing decoded for it. Several ticks pass.
    for (let tick = 0; tick < 6; tick += 1) director.atMetres(middleOf(1));
    expect(output.musicPlaying, "the band below is still playing").toBe(SLUGS[0]);
    expect(output.prepared).toContain(SLUGS[1]);

    // It lands, and the next tick changes over - with a crossfade, not a cut.
    output.arrive(SLUGS[1] as string);
    director.atMetres(middleOf(1));
    expect(output.musicPlaying).toBe(SLUGS[1]);
    expect(output.of("play").at(-1)?.seconds).toBe(CROSSFADE_SECONDS);
  });

  it("asks for the next band's track where its art is prefetched", () => {
    const output = new FakeOutput();
    const director = directorOver(output);
    learned = SLUGS.length;

    climbTo(director, 10, output);
    expect(output.prepared).toEqual([SLUGS[0]]);

    // Just short of the fraction: still only the band being climbed.
    director.atMetres(BAND_METRES * (PREFETCH_FRACTION - 0.05));
    expect(output.prepared).toEqual([SLUGS[0]]);

    // Past it, and the next band's track is asked for.
    director.atMetres(BAND_METRES * (PREFETCH_FRACTION + 0.05));
    expect(output.prepared).toEqual([SLUGS[0], SLUGS[1]]);
  });

  it("asks for nothing above what the server has mentioned", () => {
    const output = new FakeOutput();
    const director = directorOver(output);
    // Three bands learned, and the climber three-quarters of the way up the
    // third: the prefetch has nothing to reach for, and must not guess.
    learned = 3;
    climbTo(director, middleOf(2), output);
    director.atMetres(BAND_METRES * 2 + BAND_METRES * 0.9);
    expect(output.prepared).toEqual([SLUGS[0], SLUGS[1], SLUGS[2]]);
    expect(output.musicPlaying).toBe(SLUGS[2]);
  });

  it("fetches nothing while muted or with music at zero", () => {
    const muted = new FakeOutput();
    muted.muted = true;
    const mutedDirector = directorOver(muted);
    learned = SLUGS.length;
    climbTo(mutedDirector, middleOf(3), muted);
    expect(muted.prepared).toEqual([]);
    expect(muted.played).toEqual([]);

    const silent = new FakeOutput();
    silent.level = 0;
    const silentDirector = directorOver(silent);
    climbTo(silentDirector, middleOf(3), silent);
    expect(silent.prepared).toEqual([]);
    expect(silent.played).toEqual([]);

    // And it picks up when the player turns it on, from where they are.
    silent.level = 0.5;
    silentDirector.atMetres(middleOf(3));
    expect(silent.prepared).toEqual([SLUGS[3]]);
  });

  it("plays nothing before the player's first tap", () => {
    const output = new FakeOutput();
    output.musicReady = false;
    const director = directorOver(output);
    learned = SLUGS.length;

    climbTo(director, middleOf(2), output);
    expect(output.prepared).toEqual([]);
    expect(output.played).toEqual([]);

    // The tap. Nothing was queued: it starts from where the climber is.
    output.musicReady = true;
    director.atMetres(middleOf(2));
    expect(output.prepared).toEqual([SLUGS[2]]);
  });

  it("holds no more than two decoded tracks", () => {
    const output = new FakeOutput();
    const director = directorOver(output);
    learned = SLUGS.length;

    for (const band of [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]) {
      climbTo(director, middleOf(band), output);
      expect(output.musicResident.length, `at band ${band}`).toBeLessThanOrEqual(
        MAX_RESIDENT_TRACKS,
      );
      // And what is resident is always the one playing.
      expect(output.musicResident).toContain(SLUGS[band]);
    }
  });

  it("dips the music under a result screen, and lifts it for the next run", () => {
    const output = new FakeOutput();
    const director = directorOver(output);
    learned = SLUGS.length;
    climbTo(director, middleOf(2), output);

    director.ducked(true);
    expect(output.of("duck").at(-1)?.level).toBe(RESULT_DUCK);
    // The track does not change: the run that ended keeps its own music.
    expect(output.musicPlaying).toBe(SLUGS[2]);

    // A new run: back to the bottom, at full level.
    director.rewind();
    expect(output.of("duck").at(-1)?.level).toBe(1);
    expect(director.band).toBe(0);

    /**
     * The bottom band's track has to be fetched again, because two resident
     * tracks is the budget and a climb past the third band spends it. So the
     * run that just ended keeps playing until the bottom track lands - which
     * is the same rule as a band reached before its music, and it is why the
     * change is a crossfade rather than a cut.
     */
    expect(output.musicPlaying).toBe(SLUGS[2]);
    expect(output.prepared.at(-1)).toBe(SLUGS[0]);
    output.arrive(SLUGS[0] as string);
    director.tick(0, false);
    expect(output.musicPlaying).toBe(SLUGS[0]);
    expect(output.of("play").at(-1)?.seconds).toBe(CROSSFADE_SECONDS);
  });

  it("fades out when the tab goes away and comes back where it was", () => {
    const output = new FakeOutput();
    const director = directorOver(output);
    learned = SLUGS.length;
    climbTo(director, middleOf(1), output);

    director.hidden();
    expect(output.of("pause")).toHaveLength(1);
    director.shown();
    expect(output.of("resume")).toHaveLength(1);
    // Nothing restarted: the same track is still the one playing.
    expect(output.musicPlaying).toBe(SLUGS[1]);
  });
});
