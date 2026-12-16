/**
 * Sound files (amendment 4 §4.10.2, v1.8; Phase 3G, decision D).
 *
 * Every sound in the game is generated in code, so this folder is **empty and
 * the game is not silent** - which is the same art-optional rule amendment 3
 * gives the drawings, applied to audio. What this does is let a delivered file
 * replace one generated sound: `assets/raw/sounds/<id>.m4a` becomes
 * `public/sounds/<id>.m4a`, the manifest names it, and the client prefers it
 * over the voice of the same id.
 *
 * It is deliberately **not** part of the image pipeline. Nothing here is keyed,
 * scaled, measured or cached against a sprite: a sound file is copied, and the
 * only question asked of it is whether its name is one of the ids. Running it
 * through `discover`/`sprites` would mean teaching both of them that an asset
 * might not be an image, for a step that is one copy.
 *
 * **Format: `.m4a` (AAC-LC).** It is the one container that plays on Chrome,
 * on Safari on iPhone and on Android Chrome with no transcoding, and it is
 * what `decodeAudioData` accepts on all three. `.mp3` and `.wav` are accepted
 * too, because both decode everywhere as well and a short sting in either is
 * no trouble - but `.m4a` is the format to deliver in, and it is the one the
 * report names.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync } from "node:fs";
import { extname, join } from "node:path";
import { isSoundId } from "../../../packages/client/src/sound/ids.js";
import { type Finding, fail, info, pass, warn } from "./findings.js";
import { RAW, SOUNDS_OUT, rel } from "./paths.js";
import { serialise } from "./manifests.js";

/** Accepted containers, best first. The owner's choice is the first one. */
export const SOUND_EXTENSIONS = [".m4a", ".mp3", ".wav"] as const;
/** The one to deliver in. Reported, so the choice is in the build output. */
export const SOUND_FORMAT = ".m4a";

/** Anything a file system leaves lying about. */
const IGNORED = new Set([".DS_Store", "Thumbs.db", ".gitkeep"]);

export interface SoundFile {
  readonly id: string;
  readonly raw: string;
  /** The published name, relative to the manifest. */
  readonly src: string;
}

export interface SoundDiscovery {
  readonly files: readonly SoundFile[];
  readonly findings: Finding[];
}

export const soundsIn = (): string => join(RAW, "sounds");

/**
 * Reads `assets/raw/sounds`.
 *
 * Reports and skips anything that is not a sound: a name that is not an id, a
 * container nothing can decode, a folder, two files claiming the same id. None
 * of them fails the build, because none of them can break the game - the
 * generated sound stays in place - but every one of them is something the
 * person who delivered it wants to know about.
 */
export const discoverSounds = (): SoundDiscovery => {
  const dir = soundsIn();
  const findings: Finding[] = [];
  if (!existsSync(dir)) {
    // Said out loud rather than passed over in silence: the folder not being
    // there is the ordinary state of this game, and the report should say so
    // once rather than leaving the reader to wonder whether sound was built.
    findings.push(
      info(
        rel(dir),
        "sound",
        `no folder, so every sound is generated in code; a file at assets/raw/sounds/<id>${SOUND_FORMAT} replaces one`,
      ),
    );
    return { files: [], findings };
  }

  const files: SoundFile[] = [];
  const claimed = new Map<string, string>();
  const doubled = new Set<string>();

  for (const name of readdirSync(dir).sort()) {
    if (IGNORED.has(name)) continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      findings.push(
        warn(rel(full), "discovery", "unexpected folder, skipped", "Sounds are flat: assets/raw/sounds/<id>.m4a."),
      );
      continue;
    }
    const ext = extname(name).toLowerCase();
    const id = name.slice(0, name.length - ext.length);
    if (!(SOUND_EXTENSIONS as readonly string[]).includes(ext)) {
      findings.push(
        warn(
          rel(full),
          "discovery",
          "not a sound the pipeline accepts, skipped",
          `Use ${SOUND_EXTENSIONS.join(", ")}; ${SOUND_FORMAT} is the one that plays everywhere.`,
        ),
      );
      continue;
    }
    if (!isSoundId(id)) {
      findings.push(
        warn(
          rel(full),
          "sound id",
          `"${id}" is not a sound id, skipped`,
          "The ids are in packages/client/src/sound/ids.ts, one per action. The generated sound is used for every id with no file.",
        ),
      );
      continue;
    }
    const already = claimed.get(id);
    if (already !== undefined) {
      // A second claim fails, and the first one goes with it: publishing one
      // of two files that disagree is choosing for the owner by file-system
      // order. The generated sound covers the id until one of them is gone.
      doubled.add(id);
      findings.push(
        fail(
          rel(full),
          "sound id",
          `${id} is already delivered as ${already}`,
          "One file per id. Delete whichever is not wanted; until then neither is published and the generated sound is used.",
        ),
      );
      continue;
    }
    claimed.set(id, name);
    files.push({ id, raw: name, src: name });
  }

  const kept = files.filter((file) => !doubled.has(file.id));

  for (const file of kept) {
    findings.push(pass(rel(join(dir, file.raw)), "sound", `${file.id} replaces the generated sound`));
  }
  if (kept.length === 0 && findings.length === 0) {
    findings.push(
      info(rel(dir), "sound", "no files delivered; every sound is generated in code"),
    );
  }
  return { files: kept, findings };
};

/**
 * `pnpm assets:check`'s half: the published side, against the raw side.
 *
 * Nothing is reprocessed, so what there is to check is that the manifest
 * matches what is delivered and that every file it names exists. A manifest
 * naming a file that is gone is the one failure that would be heard rather
 * than seen - a 404 on a sound the client was told it had - and a sound that
 * silently fell back to its voice is exactly the kind of thing nobody notices
 * for a month.
 */
export const soundsOnDisk = (): Finding[] => {
  const path = soundManifestPath();
  const where = rel(path);
  // The raw side's findings go with it: `assets:check` is a path a person
  // runs on its own, and an unknown id is worth reporting there too rather
  // than only on a build.
  const { files, findings } = discoverSounds();

  if (!existsSync(path)) {
    if (files.length > 0) {
      findings.push(
        fail(where, "sounds manifest", "sound files exist but there is no manifest", "Run pnpm assets:build."),
      );
    }
    return findings;
  }

  let manifest: { sounds?: Record<string, string> };
  try {
    manifest = JSON.parse(readFileSync(path, "utf8")) as { sounds?: Record<string, string> };
  } catch (error) {
    return [fail(where, "sounds manifest", `not valid JSON: ${(error as Error).message}`, "Rebuild with pnpm assets:build.")];
  }
  const named = manifest.sounds ?? {};

  for (const [id, src] of Object.entries(named)) {
    if (!isSoundId(id)) {
      findings.push(fail(where, "sounds manifest", `names "${id}", which is not a sound id`, "Rebuild with pnpm assets:build."));
      continue;
    }
    if (!existsSync(join(SOUNDS_OUT, src))) {
      findings.push(fail(`${rel(SOUNDS_OUT)}/${src}`, "missing asset", "named by the manifest but not on disk", "Rebuild with pnpm assets:build."));
    }
  }
  for (const file of files) {
    if (named[file.id] === undefined) {
      findings.push(fail(where, "sounds manifest", `${file.id} is delivered but not in the manifest`, "Run pnpm assets:build."));
    }
  }
  if (findings.length === 0) {
    findings.push(
      pass(where, "sounds manifest", files.length === 0 ? "no files; every sound is generated" : `${files.length} delivered`),
    );
  }
  return findings;
};

/** The manifest the client loads. Ids to published file names. */
export const buildSoundManifest = (files: readonly SoundFile[]): Record<string, unknown> => ({
  format: SOUND_FORMAT,
  sounds: Object.fromEntries([...files].sort((a, b) => (a.id < b.id ? -1 : 1)).map((f) => [f.id, f.src])),
});

export const soundManifestPath = (): string => join(SOUNDS_OUT, "sounds.json");

/**
 * Copies the delivered files and writes the manifest.
 *
 * **Always written, even empty**, for the reason the enemy manifest is: an
 * absent manifest and an empty one mean the same thing to the client - every
 * sound is generated - and writing it keeps the folder from looking like a
 * mistake. Returns the paths written, so the caller can report them.
 */
export const buildSounds = (
  files: readonly SoundFile[],
  write: (path: string, bytes: Buffer) => void,
): string[] => {
  mkdirSync(SOUNDS_OUT, { recursive: true });
  const written: string[] = [];
  for (const file of files) {
    const to = join(SOUNDS_OUT, file.src);
    copyFileSync(join(soundsIn(), file.raw), to);
    written.push(to);
  }
  write(soundManifestPath(), serialise(buildSoundManifest(files)));
  written.push(soundManifestPath());
  return written;
};
