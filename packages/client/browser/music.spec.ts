import { type Page, expect, test } from "@playwright/test";
import { bandIdentityFor, installServer } from "./server.js";

/**
 * The soundtrack in a real browser (prompt M1, milestone 2).
 *
 * The unit tests say which track should play and when, against a fake output.
 * What only a browser can say is that the real thing works: that an mp3 at an
 * opaque name is fetched, decoded, started at its loop point and crossfaded,
 * that the budget of two decoded tracks is a budget a real decoder keeps, and
 * that **nothing reaches the network before the player's first tap or while
 * music is off** - which is a claim about requests, and requests are what a
 * browser has.
 *
 * It is deliberately short. Each track is 1.8 MB on the wire and about 34 MB
 * decoded, so a spec that exercised all eleven in both engines would cost
 * minutes and prove nothing the first two do not (ground rule: keep runs
 * lean).
 */

interface Handle {
  game: { currentPhase: string };
  bands: { learnBand: (index: number, identity: Record<string, unknown>) => void };
  sound: {
    audio: {
      musicReady: boolean;
      musicPlaying: string | null;
      musicResident: readonly string[];
      musicBytes: number;
      setMuted: (muted: boolean) => void;
      setMusicVolume: (level: number) => void;
    };
    music: { band: number; atMetres: (metres: number) => void };
    tick: () => void;
  };
}

/** The page-side window, with the handle and the looks a spec planted on it. */
type Planted = {
  __cosmicJump: Handle;
  __bands: Record<string, unknown>[];
};

/** Every `/music/...` the page asked for, in order. */
const watchMusic = (page: Page): string[] => {
  const asked: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith("/music/")) asked.push(path);
  });
  return asked;
};

/**
 * Opens the game without tapping anything, so audio is still locked.
 *
 * **It skips where the browser has no Web Audio.** Playwright's WebKit build
 * on Windows defines neither `AudioContext` nor `webkitAudioContext`, so no
 * track can be decoded there and no claim in this file can be made or
 * refuted. The engine already handles that - `unlock()` finds no constructor
 * and returns, the director's gate is false forever, and the rest of the
 * suite passes on WebKit unchanged - so what is skipped is the measurement,
 * not the behaviour. It is a capability check rather than a browser name, so
 * the day that build gains Web Audio these run.
 */
const openSilently = async (page: Page, path = "/play"): Promise<void> => {
  await installServer(page);
  await page.goto(path);
  await page.waitForFunction(() => Boolean((window as never as { __cosmicJump?: unknown }).__cosmicJump));
  const audible = await page.evaluate(
    () => "AudioContext" in window || "webkitAudioContext" in window,
  );
  test.skip(!audible, "this browser build has no Web Audio at all, so no track can play");
};

/**
 * Hands the real slugs to the page, as a chunk would.
 *
 * A spec may know them - it is not the bundle - and the band's look still
 * arrives the way `bands.spec.ts` delivers one: through the client's own band
 * registry, which is what a chunk writes.
 */
const plantBands = async (page: Page, count: number): Promise<void> => {
  await page.evaluate(
    (looks) => {
      const planted = window as never as Planted;
      planted.__bands = looks as Record<string, unknown>[];
      for (const [band, look] of looks.entries()) {
        planted.__cosmicJump.bands.learnBand(band, look as Record<string, unknown>);
      }
    },
    Array.from({ length: count }, (_, index) => bandIdentityFor(index)),
  );
};

/**
 * Opens a climb by pressing the button a player presses.
 *
 * The press is the point: it is a real user gesture, which is the only thing
 * that may create an `AudioContext`, and the page's own capture listener
 * unlocks on it. A test that called `unlock()` itself would be testing a
 * different game from the one people play.
 */
const openAndTap = async (page: Page, path = "/play"): Promise<void> => {
  await openSilently(page, path);
  await page.locator("#attract-go").click();
  await page.waitForFunction(() => (window as never as Planted).__cosmicJump.sound.audio.musicReady);
};

/** Waits for a slug to be the track playing, ticking the director meanwhile. */
const waits = (page: Page, slug: string, metres: number): Promise<unknown> =>
  page.waitForFunction(
    ([want, at]) => {
      const { sound } = (window as never as Planted).__cosmicJump;
      sound.music.atMetres(at as number);
      return sound.audio.musicPlaying === want;
    },
    [slug, metres] as [string, number],
    { timeout: 25_000, polling: 150 },
  );

const slugOf = (band: number): string => bandIdentityFor(band).scene as string;

test.describe("the soundtrack", () => {
  test("plays the bottom band's track after the player's first tap", async ({ page }) => {
    const asked = watchMusic(page);
    await openSilently(page);
    await plantBands(page, 2);

    // Before the tap: a context cannot exist, so nothing has been asked for.
    expect(
      await page.evaluate(() => (window as never as Planted).__cosmicJump.sound.audio.musicReady),
    ).toBe(false);
    await page.evaluate(() => (window as never as Planted).__cosmicJump.sound.tick());
    expect(asked).toEqual([]);

    // The tap. `#attract-go` opens a climb, which is also the unlock.
    await page.locator("#attract-go").click();
    await page.waitForFunction(() => (window as never as Planted).__cosmicJump.sound.audio.musicReady);
    await plantBands(page, 2);
    await waits(page, slugOf(0), 100);

    // The track and its loop points, each at the band's own opaque name.
    expect(asked).toContain(`/music/${slugOf(0)}.mp3`);
    expect(asked).toContain(`/music/${slugOf(0)}.json`);
    // Nothing numbered, and nothing that would let a reader count the bands.
    for (const path of asked) expect(path).not.toMatch(/band[_-]?\d/);

    // A real decoder, a real buffer: one whole track, about 93 seconds of
    // stereo. Its size in bytes depends on the computer, not the game: a
    // browser decodes at the rate of the default playback device, which is
    // 44.1 or 48 kHz on most machines (about 34 MB here) and can be 16 kHz,
    // for example with a headset set as the default (about 12 MB). So the
    // check is on the seconds held, at the context's own rate.
    const bytes = await page.evaluate(
      () => (window as never as Planted).__cosmicJump.sound.audio.musicBytes,
    );
    const rate = await page.evaluate(async () => {
      const probe = new AudioContext();
      const sampleRate = probe.sampleRate;
      await probe.close();
      return sampleRate;
    });
    const seconds = bytes / (rate * 2 * 4);
    expect(seconds).toBeGreaterThan(85);
    expect(seconds).toBeLessThan(100);
    // The memory budget, as it was set: under 45 MB at the usual rates.
    if (rate <= 48_000) expect(bytes).toBeLessThan(45_000_000);
  });

  test("crossfades at a band boundary and holds two decoded tracks", async ({ page }) => {
    test.setTimeout(120_000);
    await openAndTap(page);
    await plantBands(page, 4);
    await waits(page, slugOf(0), 100);

    for (const band of [1, 2, 3]) {
      await waits(page, slugOf(band), band * 500 + 250);
      const resident = await page.evaluate(() => [
        ...(window as never as Planted).__cosmicJump.sound.audio.musicResident,
      ]);
      // Ground rule 6, measured in a browser with a real decoder: never a
      // third buffer, and what is held always includes what is sounding.
      expect(resident.length, `at band ${band}`).toBeLessThanOrEqual(2);
      expect(resident).toContain(slugOf(band));
    }

    // Music only moves up: back down a band changes nothing.
    const after = await page.evaluate(() => {
      const { sound } = (window as never as Planted).__cosmicJump;
      sound.music.atMetres(120);
      return { playing: sound.audio.musicPlaying, band: sound.music.band };
    });
    expect(after).toEqual({ playing: slugOf(3), band: 3 });
  });

  test("fetches nothing at all while music is off", async ({ page }) => {
    const asked = watchMusic(page);
    await openSilently(page);
    /**
     * Muted **before the unlock**, which is the case that matters: a player
     * who arrives with sound off should never pay for 20 MB of music they
     * have said they do not want (ground rule 7). Muting after the tap would
     * leave the tick that runs in between free to fetch the first track,
     * which is what the first run of this test caught.
     */
    await page.evaluate(() =>
      (window as never as Planted).__cosmicJump.sound.audio.setMuted(true),
    );
    await page.locator("#attract-go").click();
    await page.waitForFunction(() => (window as never as Planted).__cosmicJump.sound.audio.musicReady);
    await plantBands(page, 3);

    // And climbing three bands with it muted: not one request.
    await page.evaluate(() => {
      const { sound } = (window as never as Planted).__cosmicJump;
      for (let band = 0; band < 3; band += 1) sound.music.atMetres(band * 500 + 250);
    });
    expect(asked).toEqual([]);

    // Music at zero with sound unmuted is the same answer.
    await page.evaluate(() => {
      const { sound } = (window as never as Planted).__cosmicJump;
      sound.audio.setMuted(false);
      sound.audio.setMusicVolume(0);
      for (let band = 0; band < 3; band += 1) sound.music.atMetres(band * 500 + 250);
    });
    expect(asked).toEqual([]);

    // And it starts when the player turns it on, from where they are.
    await page.evaluate(() =>
      (window as never as Planted).__cosmicJump.sound.audio.setMusicVolume(0.5),
    );
    await waits(page, slugOf(2), 1_250);
    expect(asked.some((path) => path.includes(slugOf(2)))).toBe(true);
  });

  test("publishes loops a decoder can join without a gap", async ({ page }) => {
    test.setTimeout(120_000);
    await openSilently(page);

    /**
     * The machine-checkable half of "no gap at any loop point".
     *
     * Each file is half a second of the loop's own ending, then the loop,
     * then half a second of its beginning, and it is played from `loopStart`
     * to `loopEnd`. So three things have to be true of what *this* browser's
     * decoder produces: the loop ends inside the file, there is half a second
     * of audio after it to fall back on, and the decoder added no offset of
     * its own at the front. The other half - that the join is inaudible - is
     * a listening test, and the owner's.
     *
     * Three tracks rather than eleven: the question is about the decoder, and
     * the decoder does not vary by track. The sidecars are checked against
     * the record of how all eleven were cut in `test/music.test.ts`.
     */
    const rows = await page.evaluate(async (slugs) => {
      const context = new OfflineAudioContext(2, 44_100, 44_100);
      const out: { slug: string; duration: number; loopEnd: number; pad: number }[] = [];
      for (const slug of slugs) {
        const points = (await (await fetch(`/music/${slug}.json`)).json()) as {
          loopStart: number;
          loopEnd: number;
        };
        const audio = await fetch(`/music/${slug}.mp3`);
        const buffer = await context.decodeAudioData(await audio.arrayBuffer());
        out.push({
          slug,
          duration: buffer.duration,
          loopEnd: points.loopEnd,
          pad: buffer.duration - points.loopEnd,
        });
      }
      return out;
    }, [0, 5, 10].map(slugOf));

    expect(rows).toHaveLength(3);
    for (const row of rows) {
      expect(row.loopEnd, row.slug).toBeLessThanOrEqual(row.duration);
      // Half a second of the loop's own beginning after it, within a frame
      // of mp3 (26 ms). Less than that and a decoder's own padding could
      // leave the source reading silence at the join.
      expect(row.pad, row.slug).toBeGreaterThan(0.45);
      expect(row.pad, row.slug).toBeLessThan(0.56);
    }
  });

  test("is the same soundtrack in Yeti Jump", async ({ page }) => {
    // Both editions share the tracks, so the slug a Yeti climb asks for is
    // the slug a Cosmic Jump climb asks for. Nothing in the music layer
    // checks which edition it is in.
    const asked = watchMusic(page);
    await openSilently(page, "/yeti/play");
    // Yeti Jump's Climb button wants a wallet, so the unlock comes from a tap
    // on a control that needs nothing: the guide tab, which every screen has.
    await page.locator("#guide-rules-tab").click();
    await page.waitForFunction(() => (window as never as Planted).__cosmicJump.sound.audio.musicReady);
    await plantBands(page, 2);
    await waits(page, slugOf(0), 100);
    expect(asked).toContain(`/music/${slugOf(0)}.mp3`);
  });
});
