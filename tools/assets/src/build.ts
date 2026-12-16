/**
 * `pnpm assets:build` (amendment 3 section 9).
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { LayerId } from "../../../packages/client/src/scene/manifest.js";
import { BAND_TABLE, PLATFORM_SETS, type PlatformSet } from "./bands.js";
import { type Entry, type State, cacheKey, loadState, saveState, sha256, stillValid } from "./cache.js";
import { type Discovery, type RawFile, discover } from "./discover.js";
import { FileFailure, type Finding, fail, pass } from "./findings.js";
import { encodePng } from "./image.js";
import { processLayer } from "./layers.js";
import {
  type LayerResult,
  type PropResult,
  buildBandManifest,
  buildCharacterManifest,
  buildSetManifest,
  buildEnemyManifest,
  buildPowerupManifest,
  buildWeaponManifest,
  characterManifestPath,
  enemyManifestPath,
  powerupManifestPath,
  weaponManifestPath,
  checkBandOnDisk,
  manifestPath,
  serialise,
  setManifestPath,
  validateBandManifest,
} from "./manifests.js";
import type { Processed } from "./output.js";
import { BASE, REPORT, rel } from "./paths.js";
import { buildSounds, discoverSounds, soundsOnDisk } from "./sounds.js";
import {
  processChunks,
  processCrown,
  processEnemy,
  processPowerup,
  processWeapon,
  processPlatform,
  processPlayer,
  processProp,
  processSpring,
} from "./sprites.js";

export interface BuildOptions {
  /** Zero-based band indices to process. Empty with no other filter means everything. */
  readonly bands: number[];
  readonly sets: PlatformSet[];
  readonly player: boolean;
  readonly fixMargins: boolean;
}

export interface RunResult {
  readonly state: State;
  readonly discovery: Discovery;
  /** Findings from this run's scope only: these decide the exit code. */
  readonly scoped: Finding[];
  /** On-disk checks for every band with processed art, for the report. */
  readonly disk: Finding[];
  readonly processed: string[];
  readonly skipped: string[];
}

const everything = (options: BuildOptions): boolean =>
  options.bands.length === 0 && options.sets.length === 0 && !options.player;

export const inScope = (file: RawFile, options: BuildOptions): boolean => {
  if (everything(options)) return true;
  const a = file.asset;
  if ((a.kind === "layer" || a.kind === "prop") && options.bands.includes(a.band)) return true;
  if (a.kind === "platform" && options.sets.includes(a.set)) return true;
  if ((a.kind === "player" || a.kind === "crown" || a.kind === "enemy") && options.player) return true;
  return false;
};

/** Static platforms first: chunks are scaled to match them. */
const rank = (file: RawFile): number => {
  const a = file.asset;
  if (a.kind === "layer") return 0;
  if (a.kind === "prop") return 1;
  if (a.kind === "platform") return a.sprite === "static" ? 2 : a.sprite === "chunks" ? 4 : 3;
  // A character's neutral pose first: every other pose of that character is
  // scaled by the factor that fits it (Phase 3A).
  if (a.kind === "player") return a.pose === "neutral" ? 5 : 6;
  if (a.kind === "enemy") return 7;
  if (a.kind === "weapon") return 8;
  if (a.kind === "powerup") return 9;
  return 10;
};

const neutralEntry = (state: State, character: string): Entry | undefined =>
  Object.values(state.entries).find(
    (e) => e.asset.kind === "player" && e.asset.character === character && e.asset.pose === "neutral" && !e.failed,
  );

const staticEntry = (state: State, set: PlatformSet): Entry | undefined =>
  Object.values(state.entries).find((e) => e.asset.kind === "platform" && e.asset.set === set && e.asset.sprite === "static" && !e.failed);

const run = async (file: RawFile, options: BuildOptions, state: State): Promise<Processed> => {
  const a = file.asset;
  switch (a.kind) {
    case "layer":
      return processLayer(file, a.layer, a.band, { fixMargins: options.fixMargins });
    case "prop":
      return processProp(file, a.band);
    case "platform":
      if (a.sprite === "spring") return processSpring(file, a.set);
      if (a.sprite === "chunks") return processChunks(file, a.set, staticEntry(state, a.set)?.meta.scale as number | undefined);
      return processPlatform(file, a.set, a.sprite);
    case "player":
      return processPlayer(
        file,
        a.character,
        a.pose,
        a.pose === "neutral" ? undefined : (neutralEntry(state, a.character)?.meta.scale as number | undefined),
      );
    case "enemy":
      return processEnemy(file, a.enemy, a.frame);
    case "weapon":
      return processWeapon(file, a.weapon, a.frame);
    case "powerup":
      return processPowerup(file, a.powerup, a.frame);
    case "crown":
      return processCrown(file);
  }
};

const writeIfChanged = (path: string, bytes: Buffer): void => {
  if (existsSync(path) && readFileSync(path).equals(bytes)) return;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, bytes);
};

export const build = async (options: BuildOptions): Promise<RunResult> => {
  const discovery = discover();
  const state = loadState();
  const scoped: Finding[] = [...discovery.findings];
  const processed: string[] = [];
  const skipped: string[] = [];

  const files = discovery.files.filter((f) => inScope(f, options)).sort((a, b) => rank(a) - rank(b) || (a.id < b.id ? -1 : 1));

  // Raw immutability: hashed before, hashed after, compared.
  const rawBefore = new Map(files.map((f) => [f.id, sha256(readFileSync(f.path))]));

  // Forget entries whose raw file has gone, within scope.
  const present = new Set(discovery.files.map((f) => f.id));
  for (const [id, entry] of Object.entries(state.entries)) {
    const pseudo = { id, path: "", asset: entry.asset, sidecar: {}, sidecarBytes: null } as RawFile;
    if (!present.has(id) && inScope(pseudo, options)) delete state.entries[id];
  }

  for (const file of files) {
    const a = file.asset;

    // Deliberately left out of the game. The raw file stays; anything it wrote
    // on an earlier run goes, so the manifest and the shipped folder agree.
    if (file.sidecar.skip === true) {
      const previous = state.entries[file.id];
      const removed: string[] = [];
      for (const path of Object.keys(previous?.outputs ?? {})) {
        const full = join(BASE, path);
        if (!existsSync(full)) continue;
        rmSync(full);
        removed.push(path);
      }
      delete state.entries[file.id];
      scoped.push(
        pass(
          file.id,
          "skipped",
          removed.length ? `left out of the game; removed ${removed.join(", ")}` : "left out of the game",
        ),
      );
      continue;
    }

    const extra: string[] = [];
    if (a.kind === "layer") extra.push(`fixMargins=${options.fixMargins}`);
    if (a.kind === "platform" && a.sprite === "chunks") extra.push(staticEntry(state, a.set)?.key ?? "no-static");
    // A pose is scaled by its character's neutral pose, so it has to rebuild
    // when the neutral one does.
    if (a.kind === "player" && a.pose !== "neutral") extra.push(neutralEntry(state, a.character)?.key ?? "no-neutral");
    const key = cacheKey([readFileSync(file.path), file.sidecarBytes, ...extra]);

    const cached = state.entries[file.id];
    if (stillValid(cached, key)) {
      skipped.push(file.id);
      scoped.push(...cached.findings);
      continue;
    }

    let entry: Entry;
    try {
      const result = await run(file, options, state);
      const outputs: Record<string, string> = {};
      for (const output of result.outputs) {
        writeIfChanged(output.path, output.bytes);
        outputs[rel(output.path)] = sha256(output.bytes);
      }
      const overlays: string[] = [];
      for (const overlay of result.overlays) {
        writeIfChanged(join(REPORT, "overlays", overlay.name), await encodePng(overlay.image));
        overlays.push(overlay.name);
      }
      entry = { key, asset: file.asset, outputs, overlays, findings: result.findings, applied: result.applied, meta: result.meta, failed: false };
    } catch (error) {
      const finding =
        error instanceof FileFailure
          ? error.finding
          : fail(file.id, "processing", (error as Error).message, "Unexpected error; check the file opens in an image viewer.");
      entry = { key, asset: file.asset, outputs: {}, overlays: [], findings: [finding], applied: [], meta: {}, failed: true };
    }
    state.entries[file.id] = entry;
    processed.push(file.id);
    scoped.push(...entry.findings);
  }

  for (const file of files) {
    if (sha256(readFileSync(file.path)) !== rawBefore.get(file.id)) {
      scoped.push(fail(file.id, "raw immutability", "the raw file changed during the run", "Nothing may write to assets/raw. A pipeline bug: report it."));
    }
  }

  // --- Band manifests, for bands this run touched. ---
  const touchedBands = new Set<number>();
  for (const file of files) if (file.asset.kind === "layer" || file.asset.kind === "prop") touchedBands.add(file.asset.band);
  for (const band of options.bands) touchedBands.add(band);

  for (const band of [...touchedBands].sort((x, y) => x - y)) {
    const entries = Object.values(state.entries).filter(
      (e) => !e.failed && (e.asset.kind === "layer" || e.asset.kind === "prop") && e.asset.band === band,
    );
    if (entries.length === 0) continue;
    const layers: LayerResult[] = entries
      .filter((e) => e.asset.kind === "layer")
      .map((e) => ({ layer: e.meta.layer as LayerId, src: e.meta.src as string, width: e.meta.width as number, height: e.meta.height as number }));
    const props: PropResult[] = entries
      .filter((e) => e.asset.kind === "prop")
      .map((e) => ({ raw: e.meta.raw as string, src: e.meta.src as string, width: e.meta.width as number, height: e.meta.height as number }));
    const manifest = buildBandManifest(band, layers, props, discovery.props.get(band) ?? [], scoped);
    const where = rel(manifestPath(band));
    const verdict = validateBandManifest(manifest, where);
    scoped.push(verdict);
    if (verdict.level !== "FAIL") writeIfChanged(manifestPath(band), serialise(manifest));
  }

  // --- Platform set manifests. ---
  const touchedSets = new Set<PlatformSet>();
  for (const file of files) if (file.asset.kind === "platform") touchedSets.add(file.asset.set);
  for (const set of options.sets) touchedSets.add(set);
  for (const set of PLATFORM_SETS.filter((s) => touchedSets.has(s))) {
    const sprites: Record<string, string> = {};
    for (const e of Object.values(state.entries)) {
      if (e.failed || e.asset.kind !== "platform" || e.asset.set !== set) continue;
      sprites[e.asset.sprite] = e.meta.src as string;
      if (e.asset.sprite === "chunks") sprites.chunkFrames = `platforms/${set}/chunks.json`;
    }
    if (Object.keys(sprites).length === 0) continue;
    const ordered: Record<string, string> = {};
    for (const k of Object.keys(sprites).sort()) ordered[k] = sprites[k] as string;
    writeIfChanged(setManifestPath(set), serialise(buildSetManifest(set, ordered)));
  }

  // --- The character list the selection screen reads. ---
  // Written from every character the cache knows about, not only the ones this
  // run touched: a --player run must not drop characters it did not look at,
  // and nor must a --band run leave the list behind.
  {
    const byCharacter = new Map<string, Record<string, string>>();
    // The topmost solid row of a character's art, over every pose it has
    // (Phase 3D, decision I). `processPlayer` already measures it per pose as
    // `body.y0`; the minimum over the poses is the one the Halo has to clear,
    // because the halo may not jump about while the character is the same.
    const artTop = new Map<string, number>();
    for (const e of Object.values(state.entries)) {
      if (e.failed || e.asset.kind !== "player") continue;
      const poses = byCharacter.get(e.asset.character) ?? {};
      poses[e.asset.pose] = e.meta.src as string;
      byCharacter.set(e.asset.character, poses);
      const top = (e.meta.body as { y0?: unknown } | undefined)?.y0;
      if (typeof top === "number") {
        const lowest = artTop.get(e.asset.character);
        artTop.set(e.asset.character, lowest === undefined ? top : Math.min(lowest, top));
      }
    }
    if (byCharacter.size > 0) {
      const characters = [...byCharacter].map(([id, poses]) => {
        const top = artTop.get(id);
        return { id, poses, ...(top !== undefined ? { artTop: top } : {}) };
      });
      writeIfChanged(characterManifestPath(), serialise(buildCharacterManifest(characters)));
    }
  }

  // --- The enemy frames that exist. ---
  // Always written, even empty: an absent manifest and an empty one mean the
  // same thing to the client - draw everything procedurally - and writing it
  // keeps the folder from looking like a mistake.
  {
    const byEnemy = new Map<string, Record<string, string>>();
    for (const e of Object.values(state.entries)) {
      if (e.failed || e.asset.kind !== "enemy") continue;
      const frames = byEnemy.get(e.asset.enemy) ?? {};
      frames[e.asset.frame] = e.meta.src as string;
      byEnemy.set(e.asset.enemy, frames);
    }
    const enemies = [...byEnemy].map(([id, frames]) => ({ id, frames }));
    writeIfChanged(enemyManifestPath(), serialise(buildEnemyManifest(enemies)));
  }

  // --- The weapon frames that exist (Phase 3B). Same rule, same reason. ---
  {
    const byWeapon = new Map<string, Record<string, string>>();
    for (const e of Object.values(state.entries)) {
      if (e.failed || e.asset.kind !== "weapon") continue;
      const frames = byWeapon.get(e.asset.weapon) ?? {};
      frames[e.asset.frame] = e.meta.src as string;
      byWeapon.set(e.asset.weapon, frames);
    }
    const weapons = [...byWeapon].map(([id, frames]) => ({ id, frames }));
    writeIfChanged(weaponManifestPath(), serialise(buildWeaponManifest(weapons)));
  }

  // --- The power-up frames that exist (Phase 3C). Same rule again. ---
  {
    const byPowerup = new Map<string, Record<string, string>>();
    for (const e of Object.values(state.entries)) {
      if (e.failed || e.asset.kind !== "powerup") continue;
      const frames = byPowerup.get(e.asset.powerup) ?? {};
      frames[e.asset.frame] = e.meta.src as string;
      byPowerup.set(e.asset.powerup, frames);
    }
    const powerups = [...byPowerup].map(([id, frames]) => ({ id, frames }));
    writeIfChanged(powerupManifestPath(), serialise(buildPowerupManifest(powerups)));
  }

  // --- Sound files (Phase 3G, decision D). ---
  // Outside the image machinery and outside the cache: a sound is copied, and
  // the only question asked of it is whether its name is one of the ids. The
  // manifest is written whether or not anything was delivered, because an
  // empty one and an absent one mean the same thing - every sound is
  // generated in code - and writing it keeps the folder honest.
  {
    const sounds = discoverSounds();
    scoped.push(...sounds.findings);
    buildSounds(sounds.files, writeIfChanged);
  }

  // --- On-disk checks. Scope decides the exit code; the report sees every band. ---
  const disk: Finding[] = [];
  for (const entry of BAND_TABLE) {
    const has = Object.values(state.entries).some((e) => (e.asset.kind === "layer" || e.asset.kind === "prop") && e.asset.band === entry.index);
    if (!has) continue;
    const found = await checkBandOnDisk(entry.index);
    disk.push(...found);
    if (touchedBands.has(entry.index)) scoped.push(...found);
  }

  saveState(state);
  return { state, discovery, scoped, disk, processed, skipped };
};

/** `pnpm assets:check`: nothing is reprocessed; outputs on disk are re-verified against the cache. */
export const check = async (): Promise<RunResult> => {
  const discovery = discover();
  const state = loadState();
  const scoped: Finding[] = [...discovery.findings];
  const present = new Set(discovery.files.map((f) => f.id));

  for (const [id, entry] of Object.entries(state.entries)) {
    scoped.push(...entry.findings);
    if (!present.has(id)) {
      scoped.push(fail(id, "stale", "the raw file for this output is gone", "Run pnpm assets:build to refresh."));
    }
    for (const [path, digest] of Object.entries(entry.outputs)) {
      const full = join(BASE, path);
      if (!existsSync(full)) {
        scoped.push(fail(path, "output present", "missing from disk", "Run pnpm assets:build."));
      } else if (sha256(readFileSync(full)) !== digest) {
        scoped.push(fail(path, "output present", "differs from what the pipeline wrote", "Edit the raw file, not the output, then rebuild."));
      }
    }
  }
  for (const file of discovery.files) {
    if (!state.entries[file.id]) scoped.push(fail(file.id, "processed", "never processed", "Run pnpm assets:build."));
  }

  // Sounds, re-verified like everything else: the files the manifest names
  // have to be on disk, and a raw file that has gone has to be reported.
  scoped.push(...soundsOnDisk());

  const disk: Finding[] = [];
  for (const entry of BAND_TABLE) {
    if (!existsSync(manifestPath(entry.index))) continue;
    const has = Object.values(state.entries).some((e) => (e.asset.kind === "layer" || e.asset.kind === "prop") && e.asset.band === entry.index);
    if (!has) continue;
    disk.push(...(await checkBandOnDisk(entry.index)));
  }
  scoped.push(...disk);
  return { state, discovery, scoped, disk, processed: [], skipped: Object.keys(state.entries) };
};
