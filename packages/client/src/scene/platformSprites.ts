/**
 * Platform sprites (amendment 2 section 4.5).
 *
 * A sprite's dimensions are independent of the collision box. Each declares an
 * anchor: the offset from the sprite's top-left to the collision box's
 * top-left, in world pixels. The collision box is always 62 x 12 wherever the
 * art goes.
 *
 * These placeholders deliberately overhang on all four sides - snow piled
 * above, grass and roots hanging below - because that is the condition the
 * truth line rule exists to survive.
 */
import { PLATFORM_H, PLATFORM_W, PlatformType } from "@cosmic-jump/core";
import { shade, withAlpha } from "../theme.js";

export interface PlatformSprite {
  readonly image: CanvasImageSource;
  /** Offset from the sprite's top-left to the collision box's top-left. */
  readonly anchorX: number;
  readonly anchorY: number;
  readonly width: number;
  readonly height: number;
}

/** World-unit sprite canvas: 80 x 36 around a 62 x 12 collision box. */
const SPRITE_W = 80;
const SPRITE_H = 36;
const ANCHOR_X = (SPRITE_W - PLATFORM_W) / 2; // 9
const ANCHOR_Y = 12;

export const PLATFORM_SETS = ["green", "arid", "storm", "ice"] as const;
export type PlatformSetName = (typeof PLATFORM_SETS)[number];

/** Section 11: four sets carry all eleven bands. */
export const SET_FOR_BAND: readonly PlatformSetName[] = [
  "green", // 1 Dawn Meadow
  "green", // 2 High Summer
  "arid", // 3 Dust Season
  "arid", // 4 Autumn Squall
  "storm", // 5 Thunderhead
  "green", // 6 Above the Storm
  "ice", // 7 First Frost
  "storm", // 8 Blizzard
  "ice", // 9 Stratosphere
  "ice", // 10 Aurora
  "ice", // 11 Summit
];

const SET_COLOURS: Record<PlatformSetName, { body: string; over: string; under: string }> = {
  green: { body: "#2E3A22", over: "#4C6B2F", under: "#3C5626" },
  arid: { body: "#3A2B1B", over: "#7A5A32", under: "#58412A" },
  storm: { body: "#20262C", over: "#3C4A57", under: "#2A333C" },
  ice: { body: "#1E2A32", over: "#BFE4F0", under: "#7FA8BC" },
};

const build = (set: PlatformSetName, type: PlatformType): HTMLCanvasElement => {
  const canvas = document.createElement("canvas");
  canvas.width = SPRITE_W;
  canvas.height = SPRITE_H;
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;

  const colours = SET_COLOURS[set];
  const left = ANCHOR_X;
  const top = ANCHOR_Y;

  // Overhang above: snow, moss, whatever the set is. Extends past the box.
  ctx.fillStyle = colours.over;
  ctx.globalAlpha = type === PlatformType.VANISHING ? 0.55 : 1;
  ctx.beginPath();
  ctx.moveTo(left - 6, top + 2);
  ctx.quadraticCurveTo(SPRITE_W / 2, top - 11, left + PLATFORM_W + 6, top + 2);
  ctx.lineTo(left + PLATFORM_W + 6, top + 5);
  ctx.lineTo(left - 6, top + 5);
  ctx.closePath();
  ctx.fill();

  // The body, which is not the collision box either. A solid platform is
  // drawn thicker: it is the one surface with an underside that can be hit,
  // and the extra depth is where that underside is.
  ctx.fillStyle = type === PlatformType.BREAKABLE ? "#3A2320" : colours.body;
  const depth = type === PlatformType.SOLID ? PLATFORM_H + 7 : PLATFORM_H + 3;
  ctx.fillRect(left - 4, top, PLATFORM_W + 8, depth);

  // Overhang below: grass and roots trailing past the bottom of the box.
  ctx.fillStyle = colours.under;
  for (let i = 0; i < 9; i += 1) {
    const x = left - 4 + i * ((PLATFORM_W + 8) / 9);
    const drop = 4 + ((i * 7) % 11);
    ctx.fillRect(x, top + PLATFORM_H + 2, 3, drop);
  }

  if (type === PlatformType.MOVING) {
    ctx.fillStyle = withAlpha(colours.over, 0.6);
    ctx.fillRect(left, top + PLATFORM_H + 1, PLATFORM_W, 2);
  }
  if (type === PlatformType.BREAKABLE) {
    ctx.fillStyle = shade("#E03E2F", -0.1);
    ctx.fillRect(left + 6, top + 4, PLATFORM_W - 12, 2);
  }
  if (type === PlatformType.THORNY) {
    // Spikes along the top, which is the whole of what a player needs to
    // read: landing here ends the run (4.4.2).
    ctx.fillStyle = "#E03E2F";
    for (let spike = 0; spike < 7; spike += 1) {
      const sx = left + 3 + spike * ((PLATFORM_W - 6) / 7);
      ctx.beginPath();
      ctx.moveTo(sx, top);
      ctx.lineTo(sx + 4, top - 7);
      ctx.lineTo(sx + 8, top);
      ctx.closePath();
      ctx.fill();
    }
  }

  ctx.globalAlpha = 1;
  return canvas;
};

/** One fragment of a breaking platform, in source pixels of the chunk sheet. */
export interface ChunkFrame {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export interface ChunkSheet {
  readonly image: CanvasImageSource;
  readonly frames: readonly ChunkFrame[];
}

/** Delivered sprites are authored at twice world scale, like every layer. */
const DELIVERED_SCALE = 2;

/**
 * Which delivered file is which type. Phase 3D adds three (amendment 4.4).
 *
 * `angled` has no `PlatformType` to key off - a deflection is a field on a
 * rung, not a type, because a replacement type would have stopped a moving
 * rung moving - so it is cached under its own key and asked for by name.
 */
const SPRITE_KINDS: Record<string, PlatformType> = {
  static: PlatformType.STATIC,
  moving: PlatformType.MOVING,
  breakable: PlatformType.BREAKABLE,
  vanishing: PlatformType.VANISHING,
  thorny: PlatformType.THORNY,
  solid: PlatformType.SOLID,
};

/** The cache key the angled sprite is kept under, beside the typed ones. */
const ANGLED_KEY = "angled";

/**
 * Builds placeholders lazily and keeps one copy per set, because sets are
 * shared by bands - and prefers delivered art wherever a set has it.
 *
 * Delivered art comes from `scene/platforms/<set>/set.json`, which the asset
 * pipeline writes (amendment 3 section 6). Anything a set does not supply -
 * a missing sprite, a missing spring, a set with no art at all, or a file that
 * fails to load - stays on the placeholder, so art can arrive one piece at a
 * time and a broken file never leaves a platform undrawn.
 */
export class PlatformSpriteCache {
  private readonly cache = new Map<string, PlatformSprite>();
  private readonly delivered = new Map<string, PlatformSprite>();
  private readonly springs = new Map<PlatformSetName, PlatformSprite>();
  private readonly chunkSheets = new Map<PlatformSetName, ChunkSheet>();
  private started = false;
  /** Set by tests to stay on placeholders and skip the network. */
  disabled = false;

  /** Starts loading every set's delivered art. Idempotent; never throws. */
  load(base = "/scene"): void {
    if (this.started || this.disabled) return;
    this.started = true;
    for (const set of PLATFORM_SETS) void this.loadSet(base, set);
  }

  private async loadSet(base: string, set: PlatformSetName): Promise<void> {
    let manifest: { anchorX?: unknown; anchorY?: unknown; sprites?: Record<string, unknown> };
    try {
      const response = await fetch(`${base}/platforms/${set}/set.json`);
      // No art for this set yet is the normal case, not an error.
      if (!response.ok) return;
      manifest = (await response.json()) as typeof manifest;
    } catch {
      return;
    }

    // The anchor is where the collision box sits inside the sprite. A set that
    // disagrees with the code's anchor would draw every surface in the wrong
    // place, so it is refused outright rather than drawn misleadingly.
    if (manifest.anchorX !== ANCHOR_X || manifest.anchorY !== ANCHOR_Y) {
      console.error(
        `cosmic-jump: platforms/${set}/set.json anchors at ${String(manifest.anchorX)},${String(manifest.anchorY)}; ` +
          `the collision box is at ${ANCHOR_X},${ANCHOR_Y}. Staying on placeholders for this set.`,
      );
      return;
    }

    const sprites = manifest.sprites ?? {};
    const decode = async (src: unknown): Promise<ImageBitmap | null> => {
      if (typeof src !== "string") return null;
      try {
        const response = await fetch(`${base}/${src}`);
        if (!response.ok) return null;
        return await createImageBitmap(await response.blob());
      } catch {
        return null;
      }
    };

    const jobs: Promise<void>[] = [];
    for (const [kind, type] of Object.entries(SPRITE_KINDS)) {
      jobs.push(
        decode(sprites[kind]).then((image) => {
          if (!image) return;
          this.delivered.set(`${set}:${type}`, {
            image,
            anchorX: ANCHOR_X,
            anchorY: ANCHOR_Y,
            width: image.width / DELIVERED_SCALE,
            height: image.height / DELIVERED_SCALE,
          });
        }),
      );
    }
    // The angled sprite, which has no type of its own.
    jobs.push(
      decode(sprites.angled).then((image) => {
        if (!image) return;
        this.delivered.set(`${set}:${ANGLED_KEY}`, {
          image,
          anchorX: ANCHOR_X,
          anchorY: ANCHOR_Y,
          width: image.width / DELIVERED_SCALE,
          height: image.height / DELIVERED_SCALE,
        });
      }),
    );
    jobs.push(
      decode(sprites.spring).then((image) => {
        if (!image) return;
        // Springs sit on the surface: bottom-centred, anchored at their base.
        const width = image.width / DELIVERED_SCALE;
        const height = image.height / DELIVERED_SCALE;
        this.springs.set(set, { image, anchorX: width / 2, anchorY: height, width, height });
      }),
    );
    jobs.push(
      (async () => {
        if (typeof sprites.chunkFrames !== "string") return;
        const [image, frames] = await Promise.all([
          decode(sprites.chunks),
          fetch(`${base}/${sprites.chunkFrames}`)
            .then((r) => (r.ok ? (r.json() as Promise<{ frames?: ChunkFrame[] }>) : null))
            .catch(() => null),
        ]);
        if (!image || !frames?.frames?.length) return;
        this.chunkSheets.set(set, { image, frames: frames.frames });
      })(),
    );
    await Promise.all(jobs);
  }

  /** True when this set and type are drawn from delivered art, not a placeholder. */
  isDelivered(set: PlatformSetName, type: PlatformType): boolean {
    return this.delivered.has(`${set}:${type}`);
  }

  static setForBand(band: number): PlatformSetName {
    return SET_FOR_BAND[Math.max(0, Math.min(SET_FOR_BAND.length - 1, band))] as PlatformSetName;
  }

  /**
   * The delivered angled sprite for a band's set, or null for none.
   *
   * **One file, drawn pushing right**, which the renderer mirrors for a
   * left-pusher (amendment 4.4, Phase 3D). Two files could disagree; one
   * cannot.
   */
  angledForBand(band: number): PlatformSprite | null {
    return this.delivered.get(`${PlatformSpriteCache.setForBand(band)}:${ANGLED_KEY}`) ?? null;
  }

  /** The delivered spring for a band's set, or null to draw the placeholder. */
  springForBand(band: number): PlatformSprite | null {
    return this.springs.get(PlatformSpriteCache.setForBand(band)) ?? null;
  }

  /** The delivered break fragments for a band's set, or null for none. */
  chunksForBand(band: number): ChunkSheet | null {
    return this.chunkSheets.get(PlatformSpriteCache.setForBand(band)) ?? null;
  }

  get(set: PlatformSetName, type: PlatformType): PlatformSprite {
    const art = this.delivered.get(`${set}:${type}`);
    if (art) return art;
    const key = `${set}:${type}`;
    const existing = this.cache.get(key);
    if (existing) return existing;

    const sprite: PlatformSprite = {
      image: build(set, type),
      anchorX: ANCHOR_X,
      anchorY: ANCHOR_Y,
      width: SPRITE_W,
      height: SPRITE_H,
    };
    this.cache.set(key, sprite);
    return sprite;
  }

  forBand(band: number, type: PlatformType): PlatformSprite {
    return this.get(PlatformSpriteCache.setForBand(band), type);
  }

  isDeliveredForBand(band: number, type: PlatformType): boolean {
    return this.isDelivered(PlatformSpriteCache.setForBand(band), type);
  }

  get size(): number {
    return this.cache.size;
  }
}
