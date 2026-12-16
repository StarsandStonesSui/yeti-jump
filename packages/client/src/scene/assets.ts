/**
 * Loading, prefetch and eviction (amendment 2 section 6).
 *
 * The simulation never waits for art. A player crossing into an unloaded band
 * sees the flat fallback colour and the art fades in when it is ready; nothing
 * here may stall, stutter or drop a frame.
 */
import { BAND_METRES, WORLD_H, WORLD_W } from "@cosmic-jump/core";
import { highestKnownBand, identity, isKnownBand } from "../theme.js";
import {
  AUTHORING_SCALE,
  LAYER_DEFAULTS,
  LAYER_IDS,
  type BandManifest,
  type LayerId,
  type LayerSpec,
  type PropSpec,
  parseManifest,
} from "./manifest.js";
import { propIgnored } from "./ignored.js";
import { placeholderLayer, placeholderProp } from "./placeholder.js";

/** Amendment section 6: at most three bands of decoded art resident at once. */
export const MAX_RESIDENT_BANDS = 3;
/** Prefetch the next band once the player is this far through the current one. */
export const PREFETCH_FRACTION = 0.6;
/** Evict a band once the player is this far above its upper boundary, in world px. */
export const EVICT_MARGIN_PX = 600;
const FADE_STEP = 1 / 24;

export interface LoadedLayer {
  readonly spec: LayerSpec;
  readonly image: CanvasImageSource;
  /** Source pixels per world pixel. Art is authored at 2x; placeholders at 1x. */
  readonly scale: number;
  readonly worldTileHeight: number;
  readonly bytes: number;
}

export interface LoadedProp {
  readonly spec: PropSpec;
  readonly image: CanvasImageSource;
  readonly worldWidth: number;
  readonly worldHeight: number;
  readonly bytes: number;
}

export interface BandScene {
  readonly band: number;
  manifest: BandManifest;
  readonly layers: Map<LayerId, LoadedLayer>;
  readonly props: LoadedProp[];
  /** 0 while the art is still arriving, 1 once it has faded in. */
  fade: number;
  complete: boolean;
  /** Decodes still in flight. A band is not complete while any remain. */
  outstanding: number;
  bytes: number;
}

const sourceSize = (image: CanvasImageSource): { width: number; height: number } => {
  const candidate = image as { width?: number; height?: number };
  return { width: candidate.width ?? WORLD_W, height: candidate.height ?? 1 };
};

/**
 * The manifest a band gets when no art has been delivered for it yet. Its
 * look comes from what the server said about the band, which arrived with the
 * chunk that first reached it (amendment 4.2.2).
 */
export const syntheticManifest = (band: number): BandManifest => {
  const look = identity(band);
  return {
    band,
    name: look.name,
    fallbackBase: look.base,
    accent: look.accent,
    platformSet: look.platformSet,
    layers: LAYER_IDS.map((id) => ({ id, src: null, ...LAYER_DEFAULTS[id] })),
    props: [],
  };
};

export class AssetStore {
  private readonly scenes = new Map<number, BandScene>();
  private readonly queue: (() => void)[] = [];
  private readonly retried = new Set<number>();
  /** Set by tests and by the degradation ladder to skip fetching entirely. */
  placeholderOnly = false;

  constructor(private readonly base = "/scene") {}

  get residentBands(): number[] {
    return [...this.scenes.keys()].sort((a, b) => a - b);
  }

  get residentBytes(): number {
    let total = 0;
    for (const scene of this.scenes.values()) total += scene.bytes;
    return total;
  }

  get pending(): number {
    return this.queue.length;
  }

  scene(band: number): BandScene | null {
    return this.scenes.get(band) ?? null;
  }

  /** Ensures a band is loading or loaded. Cheap to call every frame. */
  request(band: number): void {
    if (band < 0 || this.scenes.has(band)) return;

    const scene: BandScene = {
      band,
      manifest: syntheticManifest(band),
      layers: new Map(),
      props: [],
      fade: 0,
      complete: false,
      outstanding: 0,
      bytes: 0,
    };
    this.scenes.set(band, scene);
    this.evictIfNeeded(band);

    if (this.placeholderOnly) {
      this.enqueueLayers(scene);
      return;
    }
    void this.loadManifest(scene);
  }

  private async loadManifest(scene: BandScene): Promise<void> {
    // The name is opaque and comes from the server with the band. A client
    // that has not been told cannot work it out, which is the point: a
    // guessable name would let anyone count the bands (amendment 4.2.2).
    const slug = identity(scene.band).scene;
    if (slug === "") {
      this.enqueueLayers(scene);
      return;
    }
    const name = `${slug}.json`;
    try {
      const response = await fetch(`${this.base}/${name}`);
      if (response.ok) {
        const parsed = parseManifest(await response.json(), name);
        // A manifest supplies layers and props. Its name and colours are
        // vestigial: the band's identity comes from the chunk that reached it
        // (amendment 4.2.2), and two sources of truth for what a band looks
        // like is one too many.
        const look = identity(scene.band);
        scene.manifest = isKnownBand(scene.band)
          ? {
              ...parsed,
              name: look.name,
              fallbackBase: look.base,
              accent: look.accent,
              platformSet: look.platformSet,
            }
          : parsed;
      }
    } catch (error) {
      // A band with no delivered art is the normal case, not an error. A
      // malformed manifest is worth saying out loud.
      if (error instanceof Error && error.name === "ManifestError") {
        console.error(`cosmic-jump: ${error.message}`);
      }
    }
    if (this.scenes.get(scene.band) === scene) this.enqueueLayers(scene);
  }

  private enqueueLayers(scene: BandScene): void {
    for (const spec of scene.manifest.layers) {
      this.queue.push(() => this.buildLayer(scene, spec));
    }
    for (const prop of scene.manifest.props) {
      // Ignored art never reaches the network: see ignored.ts.
      if (propIgnored(prop.src)) continue;
      this.queue.push(() => {
        scene.outstanding += 1;
        void this.decodeProp(scene, prop).finally(() => {
          scene.outstanding -= 1;
        });
      });
    }
    // With no declared props, stand-ins keep the prop path exercised - but only
    // on a band that is still entirely placeholder. A band with delivered art
    // and no props has had its props decided: dropping procedural shapes on top
    // of finished artwork is not a stand-in, it is vandalism.
    const placeholderBand = scene.manifest.layers.every((layer) => layer.src === null);
    if (scene.manifest.props.length === 0 && scene.manifest.layers.length > 0 && placeholderBand) {
      for (let index = 0; index < 2; index += 1) {
        if (propIgnored(`placeholder-${index}`)) continue;
        this.queue.push(() => this.buildPlaceholderProp(scene, index));
      }
    }
    // A band is complete when its queue has drained AND every decode has
    // landed. Marking it complete while a bitmap was still in flight started
    // the fade on art that had not arrived, and made "is this band loaded"
    // a question with two answers.
    const finish = (): void => {
      if (this.scenes.get(scene.band) !== scene) return;
      if (scene.outstanding > 0) {
        this.queue.push(finish);
        return;
      }
      scene.complete = true;
    };
    this.queue.push(finish);
  }

  private record(scene: BandScene, bytes: number): void {
    if (this.scenes.get(scene.band) !== scene) return;
    scene.bytes += bytes;
  }

  private buildLayer(scene: BandScene, spec: LayerSpec): void {
    if (this.scenes.get(scene.band) !== scene) return;

    if (spec.src === null) {
      const image = placeholderLayer(
        scene.manifest,
        spec,
        (spec.tile ? spec.tileHeight : WORLD_H * AUTHORING_SCALE) / AUTHORING_SCALE,
      );
      const bytes = image.width * image.height * 4;
      scene.layers.set(spec.id, {
        spec,
        image,
        scale: image.width / WORLD_W,
        worldTileHeight: image.height,
        bytes,
      });
      this.record(scene, bytes);
      return;
    }
    scene.outstanding += 1;
    void this.decode(scene, spec).finally(() => {
      scene.outstanding -= 1;
    });
  }

  /**
   * createImageBitmap, never new Image(): decoding on the main thread drops
   * frames mid-climb, which is the one thing this may not do.
   */
  private async decode(scene: BandScene, spec: LayerSpec): Promise<void> {
    try {
      const response = await fetch(`${this.base}/${spec.src}`);
      if (!response.ok) throw new Error(`http ${response.status}`);
      const bitmap = await createImageBitmap(await response.blob());
      if (this.scenes.get(scene.band) !== scene) {
        bitmap.close();
        return;
      }
      const size = sourceSize(bitmap);
      const scale = size.width / WORLD_W;
      const bytes = size.width * size.height * 4;
      scene.layers.set(spec.id, {
        spec,
        image: bitmap,
        scale,
        worldTileHeight: (spec.tile ? spec.tileHeight : size.height) / scale,
        bytes,
      });
      this.record(scene, bytes);
    } catch {
      // Render the fallback and retry once; never block, never show a spinner.
      const key = scene.band * 16 + LAYER_IDS.indexOf(spec.id);
      if (!this.retried.has(key)) {
        this.retried.add(key);
        this.queue.push(() => this.buildLayer(scene, spec));
        return;
      }
      this.queue.push(() => this.buildLayer(scene, { ...spec, src: null }));
    }
  }

  private async decodeProp(scene: BandScene, spec: PropSpec): Promise<void> {
    try {
      const response = await fetch(`${this.base}/${spec.src}`);
      if (!response.ok) throw new Error(`http ${response.status}`);
      const bitmap = await createImageBitmap(await response.blob());
      if (this.scenes.get(scene.band) !== scene) {
        bitmap.close();
        return;
      }
      const size = sourceSize(bitmap);
      const bytes = size.width * size.height * 4;
      scene.props.push({
        spec,
        image: bitmap,
        worldWidth: size.width / 2,
        worldHeight: size.height / 2,
        bytes,
      });
      this.record(scene, bytes);
    } catch {
      /* A missing prop is not worth a retry; the scene reads fine without it. */
    }
  }

  private buildPlaceholderProp(scene: BandScene, index: number): void {
    if (this.scenes.get(scene.band) !== scene) return;
    const image = placeholderProp(scene.manifest, index);
    const bytes = image.width * image.height * 4;
    scene.props.push({
      spec: {
        src: `placeholder-${index}`,
        metres: scene.band * BAND_METRES + 140 + index * 210,
        x: index === 0 ? 58 : 246,
        layer: "mid",
      },
      image,
      worldWidth: image.width,
      worldHeight: image.height,
      bytes,
    });
    this.record(scene, bytes);
  }

  private evictIfNeeded(keep: number): void {
    while (this.scenes.size > MAX_RESIDENT_BANDS) {
      const lowest = this.residentBands.find((band) => band !== keep);
      if (lowest === undefined) return;
      this.evict(lowest);
    }
  }

  evict(band: number): void {
    const scene = this.scenes.get(band);
    if (!scene) return;
    for (const layer of scene.layers.values()) (layer.image as { close?: () => void }).close?.();
    for (const prop of scene.props) (prop.image as { close?: () => void }).close?.();
    this.scenes.delete(band);
  }

  /**
   * One unit of work per frame, so building a band never lands as a single
   * long stall. Called from the render loop.
   */
  pump(): void {
    const task = this.queue.shift();
    if (task) task();
    for (const scene of this.scenes.values()) {
      if (scene.complete && scene.fade < 1) scene.fade = Math.min(1, scene.fade + FADE_STEP);
    }
  }

  /** Prefetches ahead and evicts behind, from the player's altitude in metres. */
  update(metres: number): void {
    // The ceiling is what the client has been told about, not a band count:
    // it has none (amendment 4.2.2). Prefetching the next band is therefore
    // only possible once the server has mentioned it, which it does with the
    // chunk whose rows first fall in it - comfortably before the player gets
    // there, because generation runs ahead of the camera.
    const top = highestKnownBand();
    if (top < 0) return;
    const band = Math.max(0, Math.min(top, Math.floor(metres / BAND_METRES)));
    this.request(band);

    const through = (metres - band * BAND_METRES) / BAND_METRES;
    if (through >= PREFETCH_FRACTION && band < top) this.request(band + 1);

    for (const resident of this.residentBands) {
      if (resident >= band) continue;
      const abovePx = (metres - (resident + 1) * BAND_METRES) * 10;
      if (abovePx > EVICT_MARGIN_PX) this.evict(resident);
    }
  }
}
