/**
 * Manifests (amendment 3 section 6).
 *
 * Validated with the client's own parser, not a copy of its rules: the client
 * is what will read these, so the client decides what valid means.
 *
 * Images are handed to sharp as bytes rather than as paths. Given a path,
 * libvips may keep the file mapped after the read, and on Windows a mapped
 * file cannot be deleted - which silently broke retiring a layer, because the
 * output it had written could no longer be taken back.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import {
  AUTHORING_SCALE,
  LAYER_DEFAULTS,
  LAYER_IDS,
  type LayerId,
  parseManifest,
} from "../../../packages/client/src/scene/manifest.js";
import { BAND_TABLE, type PlatformSet } from "./bands.js";
import { BAND_BUDGET_BYTES, decodedBytes } from "./checks.js";
import type { PropPlacement } from "./discover.js";
import { PLAYER_BOX, PLAYER_CANVAS, weaponCanvas } from "./sprites.js";
import { type Finding, fail, pass, warn } from "./findings.js";
import { climbsOf, factionOf, speciesOf } from "./characters.js";
import { GRIP_POSES, POSE_GRIPS, WEAPON_GRIPS } from "./grips.js";
import { ENEMIES_OUT, PLATFORMS_OUT, PLAYER_OUT, POWERUPS_OUT, SCENE, WEAPONS_OUT, rel, sceneFolder } from "./paths.js";

/** Props draw with the mid layer (amendment 2), whatever props.json asks for. */
export const PROP_PARALLAX = LAYER_DEFAULTS.mid.parallax;

export interface LayerResult {
  readonly layer: LayerId;
  readonly src: string;
  readonly width: number;
  readonly height: number;
}

export interface PropResult {
  readonly raw: string;
  readonly src: string;
  readonly width: number;
  readonly height: number;
}

export const manifestPath = (band: number): string => join(SCENE, `${sceneFolder(band)}.json`);

/** Builds the manifest object for one band. Layers appear only if processed. */
export const buildBandManifest = (
  band: number,
  layers: readonly LayerResult[],
  props: readonly PropResult[],
  placements: readonly PropPlacement[],
  findings: Finding[],
): Record<string, unknown> => {
  const entry = BAND_TABLE[band];
  if (!entry) throw new Error(`no band ${band}`);
  const where = rel(manifestPath(band));

  const layerEntries = LAYER_IDS.flatMap((id) => {
    const result = layers.find((l) => l.layer === id);
    if (!result) return [];
    const defaults = LAYER_DEFAULTS[id];
    return [
      {
        id,
        src: result.src,
        parallax: defaults.parallax,
        tile: defaults.tile,
        // Read from the image, never the table: a mismatch here is a seam.
        ...(defaults.tile ? { tileHeight: result.height } : {}),
        ...(defaults.opacity !== 1 ? { opacity: defaults.opacity } : {}),
        ...(defaults.drawOverPlayer ? { drawOverPlayer: true } : {}),
      },
    ];
  });

  const propEntries = placements.flatMap((placement) => {
    const result = props.find((p) => p.raw === placement.file);
    if (!result) return [];
    if (placement.parallax !== undefined && placement.parallax !== PROP_PARALLAX) {
      findings.push(
        warn(
          where,
          "prop parallax",
          `${placement.file} asks for parallax ${placement.parallax}`,
          `Props draw with the mid layer at ${PROP_PARALLAX}; the value is ignored. A prop on another layer needs a renderer change.`,
        ),
      );
    }
    return [{ src: result.src, metres: placement.metres, x: placement.x, width: result.width, height: result.height }];
  });

  return {
    band,
    name: entry.name,
    fallbackBase: entry.base,
    accent: entry.accent,
    ...(entry.platformSet !== null ? { platformSet: entry.platformSet } : {}),
    layers: layerEntries,
    props: propEntries,
  };
};

export const serialise = (value: unknown): Buffer => Buffer.from(`${JSON.stringify(value, null, 2)}\n`);

/** Schema validation with the client's parser. A failure is a FAIL, never a warning. */
export const validateBandManifest = (manifest: unknown, where: string): Finding => {
  try {
    parseManifest(manifest, where);
    return pass(where, "manifest schema", "valid");
  } catch (error) {
    return fail(where, "manifest schema", (error as Error).message, "A pipeline bug if the pipeline wrote it; fix by hand if you edited it.");
  }
};

/**
 * The characters the player may choose between, and the one fact the client
 * needs in order to draw any of them: where the collision box sits inside the
 * sprite. Every character is drawn on the same canvas against the same box, so
 * choosing one can never change where the player collides - only what is seen.
 */
export const buildCharacterManifest = (
  characters: ReadonlyArray<{ id: string; poses: Record<string, string>; artTop?: number }>,
): Record<string, unknown> => ({
  canvas: { width: PLAYER_CANVAS.width, height: PLAYER_CANVAS.height },
  // The sprite is authored at twice world scale, as every layer is.
  scale: AUTHORING_SCALE,
  box: {
    x: PLAYER_BOX.x0,
    y: PLAYER_BOX.y0,
    width: PLAYER_BOX.x1 - PLAYER_BOX.x0,
    height: PLAYER_BOX.y1 - PLAYER_BOX.y0,
  },
  characters: [...characters]
    .sort((a, b) => (a.id < b.id ? -1 : 1))
    .map((character) => ({
      id: character.id,
      name: characterName(character.id),
      // Two fields, not one (amendment 4.7.2, v1.2). The species is the
      // costume and never reaches the tape; the faction is what the tape
      // carries, because it picks the weapon. Keeping them apart here is what
      // makes all 36 combinations a data change rather than a code change.
      species: speciesOf(character.id),
      // Zero means no faction, and a character with none is kept out of the
      // picker: it would leave the climber with no weapon.
      faction: factionOf(character.id),
      // The topmost solid row of this character's art, in source pixels of the
      // same canvas `box` is given in (Phase 3D, decision I).
      //
      // The Halo is worn above the head, and the collision box is the wrong
      // thing to hang it from: every character overhangs the box, by a
      // different amount, so a halo placed from the box cut into the art of
      // some characters and floated clear of others. This is where the drawing
      // actually starts, so a halo placed from it clears every head by the
      // same margin. Absent when no pose was measured, and the client falls
      // back to `box.y`, which is the old behaviour.
      ...(character.artTop !== undefined ? { artTop: character.artTop } : {}),
      // Where this character's hand is in each pose that can show a held
      // weapon, and which way it is turned (Phase 3I, decision J).
      //
      // In the same canvas pixels as `box` and `artTop`, recorded facing
      // right; the renderer mirrors about the canvas's centre line for a
      // climber facing left. **A pose with no entry draws no held weapon**,
      // which is the decision's "hide it rather than let it float", and a
      // character with no entries at all - Millhouse - never draws one.
      // The climbs this character is offered in, when it is not the whole
      // game (amendment 6, decision C).
      //
      // **Absent is the normal case** and means the game's own climbs; a list
      // names the climbs this character belongs to instead, which is how the
      // Yeti Jump cast stays inside Yeti Jump. The client filters the picker
      // on it and on nothing else, so adding a guest character is adding a
      // folder of art and a row in `CHARACTER_CLIMBS`.
      ...(climbsOf(character.id) === null ? {} : { climbs: [...(climbsOf(character.id) ?? [])] }),
      ...(POSE_GRIPS[character.id] === undefined
        ? {}
        : {
            grips: Object.fromEntries(
              GRIP_POSES.flatMap((pose) => {
                const grip = POSE_GRIPS[character.id]?.[pose];
                return grip === undefined ? [] : [[pose, { x: grip.x, y: grip.y, angle: grip.angle }]];
              }),
            ),
          }),
      poses: Object.fromEntries(Object.entries(character.poses).sort(([a], [b]) => (a < b ? -1 : 1))),
    })),
});

/**
 * The names the folder name cannot produce (amendment 6, decision A).
 *
 * The rule below title-cases every word of three letters or more, which is
 * right for seven characters out of eight and wrong for "lofi_the_yeti": the
 * character is **Lofi the Yeti**, with a small "the", and that is a name
 * somebody else owns rather than a style choice. One row here is cheaper and
 * more honest than a rule about little words, which would then have to decide
 * about "of" and "and" for names nobody has drawn yet.
 */
const CHARACTER_NAMES: Readonly<Record<string, string>> = {
  lofi_the_yeti: "Lofi the Yeti",
};

/**
 * "ninja_frog" -> "Ninja Frog". The folder name is the only place a character's
 * name lives, so renaming the folder renames it everywhere - except for the
 * handful of names `CHARACTER_NAMES` states outright.
 *
 * Words of two letters or fewer are upper-cased, because in a character's name
 * they are initials rather than words: "tv_head" is TV Head, not Tv Head.
 */
export const characterName = (id: string): string =>
  CHARACTER_NAMES[id] ??
  id
    .split("_")
    .filter(Boolean)
    .map((word) => (word.length <= 2 ? word.toUpperCase() : word.charAt(0).toUpperCase() + word.slice(1)))
    .join(" ");

export const characterManifestPath = (): string => join(PLAYER_OUT, "characters.json");

/**
 * The enemy frames that exist (Phase 3A).
 *
 * Every frame is optional and so is every enemy: one with nothing delivered
 * is simply absent, and the renderer draws it procedurally. That is the same
 * art-optional rule bands and platforms follow, and it is why this manifest
 * can be empty and the game still runs.
 */
export const buildEnemyManifest = (
  enemies: ReadonlyArray<{ id: string; frames: Record<string, string> }>,
): Record<string, unknown> => ({
  scale: AUTHORING_SCALE,
  enemies: [...enemies]
    .sort((a, b) => (a.id < b.id ? -1 : 1))
    .map((enemy) => ({
      id: enemy.id,
      frames: Object.fromEntries(Object.entries(enemy.frames).sort(([a], [b]) => (a < b ? -1 : 1))),
    })),
});

export const enemyManifestPath = (): string => join(ENEMIES_OUT, "enemies.json");

/**
 * The weapon frames that exist (Phase 3B).
 *
 * The same art-optional rule, for the same reason: every frame is optional
 * and so is every weapon, one with nothing delivered is simply absent, and
 * the client draws it procedurally. Right now this manifest is empty and the
 * game plays - which is the property worth having, because weapon art is six
 * sets of drawings that do not exist and the mechanics could not wait for
 * them.
 */
export const buildWeaponManifest = (
  weapons: ReadonlyArray<{ id: string; frames: Record<string, string> }>,
): Record<string, unknown> => ({
  scale: AUTHORING_SCALE,
  weapons: [...weapons]
    .sort((a, b) => (a.id < b.id ? -1 : 1))
    .map((weapon) => ({
      id: weapon.id,
      // Where a hand closes on this weapon's **held** art (Phase 3I,
      // decision J), in that frame's own authored canvas, which `canvas`
      // states so the number can be read without knowing `weaponCanvas`.
      // One grip per weapon, not per frame: the Flintlock's muzzle frames and
      // the Crossbow's `unloaded` are the same object in a different state,
      // held in the same place.
      //
      // Absent for a weapon that is never in a hand - the Meditation Barrier
      // is not an object and the Balloon Animal has no held frame - and the
      // renderer falls back to the middle of the art, which is where it drew
      // every weapon before this existed.
      ...(WEAPON_GRIPS[weapon.id] === undefined
        ? {}
        : {
            grip: {
              x: (WEAPON_GRIPS[weapon.id] as { x: number }).x,
              y: (WEAPON_GRIPS[weapon.id] as { y: number }).y,
              canvas: [weaponCanvas("held").width, weaponCanvas("held").height],
            },
          }),
      frames: Object.fromEntries(
        Object.entries(weapon.frames).sort(([a], [b]) => (a < b ? -1 : 1)),
      ),
    })),
});

export const weaponManifestPath = (): string => join(WEAPONS_OUT, "weapons.json");

/**
 * The power-up frames that exist (Phase 3C). Same art-optional rule, same
 * shape, same reason: a pickup with nothing delivered is drawn procedurally.
 */
export const buildPowerupManifest = (
  powerups: ReadonlyArray<{ id: string; frames: Record<string, string> }>,
): Record<string, unknown> => ({
  scale: AUTHORING_SCALE,
  powerups: [...powerups]
    .sort((a, b) => (a.id < b.id ? -1 : 1))
    .map((powerup) => ({
      id: powerup.id,
      frames: Object.fromEntries(
        Object.entries(powerup.frames).sort(([a], [b]) => (a < b ? -1 : 1)),
      ),
    })),
});

export const powerupManifestPath = (): string => join(POWERUPS_OUT, "powerups.json");

export const buildSetManifest = (set: PlatformSet, sprites: Record<string, string>): Record<string, unknown> => ({
  set,
  anchorX: 9,
  anchorY: 12,
  sprites,
});

export const setManifestPath = (set: PlatformSet): string => join(PLATFORMS_OUT, set, "set.json");

/**
 * Checks a band as it sits on disk: the manifest parses, every declared file
 * exists, tileHeight matches the real image, and the band fits its memory
 * budget. `assets:build` runs this after writing; `assets:check` runs only this.
 */
export const checkBandOnDisk = async (band: number): Promise<Finding[]> => {
  const path = manifestPath(band);
  const where = rel(path);
  if (!existsSync(path)) return [];
  const findings: Finding[] = [];

  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    return [fail(where, "manifest schema", `not valid JSON: ${(error as Error).message}`, "Rebuild with pnpm assets:build.")];
  }
  const schema = validateBandManifest(raw, where);
  findings.push(schema);
  if (schema.level === "FAIL") return findings;

  const manifest = parseManifest(raw, where);
  let bytes = 0;
  for (const layer of manifest.layers) {
    if (layer.src === null) continue;
    const file = join(SCENE, layer.src);
    if (!existsSync(file)) {
      findings.push(fail(where, "missing asset", `${layer.src} is declared but not on disk`, "Rebuild with pnpm assets:build."));
      continue;
    }
    const meta = await sharp(readFileSync(file)).metadata();
    const width = meta.width ?? 0;
    const height = meta.height ?? 0;
    bytes += decodedBytes(width, height);
    if (layer.tile) {
      if (layer.tileHeight !== height) {
        findings.push(fail(where, "tileHeight", `${layer.id} declares ${layer.tileHeight} but ${layer.src} is ${height} px tall`, "Rebuild; tileHeight must come from the image."));
      } else {
        findings.push(pass(where, "tileHeight", `${layer.id} ${height} px`));
      }
    }
  }
  for (const prop of manifest.props) {
    const file = join(SCENE, prop.src);
    if (!existsSync(file)) {
      findings.push(fail(where, "missing asset", `${prop.src} is declared but not on disk`, "Rebuild with pnpm assets:build."));
      continue;
    }
    const meta = await sharp(readFileSync(file)).metadata();
    bytes += decodedBytes(meta.width ?? 0, meta.height ?? 0);
  }

  const megabytes = `${(bytes / 1024 / 1024).toFixed(1)} MB decoded`;
  if (bytes > BAND_BUDGET_BYTES) {
    findings.push(fail(where, "memory budget", `${megabytes}, over the 16 MB budget`, "Drop or shrink props, or reduce a layer. Three bands are resident at once."));
  } else {
    findings.push(pass(where, "memory budget", megabytes));
  }
  return findings;
};
