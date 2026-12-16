/**
 * The published soundtrack (prompt M1, milestone 1).
 *
 * `bundle.test.ts` proves the *check* works by pointing it at pretend builds.
 * This points at the real folder: eleven tracks, each at its band's opaque
 * slug, each with loop points beside it, and nothing else in there. Ground
 * rule 4 is a rule about files on a server, so a test that only ever read
 * pretend files would be checking the checker and not the thing.
 *
 * It also holds the loop points themselves to what the loops actually are:
 * the files were built as half a second of the loop's ending, the loop, then
 * half a second of its beginning, so `loopStart` is 0.5 by construction and
 * `loopEnd` is 0.5 plus the loop's length. A sidecar that drifted from its
 * track would loop with a jump in it, and nothing else would notice.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { SCENE_SLUGS } from "@cosmic-jump/bands";
import { describe, expect, it } from "vitest";

const MUSIC = resolve("packages/client/public/music");
/** The development record, which stays in `tools/music` and never ships. */
const RECORD = resolve("tools/music/loops.json");

interface Sidecar {
  readonly loopStart: number;
  readonly loopEnd: number;
}

const sidecar = (slug: string): Sidecar =>
  JSON.parse(readFileSync(join(MUSIC, `${slug}.json`), "utf8")) as Sidecar;

describe("the published soundtrack", () => {
  it("is one track per band, at the band's own scene slug", () => {
    for (const slug of SCENE_SLUGS) {
      const track = statSync(join(MUSIC, `${slug}.mp3`));
      // A 90-second loop at 160 kbps is about 1.8 MB. Anything far from that
      // is a file that did not survive the copy.
      expect(track.size, `${slug}.mp3`).toBeGreaterThan(1_000_000);
      expect(track.size, `${slug}.mp3`).toBeLessThan(3_000_000);
    }
  });

  it("holds nothing a reader could count the bands with", () => {
    const allowed = new Set<string>();
    for (const slug of SCENE_SLUGS) {
      allowed.add(`${slug}.mp3`);
      allowed.add(`${slug}.json`);
    }
    const found = readdirSync(MUSIC);
    // Exactly the whitelist: no `band_01.mp3`, no `loops.json`, no
    // `seam-check.mp3`, and nothing anyone could ask for by guessing.
    expect([...found].sort()).toEqual([...allowed].sort());
    // And no name anyone could walk: not `band_01.mp3`, not `01.mp3`, not
    // `track-1.json`. A slug ends in digits often enough, so this asks
    // whether the *whole* name is an index rather than whether it has one.
    for (const entry of found) expect(entry).not.toMatch(/^[a-z-]*[_-]?\d{1,2}\.(mp3|json)$/i);
  });

  it("gives each track its own loop points, and nothing else", () => {
    for (const slug of SCENE_SLUGS) {
      const points = sidecar(slug);
      expect(Object.keys(points).sort()).toEqual(["loopEnd", "loopStart"]);
      // Half a second of the loop's own ending comes first, by construction.
      expect(points.loopStart).toBe(0.5);
      expect(points.loopEnd).toBeGreaterThan(points.loopStart);
      // About 90 seconds of music, which is what the owner asked for.
      const seconds = points.loopEnd - points.loopStart;
      expect(seconds, slug).toBeGreaterThan(80);
      expect(seconds, slug).toBeLessThan(100);
    }
  });

  it("matches the record of how the loops were cut", () => {
    const record = JSON.parse(readFileSync(RECORD, "utf8")) as Record<
      string,
      { readonly loopStart: number; readonly loopEnd: number; readonly loopSeconds: number }
    >;
    expect(Object.keys(record)).toHaveLength(SCENE_SLUGS.length);
    for (const [index, slug] of SCENE_SLUGS.entries()) {
      const cut = record[String(index + 1)];
      expect(cut, `band ${index + 1} in the record`).toBeDefined();
      const points = sidecar(slug);
      expect(points.loopStart).toBe(cut?.loopStart);
      expect(points.loopEnd).toBe(cut?.loopEnd);
      // The record's own two numbers agree with each other, which is what
      // says the sidecar describes the file rather than a file like it.
      expect(points.loopEnd - points.loopStart).toBeCloseTo(cut?.loopSeconds ?? -1, 5);
    }
  });

  it("keeps the record out of the client's public folder", () => {
    // Said twice on purpose: the whitelist above would catch it, and this
    // says what it is that must not be there.
    expect(() => statSync(join(MUSIC, "loops.json"))).toThrow();
    expect(() => statSync(join(MUSIC, "seam-check.mp3"))).toThrow();
  });
});
