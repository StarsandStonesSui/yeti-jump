/**
 * Where everything lives. One file, so a path is never spelled two ways.
 *
 * Output goes where the client already reads it. Amendment 3 asks for a
 * `band.json` in each band folder, but the client loads one manifest per band
 * from `scene/` and resolves each `src` relative to it (amendment 2, and the
 * README there). Amendment 4.2.2 made those names opaque; see `sceneFolder`.
 * Writing anywhere else would validate perfectly and never be seen by the game,
 * which is the one outcome worse than failing. See DECISIONS.md.
 */
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { sceneSlug } from "@cosmic-jump/bands";

const here = dirname(fileURLToPath(import.meta.url));

/** The repository: where the pipeline's own source lives. */
export const ROOT = resolve(here, "../../..");

/**
 * Where the data lives: raw art in, processed art out. The repository, except
 * under test, where a scratch workspace stands in so a test build can never
 * write into the real client.
 */
export const BASE = process.env.COSMIC_JUMP_ASSET_WORKSPACE ? resolve(process.env.COSMIC_JUMP_ASSET_WORKSPACE) : ROOT;

export const RAW = resolve(BASE, "assets/raw");
export const PUBLIC = resolve(BASE, "packages/client/public");
export const SCENE = resolve(PUBLIC, "scene");
export const PLATFORMS_OUT = resolve(SCENE, "platforms");
export const PLAYER_OUT = resolve(PUBLIC, "player");
export const ENEMIES_OUT = resolve(PUBLIC, "enemies");
export const WEAPONS_OUT = resolve(PUBLIC, "weapons");
export const POWERUPS_OUT = resolve(PUBLIC, "powerups");
export const UI_OUT = resolve(PUBLIC, "ui");
/**
 * Delivered sound files, and the manifest naming them (Phase 3G, decision D).
 *
 * Flat, one file per sound id, because a sound has no frames, no scale and no
 * band: `public/sounds/jump.m4a` is the whole of it. The folder is usually
 * empty, and the game is not silent when it is - every sound is generated in
 * code and a file only replaces one.
 */
export const SOUNDS_OUT = resolve(PUBLIC, "sounds");
/** Unscaled, for branding. Never derived from the game sprite. */
export const PLAYER_MASTER = resolve(BASE, "assets/player/master");

export const REPORT = resolve(BASE, "artifacts/asset-report");
export const CACHE = resolve(BASE, "tools/assets/.cache/state.json");

/** RAW folder name for a zero-based band index: 0 -> "b01". Input only. */
export const bandFolder = (index: number): string => `b${String(index + 1).padStart(2, "0")}`;

/**
 * OUTPUT folder and manifest name for a band, under `public/scene`.
 *
 * Deliberately not `b01`. Sequential names under a public folder let anyone
 * count the bands by asking for the next one, and the last band is the summit
 * (amendment 4.2.2). The raw side keeps its readable numbering: nobody can
 * fetch `assets/raw`.
 */
export const sceneFolder = (index: number): string => sceneSlug(index);

/** Path relative to the workspace, forward slashes, for reports and cache keys. */
export const rel = (path: string): string =>
  path.startsWith(BASE) ? path.slice(BASE.length + 1).replace(/\\/g, "/") : path.replace(/\\/g, "/");
