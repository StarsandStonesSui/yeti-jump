/**
 * Publishing the soundtrack (prompt M1, milestone 1).
 *
 *   pnpm music:publish
 *
 * Copies the cut loops into `packages/client/public/music` **under each
 * band's opaque scene slug**, and writes a sidecar beside each one carrying
 * only that track's loop points.
 *
 * Why the slug, and why a sidecar per track (ground rule 4, amendment 4.2.2):
 *
 * - `band_01.mp3 … band_11.mp3` in a public folder is the band count. Anyone
 *   could ask for `band_12.mp3`, get a 404, and know where the climb ends.
 *   The slugs are the same opaque names the scene art already uses, so a
 *   track is reachable only by a client that has been told about its band.
 * - The loop points have to travel with the track rather than in one table,
 *   for the same reason: a table of eleven entries in the bundle is the band
 *   count however opaque its keys are.
 *
 * `loops.json` beside this script is the development record of how the loops
 * were cut - tempo, bar count, the seam measurements - and is **never copied
 * into the build**: it lists all eleven tracks in climb order, with their
 * names. It stays here, next to `cut-loops.py` and `finish-loops.py`, which
 * are the record of how the cutting was done and are not part of the build.
 */
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { SCENE_SLUGS } from "@cosmic-jump/bands";

const here = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(here, "../..");
/** The owner's cut loops. Treated like `assets/raw`: read, never written. */
const SOURCE = resolve(REPO, "Claude outputs/music-loops");
const TARGET = resolve(REPO, "packages/client/public/music");

interface LoopRecord {
  readonly file: string;
  readonly loopStart: number;
  readonly loopEnd: number;
}

/** What the client is given for a track: two numbers, and nothing else. */
export interface LoopPoints {
  readonly loopStart: number;
  readonly loopEnd: number;
}

export const publishMusic = (
  source: string = SOURCE,
  target: string = TARGET,
): { tracks: number } => {
  const record = JSON.parse(readFileSync(join(source, "loops.json"), "utf8")) as Record<
    string,
    LoopRecord
  >;
  mkdirSync(target, { recursive: true });

  let tracks = 0;
  for (const [index, slug] of SCENE_SLUGS.entries()) {
    // The record is keyed by the band's number as a person counts them, 1-11.
    const entry = record[String(index + 1)];
    if (!entry) throw new Error(`loops.json has no track for band ${index + 1}`);
    const { loopStart, loopEnd } = entry;
    if (!(Number.isFinite(loopStart) && Number.isFinite(loopEnd) && loopEnd > loopStart)) {
      throw new Error(`band ${index + 1} has no usable loop points`);
    }
    copyFileSync(join(source, entry.file), join(target, `${slug}.mp3`));
    // Two numbers. Not the name, not the tempo, not the band's number: a
    // sidecar a player's browser can read says nothing about the climb.
    const sidecar: LoopPoints = { loopStart, loopEnd };
    writeFileSync(join(target, `${slug}.json`), `${JSON.stringify(sidecar, null, 2)}\n`);
    tracks += 1;
  }
  return { tracks };
};

const invoked = (process.argv[1] ?? "").replace(/\\/g, "/");
if (invoked.endsWith("tools/music/publish.ts")) {
  const { tracks } = publishMusic();
  console.log(
    `cosmic-jump: ${tracks} tracks published under their bands' scene slugs, each with its loop points.`,
  );
}
