/**
 * The illustrated layer renderer (amendment 2 sections 1, 3 and 7).
 *
 * Parallax is vertical only: the camera moves in y and never follows the
 * player's x, so there is no horizontal parallax anywhere in this game.
 *
 * Nothing here reads or writes SimState, and nothing here touches the
 * simulation's PRNG. It is handed a camera position and an altitude and draws.
 */
import { BAND_METRES, PX_PER_METRE, WORLD_H, WORLD_W } from "@cosmic-jump/core";
import { highestKnownBand, isSummitBand } from "../theme.js";
import { AssetStore, type BandScene } from "./assets.js";
import type { LayerId } from "./manifest.js";

/** Amendment section 7: crossfade across 300 world px centred on the boundary. */
export const CROSSFADE_PX = 300;
/** Section 3: framing columns may not exceed this opacity. */
export const MAX_FORE_OPACITY = 0.85;

const BAND_PX = BAND_METRES * PX_PER_METRE;
const BEHIND: LayerId[] = ["sky", "far", "mid", "near"];

const clamp01 = (value: number): number => (value < 0 ? 0 : value > 1 ? 1 : value);
const mod = (value: number, span: number): number => ((value % span) + span) % span;

/**
 * Where the first copy of a tile starts on screen. A layer's draw offset is
 * cameraY x parallaxFactor, wrapped into the tile height, so the layer repeats
 * for ever without the camera ever leaving it.
 */
export const tileOffset = (worldTop: number, parallax: number, tileHeight: number): number =>
  mod(-worldTop * parallax, tileHeight) - tileHeight;

/**
 * A prop sits on its layer's plane: level with the middle of the screen exactly
 * when the camera is level with its declared altitude, and drifting at that
 * layer's parallax either side of it.
 */
export const propScreenY = (
  propMetres: number,
  worldTop: number,
  parallax: number,
  propHeight: number,
): number => {
  const propWorld = -propMetres * PX_PER_METRE;
  const cameraCentre = worldTop + WORLD_H / 2;
  return (propWorld - cameraCentre) * parallax + WORLD_H / 2 - propHeight;
};

export interface SceneQuality {
  /** Ladder rung 3: the framing layer is the first art to go. */
  dropFore: boolean;
  /** Rung 4. */
  dropNear: boolean;
  /** Rung 5: flat colour bands, no art at all. */
  flatOnly: boolean;
}

export class SceneRenderer {
  readonly assets = new AssetStore();
  readonly quality: SceneQuality = { dropFore: false, dropNear: false, flatOnly: false };

  /**
   * How present a band is at a given altitude: full inside the band, ramping
   * across 300 px at each boundary. Band 0 has no lower neighbour and the
   * summit has no upper one, so neither fades in from nothing.
   */
  bandAlpha(band: number, metres: number): number {
    const px = metres * PX_PER_METRE;
    const half = CROSSFADE_PX / 2;
    const rising = band === 0 ? 1 : clamp01((px - (band * BAND_PX - half)) / CROSSFADE_PX);
    const falling =
      isSummitBand(band) ? 1 : 1 - clamp01((px - ((band + 1) * BAND_PX - half)) / CROSSFADE_PX);
    return Math.min(rising, falling);
  }

  /** The bands with any presence at this altitude, lowest first. */
  private visibleBands(metres: number): { band: number; alpha: number }[] {
    // Clamped to what the client has been told about rather than to a band
    // count, which it does not have (amendment 4.2.2).
    const top = highestKnownBand();
    const centre = Math.max(0, Math.min(top < 0 ? 0 : top, Math.floor(metres / BAND_METRES)));
    const out: { band: number; alpha: number }[] = [];
    for (const band of [centre - 1, centre, centre + 1]) {
      if (band < 0 || band > top) continue;
      const alpha = this.bandAlpha(band, metres);
      if (alpha > 0.001) out.push({ band, alpha });
    }
    return out;
  }

  /** Called once per frame from the render loop; never does more than one unit of work. */
  pump(metres: number): void {
    this.assets.update(metres);
    for (const { band } of this.visibleBands(metres)) this.assets.request(band);
    this.assets.pump();
  }

  private drawTiled(
    ctx: CanvasRenderingContext2D,
    scene: BandScene,
    id: LayerId,
    worldTop: number,
    alpha: number,
  ): void {
    const layer = scene.layers.get(id);
    if (!layer) return;
    if (id === "near" && this.quality.dropNear) return;

    const opacity = id === "fore" ? Math.min(layer.spec.opacity, MAX_FORE_OPACITY) : layer.spec.opacity;
    ctx.globalAlpha = alpha * opacity;

    if (!layer.spec.tile) {
      // The sky does not tile; it is stretched to cover the viewport.
      ctx.drawImage(layer.image, 0, 0, WORLD_W, WORLD_H);
      ctx.globalAlpha = 1;
      return;
    }

    const height = layer.worldTileHeight;
    if (height <= 0) return;
    // Every layer's offset is cameraY x parallaxFactor, wrapped into its tile.
    let y = tileOffset(worldTop, layer.spec.parallax, height);
    while (y < WORLD_H) {
      ctx.drawImage(layer.image, 0, y, WORLD_W, height);
      y += height;
    }
    ctx.globalAlpha = 1;
  }

  private drawProps(
    ctx: CanvasRenderingContext2D,
    scene: BandScene,
    worldTop: number,
    alpha: number,
  ): void {
    const mid = scene.layers.get("mid");
    const parallax = mid ? mid.spec.parallax : 0.4;

    for (const prop of scene.props) {
      const y = propScreenY(prop.spec.metres, worldTop, parallax, prop.worldHeight);
      if (y > WORLD_H + 64 || y + prop.worldHeight < -64) continue;
      ctx.globalAlpha = alpha;
      ctx.drawImage(prop.image, prop.spec.x, y, prop.worldWidth, prop.worldHeight);
    }
    ctx.globalAlpha = 1;
  }

  /** Sky through near, plus props. Drawn before the platforms. */
  drawBehind(ctx: CanvasRenderingContext2D, worldTop: number, metres: number): void {
    const bands = this.visibleBands(metres);
    if (bands.length === 0) return;

    // The lowest visible band fills the viewport opaquely, so a crossfade never
    // leaves the previous frame showing through.
    const first = this.assets.scene(bands[0]!.band);
    ctx.globalAlpha = 1;
    ctx.fillStyle = (first ?? this.assets.scene(bands[0]!.band))?.manifest.fallbackBase ?? "#000000";
    ctx.fillRect(0, 0, WORLD_W, WORLD_H);

    for (const [index, entry] of bands.entries()) {
      const scene = this.assets.scene(entry.band);
      if (!scene) continue;

      if (index > 0) {
        // The incoming band's flat colour stands in for art that has not
        // arrived, so it is painted only to the extent the art is missing.
        // Painting it at full crossfade strength regardless put a wash over
        // the outgoing band and erased it within a metre of the boundary,
        // which is what made a 30 m crossfade read as a hard cut.
        const wash = entry.alpha * (1 - scene.fade);
        if (wash > 0.001) {
          ctx.globalAlpha = wash;
          ctx.fillStyle = scene.manifest.fallbackBase;
          ctx.fillRect(0, 0, WORLD_W, WORLD_H);
          ctx.globalAlpha = 1;
        }
      }
      if (this.quality.flatOnly) continue;

      // Art fades in when it arrives; until then the flat band stands in.
      const alpha = entry.alpha * scene.fade;
      if (alpha <= 0.001) continue;
      for (const id of BEHIND) this.drawTiled(ctx, scene, id, worldTop, alpha);
      this.drawProps(ctx, scene, worldTop, alpha);
    }
    ctx.globalAlpha = 1;
  }

  /** The framing layer, drawn over the player. */
  drawFore(ctx: CanvasRenderingContext2D, worldTop: number, metres: number): void {
    if (this.quality.flatOnly || this.quality.dropFore) return;
    for (const entry of this.visibleBands(metres)) {
      const scene = this.assets.scene(entry.band);
      if (!scene) continue;
      this.drawTiled(ctx, scene, "fore", worldTop, entry.alpha * scene.fade);
    }
  }

  /**
   * The image a band's sky is drawn from, or null while it is still arriving.
   *
   * For the desktop side panels, which fill the margins with the band the
   * climber is in (the desktop panels brief, item 1). It hands back **a layer
   * this renderer is already drawing** - no second fetch, no second decode,
   * and nothing new in the bundle. `far`, `mid` and `near` are retired and are
   * deliberately not offered here; the sky is the whole of the fill.
   */
  skyArt(band: number): CanvasImageSource | null {
    const scene = this.assets.scene(band);
    if (!scene || scene.fade <= 0) return null;
    return scene.layers.get("sky")?.image ?? null;
  }

  /** For the debug overlay. */
  report(): { bands: number[]; bytes: number; pending: number } {
    return {
      bands: this.assets.residentBands,
      bytes: this.assets.residentBytes,
      pending: this.assets.pending,
    };
  }
}
