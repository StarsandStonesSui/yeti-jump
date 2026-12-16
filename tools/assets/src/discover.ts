/**
 * Input discovery (amendment 3 section 1).
 *
 * Every asset is identified by its folder and filename. Anything that does not
 * match is reported and skipped, never guessed at: a file the pipeline has
 * guessed about is a file whose problems nobody will look for.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { PLATFORM_SETS, type PlatformSet } from "./bands.js";
import { type Finding, fail, info, warn } from "./findings.js";
import { RAW, rel } from "./paths.js";

export const INPUT_EXTENSIONS = [".png", ".jpg", ".jpeg", ".webp"] as const;
export const LAYERS = ["sky", "far", "mid", "near", "fore"] as const;
export type Layer = (typeof LAYERS)[number];
/**
 * Phase 3D adds `angled`, `thorny` and `solid` (amendment 4.4). They are
 * art-optional like every other kind: a set that has not delivered one draws
 * the procedural placeholder for it, and nothing generates these types in the
 * column until 3D milestone 2.
 *
 * The angled art is drawn **pushing right**. A left-pushing platform is the
 * same art mirrored by the renderer, so there is one file rather than two that
 * could disagree.
 */
export const PLATFORM_KINDS = [
  "static",
  "moving",
  "breakable",
  "vanishing",
  "angled",
  "thorny",
  "solid",
  "spring",
  "chunks",
] as const;
export type PlatformKind = (typeof PLATFORM_KINDS)[number];
/**
 * Phase 3A adds attack and hit. The hit pose shows when an enemy ends a run;
 * the attack pose waits for weapons in prompt 3B. Only neutral is required -
 * the renderer falls back to it for any pose a character does not have.
 *
 * **Phase 3I adds `attack_1` and `attack_2`** (amendment 4 v1.9's build,
 * decision D): a two-frame attack, the wind-up and the release, for a
 * character whose throw reads better over two drawings than one. They are
 * accepted **for any character**, not only Millhouse, and they do not replace
 * `attack`: a character may deliver one pose, or two, and the renderer takes
 * whichever it finds. The order matters and is stated once, in the client's
 * `attackPose`: `attack_1` for the first few frames of the attack window,
 * `attack_2` for the rest, and plain `attack` when only it was delivered.
 */
export const PLAYER_POSES = [
  "neutral",
  "rising",
  "falling",
  "summit",
  "attack",
  "attack_1",
  "attack_2",
  "hit",
] as const;
export type PlayerPose = (typeof PLAYER_POSES)[number];
/** A character's folder name, which is also its id in the manifest. */
export const CHARACTER_ID = /^[a-z0-9][a-z0-9_]*$/;

/**
 * Enemies (Phase 3A). One folder per enemy, each holding the frames that
 * enemy has; every frame is optional, and an enemy with none is drawn by the
 * procedural placeholder, the same art-optional rule bands and platforms
 * follow. The frame names differ per enemy because the enemies do.
 */
export const ENEMY_FRAMES: Readonly<Record<string, readonly string[]>> = {
  robot: ["idle", "windup", "punch", "glove", "hit", "destroyed"],
  squid: ["idle", "reach", "extended", "tentacle", "hit", "destroyed"],
  pug: ["idle", "yawn", "hit", "defeated"],
  pug_helmet: ["idle", "yawn", "knocked", "hit", "defeated"],
};
export const ENEMY_IDS = Object.keys(ENEMY_FRAMES);

/**
 * Names the art arrived under that mean a frame the pipeline already knows.
 *
 * The Squid's reach frame was delivered as `reaching.png`. Renaming the file
 * would be the obvious fix and is the wrong one: the artist's folder is the
 * source of truth for what was drawn, renaming it loses that, and the next
 * delivery would arrive under the same name again. Accepting both and saying
 * so costs one line and no information.
 *
 * Keyed by enemy so an alias cannot leak between two enemies that happen to
 * share a word.
 */
export const ENEMY_FRAME_ALIASES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  squid: { reaching: "reach" },
};

/** The frame an enemy's file name means, following any alias. */
export const enemyFrameFor = (enemy: string, stem: string): { frame: string; alias?: string } | null => {
  const frames = ENEMY_FRAMES[enemy];
  if (frames === undefined) return null;
  if (frames.includes(stem)) return { frame: stem };
  const aliased = ENEMY_FRAME_ALIASES[enemy]?.[stem];
  if (aliased !== undefined && frames.includes(aliased)) return { frame: aliased, alias: stem };
  return null;
};

/**
 * Weapons (Phase 3B). One folder per weapon, each holding the frames that
 * weapon has, and - like an enemy - every frame is optional: a weapon with
 * none is drawn by the procedural placeholder, the same art-optional rule
 * bands, platforms and enemies all follow.
 *
 * The frame names differ per weapon because the weapons do. The Monk's
 * `barrier_opaque`, `barrier_glass` and `barrier_ring` are three readings of
 * the same circle, because amendment 4.7.5 went back and forth on which it
 * should be and v1.2 settled on the character's own attack art plus a glow -
 * so the art may arrive in any of the three forms and the pipeline accepts
 * all of them rather than guessing which the artist meant.
 *
 * `agent_pistol`, not the design doc's "Glock": a trademark the game has no
 * reason to carry (amendment 4.7.4, v1.2).
 */
export const WEAPON_FRAMES: Readonly<Record<string, readonly string[]>> = {
  ninja_stars: ["held", "projectile", "impact", "stuck", "icon"],
  /**
   * The Lofi faction's (amendment 6, decision B). **The Ninja Stars' five
   * frames, one for one**, because the Snowball is their exact twin in the
   * simulation: `held` in the hand, `projectile` in the air, `impact` where it
   * hits an enemy, `stuck` where it lands on nothing, and `icon` for the fire
   * control and the HUD. One shared list would have been the obvious move and
   * is the wrong one - the frames a weapon has are a fact about its art, and
   * the next weapon to arrive with four of them would have to undo it.
   */
  snowball: ["held", "projectile", "impact", "stuck", "icon"],
  flintlock: ["held", "shot", "muzzle_1", "muzzle_2", "impact", "icon"],
  barrier: [
    "barrier_opaque",
    "barrier_glass",
    "barrier_ring",
    "activate",
    "fading",
    "contact",
    "icon",
  ],
  sword: ["held", "arc_start", "arc_full", "arc_end", "impact", "icon"],
  agent_pistol: ["held", "shot", "muzzle", "impact", "icon"],
  balloon_animals: [
    "dog",
    "dog_jump",
    "bird",
    "bird_flap",
    "giraffe_body",
    "giraffe_neck",
    "giraffe_head",
    "pop",
    "icon",
  ],
  // The Milly faction's (amendment 4 v1.9, decision B). Four frames, which is
  // the smallest set a projectile weapon can have: `held` for a character
  // carrying one, `projectile` for the loaf in the air, `impact` for where it
  // lands and `icon` for the fire control and the HUD.
  //
  // `held` is here although **Millhouse never draws it** (decision E): his own
  // poses already show him holding a baguette, so a second one drawn over them
  // would be two baguettes. It is for the other species once they can carry
  // the Milly faction, and the grip table in `grips.ts` is where "this pose
  // draws no held weapon" is recorded.
  baguette: ["held", "projectile", "impact", "icon"],
  // The three weapon pickups (amendment 4.5.5, 4.5.6, 4.5.7). They live here
  // rather than with the power-ups because what each of them is, is a weapon -
  // the weapon slot is how you get it, not what it does.
  ray_gun: ["pickup", "held", "bolt", "muzzle", "impact", "zap", "icon"],
  // `held` is the loaded crossbow and `unloaded` the empty one, which v1.5's
  // decision E settles as **the cooldown, drawn**: `held` shows while the
  // weapon is ready and `unloaded` for the 150 frames it is not. There is no
  // separate reload in the simulation.
  //
  // **`pickup` arrived in Phase 3I** (decision H). Until then the rung drew
  // the procedural glyph, because the client looks for a `pickup` frame and
  // nothing else: there was none to find. There is now, and the client
  // already prefers it for every weapon pickup, so the frame is the whole
  // change.
  crossbow: ["pickup", "held", "unloaded", "bolt", "impact", "icon"],
  // She is a companion rather than a thing in the hand (4.5.7), so her frames
  // are a hover cycle and a cast rather than a held pose and a muzzle:
  // `hover_1` and `hover_2` alternate, `cast` shows while she is firing,
  // `beam` is the shot and `sparkle` the hit. `pickup` arrived in 3I with the
  // Crossbow's, for the same reason.
  tiny_witch: ["pickup", "hover_1", "hover_2", "cast", "beam", "sparkle", "icon"],
};
export const WEAPON_IDS = Object.keys(WEAPON_FRAMES);

/**
 * Power-ups (Phase 3C). One folder per pickup, each holding the frames that
 * pickup has, and - like an enemy or a weapon - every frame is optional: one
 * with nothing delivered is drawn by the procedural placeholder.
 *
 * The Ray Gun is **not** here. It is a weapon that happens to arrive as a
 * pickup, so its frames are in `WEAPON_FRAMES` with the others.
 */
export const POWERUP_FRAMES: Readonly<Record<string, readonly string[]>> = {
  spring_shoes: ["pickup", "pickup_glint", "worn", "worn_squash", "icon"],
  halo: ["pickup", "worn", "rescue_up", "rescue_down", "icon"],
  bubble: ["pickup", "shield", "pop_1", "pop_2", "icon"],
  rocket: ["pickup", "worn", "flame_1", "flame_2", "flame_3", "smoke", "icon"],
};
export const POWERUP_IDS = Object.keys(POWERUP_FRAMES);

/** Every key a sidecar may carry. Unknown keys are reported, not ignored. */
export interface Sidecar {
  surfaceY?: number;
  scale?: number;
  keyTolerance?: number;
  innerTolerance?: number;
  outerTolerance?: number;
  column?: "left" | "right";
  columnX?: number;
  erode?: number;
  fixMargins?: boolean;
  despill?: "edges" | "all" | "off";
  /** Alpha at or above this becomes fully opaque. For art that was never made solid. */
  solidify?: number;
  /**
   * Deliver the file but leave it out of the game. The raw art stays where it
   * is - nothing in assets/raw is ever deleted - the manifest simply does not
   * name the layer, and any output it wrote before is removed. This is how a
   * layer is retired without throwing the art away.
   */
  skip?: boolean;
}

const SIDECAR_KEYS: Record<keyof Sidecar, "number" | "boolean" | readonly string[]> = {
  surfaceY: "number",
  scale: "number",
  keyTolerance: "number",
  innerTolerance: "number",
  outerTolerance: "number",
  column: ["left", "right"],
  columnX: "number",
  erode: "number",
  fixMargins: "boolean",
  despill: ["edges", "all", "off"],
  solidify: "number",
  skip: "boolean",
};

export type Asset =
  | { kind: "layer"; band: number; layer: Layer }
  | { kind: "prop"; band: number; name: string }
  | { kind: "platform"; set: PlatformSet; sprite: PlatformKind }
  | { kind: "player"; character: string; pose: PlayerPose }
  | { kind: "enemy"; enemy: string; frame: string }
  | { kind: "weapon"; weapon: string; frame: string }
  | { kind: "powerup"; powerup: string; frame: string }
  | { kind: "crown" };

export interface RawFile {
  readonly path: string;
  /** Repository-relative, forward slashes. The asset's identity in reports and the cache. */
  readonly id: string;
  readonly asset: Asset;
  readonly sidecar: Sidecar;
  /** Raw bytes of the sidecar file, if any, for the cache key. */
  readonly sidecarBytes: Buffer | null;
}

export interface PropPlacement {
  readonly file: string;
  readonly metres: number;
  readonly x: number;
  readonly parallax?: number;
}

export interface Discovery {
  readonly files: RawFile[];
  /** Band index -> placements, for bands that supplied a props.json. */
  readonly props: Map<number, PropPlacement[]>;
  readonly findings: Finding[];
}

const IGNORED = new Set([".gitkeep", ".DS_Store", "Thumbs.db", "README.md", "desktop.ini"]);

const isImage = (name: string): boolean =>
  (INPUT_EXTENSIONS as readonly string[]).includes(extname(name).toLowerCase());

const stem = (name: string): string => basename(name, extname(name));

const parseSidecar = (path: string, findings: Finding[]): { sidecar: Sidecar; bytes: Buffer } | null => {
  const bytes = readFileSync(path);
  let parsed: unknown;
  try {
    parsed = JSON.parse(bytes.toString("utf8"));
  } catch (error) {
    findings.push(fail(rel(path), "sidecar", `not valid JSON: ${(error as Error).message}`, "Fix the JSON."));
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    findings.push(fail(rel(path), "sidecar", "expected a JSON object", "Wrap the keys in { }."));
    return null;
  }

  const sidecar: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(parsed)) {
    const rule = SIDECAR_KEYS[key as keyof Sidecar];
    if (rule === undefined) {
      findings.push(
        warn(
          rel(path),
          "sidecar",
          `unknown key "${key}" ignored`,
          `Known keys: ${Object.keys(SIDECAR_KEYS).join(", ")}.`,
        ),
      );
      continue;
    }
    const ok =
      rule === "number"
        ? typeof value === "number" && Number.isFinite(value)
        : rule === "boolean"
          ? typeof value === "boolean"
          : typeof value === "string" && rule.includes(value);
    if (!ok) {
      findings.push(
        fail(
          rel(path),
          "sidecar",
          `"${key}" has the wrong type: ${JSON.stringify(value)}`,
          `Expected ${Array.isArray(rule) ? rule.map((r) => JSON.stringify(r)).join(" or ") : `a ${rule}`}.`,
        ),
      );
      return null;
    }
    sidecar[key] = value;
  }
  return { sidecar: sidecar as Sidecar, bytes };
};

const parseProps = (path: string, band: number, findings: Finding[]): PropPlacement[] | null => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    findings.push(fail(rel(path), "props.json", `not valid JSON: ${(error as Error).message}`, "Fix the JSON."));
    return null;
  }
  if (!Array.isArray(parsed)) {
    findings.push(fail(rel(path), "props.json", "expected an array of placements", "See amendment 3 section 1."));
    return null;
  }
  const placements: PropPlacement[] = [];
  for (const [index, entry] of parsed.entries()) {
    const where = `entry ${index}`;
    const e = entry as Record<string, unknown>;
    if (
      typeof e !== "object" ||
      e === null ||
      typeof e.file !== "string" ||
      typeof e.metres !== "number" ||
      typeof e.x !== "number"
    ) {
      findings.push(
        fail(rel(path), "props.json", `${where} needs "file", "metres" and "x"`, 'e.g. { "file": "prop_cabin.png", "metres": 1720, "x": 240 }'),
      );
      return null;
    }
    const low = band * 500;
    if (e.metres < low || e.metres >= low + 500) {
      findings.push(
        warn(
          rel(path),
          "props.json",
          `${where}: ${e.metres} m is outside this band (${low}-${low + 500} m)`,
          "Check the altitude; a prop outside its band is never on screen with that band's art.",
        ),
      );
    }
    placements.push({
      file: e.file,
      metres: e.metres,
      x: e.x,
      ...(typeof e.parallax === "number" ? { parallax: e.parallax } : {}),
    });
  }
  return placements;
};

/**
 * Collects the images in one folder against the names that folder allows,
 * pairing each with its sidecar. Two sources for the same asset (far.png and
 * far.jpg) is an error: picking one would be a guess.
 */
const collect = (
  dir: string,
  classify: (stem: string) => Asset | null,
  files: RawFile[],
  findings: Finding[],
  extraAllowed: (name: string) => boolean = () => false,
): void => {
  const names = readdirSync(dir);
  const sidecars = new Map<string, string>();
  for (const name of names) {
    if (!name.endsWith(".override.json")) continue;
    // Accept both far.png.override.json (the spec's form) and far.override.json.
    const target = name.slice(0, -".override.json".length);
    sidecars.set(isImage(target) ? stem(target) : target, name);
  }

  const byStem = new Map<string, string[]>();
  for (const name of names) {
    const full = join(dir, name);
    if (IGNORED.has(name) || name.endsWith(".override.json") || extraAllowed(name)) continue;
    if (statSync(full).isDirectory()) {
      findings.push(warn(rel(full), "discovery", "unexpected folder, skipped", "Remove it or move its contents."));
      continue;
    }
    if (!isImage(name)) {
      findings.push(
        warn(rel(full), "discovery", "not an image the pipeline accepts, skipped", `Use ${INPUT_EXTENSIONS.join(", ")}.`),
      );
      continue;
    }
    const s = stem(name);
    byStem.set(s, [...(byStem.get(s) ?? []), name]);
  }

  for (const [s, candidates] of byStem) {
    const asset = classify(s);
    if (asset === null) {
      for (const name of candidates) {
        findings.push(
          warn(rel(join(dir, name)), "discovery", "name not recognised, skipped", "See amendment 3 section 1 for the file names each folder accepts."),
        );
      }
      continue;
    }
    if (candidates.length > 1) {
      findings.push(
        fail(
          rel(join(dir, s)),
          "discovery",
          `${candidates.length} sources for one asset: ${candidates.join(", ")}`,
          "Keep exactly one; the pipeline will not guess which is meant.",
        ),
      );
      continue;
    }
    const name = candidates[0] as string;
    const sidecarName = sidecars.get(s);
    sidecars.delete(s);
    let sidecar: Sidecar = {};
    let sidecarBytes: Buffer | null = null;
    if (sidecarName !== undefined) {
      const parsed = parseSidecar(join(dir, sidecarName), findings);
      if (parsed === null) continue;
      sidecar = parsed.sidecar;
      sidecarBytes = parsed.bytes;
    }
    const path = join(dir, name);
    files.push({ path, id: rel(path), asset, sidecar, sidecarBytes });
  }

  for (const orphan of sidecars.values()) {
    findings.push(warn(rel(join(dir, orphan)), "discovery", "sidecar with no matching image, ignored", "Check the file name it overrides."));
  }
};

export const discover = (): Discovery => {
  const files: RawFile[] = [];
  const findings: Finding[] = [];
  const props = new Map<number, PropPlacement[]>();

  if (!existsSync(RAW)) return { files, props, findings };

  for (const entry of readdirSync(RAW)) {
    const full = join(RAW, entry);
    if (IGNORED.has(entry)) continue;
    if (!statSync(full).isDirectory()) {
      findings.push(warn(rel(full), "discovery", "loose file at the top of assets/raw, skipped", "Move it into a band, platforms, player or ui folder."));
      continue;
    }

    const bandMatch = /^b(\d\d)$/.exec(entry);
    if (bandMatch) {
      const number = Number(bandMatch[1]);
      if (number < 1 || number > 11) {
        findings.push(warn(rel(full), "discovery", `there is no band ${number}`, "Bands are b01 to b11."));
        continue;
      }
      const band = number - 1;
      collect(
        full,
        (s) => {
          if ((LAYERS as readonly string[]).includes(s)) return { kind: "layer", band, layer: s as Layer };
          if (/^prop_[a-z0-9_-]+$/i.test(s)) return { kind: "prop", band, name: s };
          return null;
        },
        files,
        findings,
        (name) => name === "props.json",
      );
      const propsPath = join(full, "props.json");
      if (existsSync(propsPath)) {
        const placements = parseProps(propsPath, band, findings);
        if (placements !== null) props.set(band, placements);
      }
      continue;
    }

    if (/^b\d+$/.test(entry)) {
      findings.push(warn(rel(full), "discovery", "band folders are always two digits", `Rename to b${entry.slice(1).padStart(2, "0")}.`));
      continue;
    }

    if (entry === "platforms") {
      for (const set of readdirSync(full)) {
        const setDir = join(full, set);
        if (IGNORED.has(set)) continue;
        if (!(PLATFORM_SETS as readonly string[]).includes(set) || !statSync(setDir).isDirectory()) {
          findings.push(warn(rel(setDir), "discovery", "not a platform set, skipped", `Sets are ${PLATFORM_SETS.join(", ")}.`));
          continue;
        }
        collect(
          setDir,
          (s) =>
            (PLATFORM_KINDS as readonly string[]).includes(s)
              ? { kind: "platform", set: set as PlatformSet, sprite: s as PlatformKind }
              : null,
          files,
          findings,
        );
      }
      continue;
    }

    if (entry === "player") {
      // One folder per character, each holding that character's poses. The
      // folder name is the character's id, so adding a character is adding a
      // folder: no code, no list to keep in step.
      for (const character of readdirSync(full)) {
        const characterDir = join(full, character);
        if (IGNORED.has(character)) continue;
        if (!statSync(characterDir).isDirectory()) {
          findings.push(
            warn(
              rel(characterDir),
              "discovery",
              "loose file in assets/raw/player, skipped",
              "Each character has its own folder now: move it to assets/raw/player/<character>/<pose>.png.",
            ),
          );
          continue;
        }
        if (!CHARACTER_ID.test(character)) {
          findings.push(
            warn(
              rel(characterDir),
              "discovery",
              `"${character}" is not a usable character id, skipped`,
              "Use lower-case letters, digits and underscores, e.g. ninja_frog.",
            ),
          );
          continue;
        }
        // Collected aside, because a character with no neutral pose cannot be
        // drawn at all: the renderer falls back to neutral for any pose a
        // character does not supply. Listing it would offer the player a
        // character that renders as nothing, so none of its files are taken.
        const poses: RawFile[] = [];
        collect(
          characterDir,
          (s) =>
            (PLAYER_POSES as readonly string[]).includes(s)
              ? { kind: "player", character, pose: s as PlayerPose }
              : null,
          poses,
          findings,
        );
        if (poses.some((f) => (f.asset as { pose: PlayerPose }).pose === "neutral")) {
          files.push(...poses);
        } else {
          findings.push(
            fail(
              rel(characterDir),
              "character",
              poses.length === 0 ? "no poses at all" : `only ${poses.map((f) => (f.asset as { pose: string }).pose).join(", ")}, no neutral`,
              "Every character needs neutral.png; the other poses are optional. Nothing in this folder is used until it has one.",
            ),
          );
        }
      }
      continue;
    }

    if (entry === "enemies") {
      // One folder per enemy. Unlike a character, an enemy needs no
      // particular frame: with none at all it is drawn procedurally, so a
      // half-delivered enemy is still better than nothing.
      for (const enemy of readdirSync(full)) {
        const enemyDir = join(full, enemy);
        if (IGNORED.has(enemy)) continue;
        if (!statSync(enemyDir).isDirectory()) {
          findings.push(
            warn(
              rel(enemyDir),
              "discovery",
              "loose file in assets/raw/enemies, skipped",
              "Each enemy has its own folder: assets/raw/enemies/<enemy>/<frame>.png.",
            ),
          );
          continue;
        }
        const frames = ENEMY_FRAMES[enemy];
        if (frames === undefined) {
          findings.push(
            warn(
              rel(enemyDir),
              "discovery",
              `"${enemy}" is not an enemy, skipped`,
              `Expected one of ${ENEMY_IDS.join(", ")}.`,
            ),
          );
          continue;
        }
        collect(
          enemyDir,
          (stem) => {
            const resolved = enemyFrameFor(enemy, stem);
            if (resolved === null) return null;
            if (resolved.alias !== undefined) {
              findings.push(
                info(
                  rel(join(enemyDir, `${stem}.png`)),
                  "frame alias",
                  `"${resolved.alias}" taken as "${resolved.frame}"`,
                ),
              );
            }
            return { kind: "enemy", enemy, frame: resolved.frame };
          },
          files,
          findings,
        );
      }
      continue;
    }

    if (entry === "powerups") {
      // One folder per pickup. Like an enemy and unlike a character, a pickup
      // needs no particular frame: with none at all it is drawn procedurally.
      for (const powerup of readdirSync(full)) {
        const powerupDir = join(full, powerup);
        if (IGNORED.has(powerup)) continue;
        if (!statSync(powerupDir).isDirectory()) {
          findings.push(
            warn(
              rel(powerupDir),
              "discovery",
              "loose file in assets/raw/powerups, skipped",
              "Each power-up has its own folder: assets/raw/powerups/<powerup>/<frame>.png.",
            ),
          );
          continue;
        }
        const frames = POWERUP_FRAMES[powerup];
        if (frames === undefined) {
          findings.push(
            warn(
              rel(powerupDir),
              "discovery",
              `"${powerup}" is not a power-up, skipped`,
              `Expected one of ${POWERUP_IDS.join(", ")}.`,
            ),
          );
          continue;
        }
        collect(
          powerupDir,
          (stem) => (frames.includes(stem) ? { kind: "powerup", powerup, frame: stem } : null),
          files,
          findings,
        );
      }
      continue;
    }

    if (entry === "weapons") {
      // One folder per weapon. Like an enemy and unlike a character, a weapon
      // needs no particular frame: with none at all it is drawn procedurally,
      // so a half-delivered weapon is still better than nothing.
      for (const weapon of readdirSync(full)) {
        const weaponDir = join(full, weapon);
        if (IGNORED.has(weapon)) continue;
        if (!statSync(weaponDir).isDirectory()) {
          findings.push(
            warn(
              rel(weaponDir),
              "discovery",
              "loose file in assets/raw/weapons, skipped",
              "Each weapon has its own folder: assets/raw/weapons/<weapon>/<frame>.png.",
            ),
          );
          continue;
        }
        const frames = WEAPON_FRAMES[weapon];
        if (frames === undefined) {
          findings.push(
            warn(
              rel(weaponDir),
              "discovery",
              `"${weapon}" is not a weapon, skipped`,
              `Expected one of ${WEAPON_IDS.join(", ")}.`,
            ),
          );
          continue;
        }
        collect(
          weaponDir,
          (stem) => (frames.includes(stem) ? { kind: "weapon", weapon, frame: stem } : null),
          files,
          findings,
        );
      }
      continue;
    }

    if (entry === "ui") {
      collect(full, (s) => (s === "crown" ? { kind: "crown" } : null), files, findings);
      continue;
    }

    // Sounds are not images and go nowhere near the image machinery: they are
    // read, reported and copied by `sounds.ts` (Phase 3G, decision D). Named
    // here so that a folder the pipeline does handle is not reported as one
    // it does not.
    if (entry === "sounds") continue;

    findings.push(warn(rel(full), "discovery", "unknown folder, skipped", "Expected b01-b11, platforms, player, enemies, weapons, powerups, sounds or ui."));
  }

  // props.json is required if any prop images exist, and must name only real files.
  const propBands = new Set(files.filter((f) => f.asset.kind === "prop").map((f) => (f.asset as { band: number }).band));
  for (const band of propBands) {
    if (!props.has(band)) {
      const dir = rel(join(RAW, `b${String(band + 1).padStart(2, "0")}`));
      findings.push(
        fail(dir, "props.json", "prop images exist but there is no props.json", "Add props.json giving each prop's metres and x; the pipeline cannot know where a prop belongs."),
      );
    }
  }
  for (const [band, placements] of props) {
    for (const placement of placements) {
      const found = files.some(
        (f) => f.asset.kind === "prop" && f.asset.band === band && basename(f.path) === placement.file,
      );
      if (!found) {
        const dir = rel(join(RAW, `b${String(band + 1).padStart(2, "0")}`));
        findings.push(fail(`${dir}/props.json`, "props.json", `names ${placement.file}, which is not in the folder`, "Fix the file name or add the image."));
      }
    }
  }

  files.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { files, props, findings };
};

/** Resolves the key tolerances a file should use, sidecar first. */
export const tolerances = (sidecar: Sidecar): { inner?: number; outer?: number } => {
  const inner = sidecar.innerTolerance ?? sidecar.keyTolerance;
  const outer = sidecar.outerTolerance ?? (sidecar.keyTolerance !== undefined ? sidecar.keyTolerance + 50 : undefined);
  return { ...(inner !== undefined ? { inner } : {}), ...(outer !== undefined ? { outer } : {}) };
};
