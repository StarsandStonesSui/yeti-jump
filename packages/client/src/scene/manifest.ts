/**
 * The band manifest (amendment 2 section 5). This is the contract between the
 * art and the code: when real artwork arrives it drops in as image files plus
 * one of these, with no code changes.
 *
 * Validated on load and failed loudly, because a manifest that is quietly
 * wrong renders something quietly wrong, which is far harder to notice.
 */

export const LAYER_IDS = ["sky", "far", "mid", "near", "fore"] as const;
export type LayerId = (typeof LAYER_IDS)[number];

export interface LayerDefaults {
  readonly parallax: number;
  readonly tile: boolean;
  readonly tileHeight: number;
  readonly opacity: number;
  readonly drawOverPlayer: boolean;
}

/** Amendment 2 section 1. Parallax is vertical only; the camera never follows x. */
export const LAYER_DEFAULTS: Readonly<Record<LayerId, LayerDefaults>> = {
  sky: { parallax: 0, tile: false, tileHeight: 1280, opacity: 1, drawOverPlayer: false },
  far: { parallax: 0.15, tile: true, tileHeight: 1280, opacity: 1, drawOverPlayer: false },
  mid: { parallax: 0.4, tile: true, tileHeight: 1024, opacity: 1, drawOverPlayer: false },
  near: { parallax: 0.75, tile: true, tileHeight: 768, opacity: 1, drawOverPlayer: false },
  fore: { parallax: 1.15, tile: true, tileHeight: 1024, opacity: 0.85, drawOverPlayer: true },
};

/**
 * Art is authored at twice the world scale (720 px wide). Tile heights in a
 * manifest are therefore source pixels, and the placeholder renderer stands in
 * for 2x art so that swapping real files in changes nothing else.
 */
export const AUTHORING_SCALE = 2;

/**
 * How much of each side of the screen the framing column covers, in **world**
 * px (amendment 4 v1.6, decision A).
 *
 * The pipeline's `FORE_COLUMN` is 90 px of art at `AUTHORING_SCALE`, and the
 * tile is drawn across the whole 360 px world, so what it covers on screen is
 * half of that. It lives here, in the leaf module that already owns
 * `AUTHORING_SCALE`, because three packages have to agree on it and none of
 * them may import the others' internals: the core keeps its own `FORE_CLEAR`
 * so that no enemy is placed behind a column, the pipeline crops the art to
 * `FORE_COLUMN`, and `test/scene.test.ts` and `tools/assets`' own test assert
 * all three against this one number.
 */
export const FORE_COLUMN_WORLD = 45;

export interface LayerSpec extends LayerDefaults {
  readonly id: LayerId;
  /** Absent means the placeholder renderer supplies this layer. */
  readonly src: string | null;
}

export interface PropSpec {
  readonly src: string;
  /** Altitude in metres, so art is placed in the units the brief is written in. */
  readonly metres: number;
  readonly x: number;
  readonly layer: "mid";
}

export interface BandManifest {
  readonly band: number;
  readonly name: string;
  readonly fallbackBase: string;
  readonly accent: string;
  readonly platformSet: string | null;
  readonly layers: readonly LayerSpec[];
  readonly props: readonly PropSpec[];
}

export class ManifestError extends Error {
  constructor(where: string, message: string) {
    super(`${where}: ${message}`);
    this.name = "ManifestError";
  }
}

const COLOUR = /^#[0-9a-fA-F]{6}$/;

const asRecord = (value: unknown, where: string): Record<string, unknown> => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new ManifestError(where, "expected an object");
  }
  return value as Record<string, unknown>;
};

const asNumber = (value: unknown, where: string, fallback?: number): number => {
  if (value === undefined && fallback !== undefined) return fallback;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new ManifestError(where, `expected a finite number, got ${JSON.stringify(value)}`);
  }
  return value;
};

const asBoolean = (value: unknown, where: string, fallback: boolean): boolean => {
  if (value === undefined) return fallback;
  if (typeof value !== "boolean") {
    throw new ManifestError(where, `expected true or false, got ${JSON.stringify(value)}`);
  }
  return value;
};

const asColour = (value: unknown, where: string): string => {
  if (typeof value !== "string" || !COLOUR.test(value)) {
    throw new ManifestError(where, `expected a #rrggbb colour, got ${JSON.stringify(value)}`);
  }
  return value;
};

const parseLayer = (value: unknown, where: string): LayerSpec => {
  const raw = asRecord(value, where);
  const id = raw.id;
  if (typeof id !== "string" || !(LAYER_IDS as readonly string[]).includes(id)) {
    throw new ManifestError(where, `id must be one of ${LAYER_IDS.join(", ")}, got ${JSON.stringify(id)}`);
  }
  const defaults = LAYER_DEFAULTS[id as LayerId];

  if (raw.src !== undefined && typeof raw.src !== "string") {
    throw new ManifestError(`${where}.src`, "expected a path string");
  }

  const parallax = asNumber(raw.parallax, `${where}.parallax`, defaults.parallax);
  if (parallax < 0 || parallax > 3) {
    throw new ManifestError(`${where}.parallax`, `out of range: ${parallax}`);
  }

  const tile = asBoolean(raw.tile, `${where}.tile`, defaults.tile);
  const tileHeight = asNumber(raw.tileHeight, `${where}.tileHeight`, defaults.tileHeight);
  if (tile && tileHeight <= 0) {
    throw new ManifestError(`${where}.tileHeight`, `a tiling layer needs a positive height, got ${tileHeight}`);
  }

  const opacity = asNumber(raw.opacity, `${where}.opacity`, defaults.opacity);
  if (opacity < 0 || opacity > 1) {
    throw new ManifestError(`${where}.opacity`, `must be between 0 and 1, got ${opacity}`);
  }

  return {
    id: id as LayerId,
    src: typeof raw.src === "string" ? raw.src : null,
    parallax,
    tile,
    tileHeight,
    opacity,
    drawOverPlayer: asBoolean(raw.drawOverPlayer, `${where}.drawOverPlayer`, defaults.drawOverPlayer),
  };
};

const parseProp = (value: unknown, where: string): PropSpec => {
  const raw = asRecord(value, where);
  if (typeof raw.src !== "string" || raw.src === "") {
    throw new ManifestError(`${where}.src`, "a prop needs a source path");
  }
  if (raw.layer !== undefined && raw.layer !== "mid") {
    throw new ManifestError(`${where}.layer`, "props draw with the mid layer");
  }
  return {
    src: raw.src,
    metres: asNumber(raw.metres, `${where}.metres`),
    x: asNumber(raw.x, `${where}.x`),
    layer: "mid",
  };
};

/**
 * Parses and validates. `layers` may be absent or empty: a manifest carrying
 * only fallbackBase and accent is valid and renders as a flat band, which is
 * both the placeholder state and the degraded state when art fails to load.
 */
export const parseManifest = (value: unknown, where = "manifest"): BandManifest => {
  const raw = asRecord(value, where);
  const band = asNumber(raw.band, `${where}.band`, 0);
  if (!Number.isInteger(band) || band < 0 || band > 10) {
    throw new ManifestError(`${where}.band`, `expected a band index 0 to 10, got ${band}`);
  }

  const layersRaw = raw.layers ?? [];
  if (!Array.isArray(layersRaw)) throw new ManifestError(`${where}.layers`, "expected an array");
  const layers = layersRaw.map((entry, index) => parseLayer(entry, `${where}.layers[${index}]`));

  const seen = new Set<LayerId>();
  for (const layer of layers) {
    if (seen.has(layer.id)) throw new ManifestError(`${where}.layers`, `duplicate layer ${layer.id}`);
    seen.add(layer.id);
  }

  const propsRaw = raw.props ?? [];
  if (!Array.isArray(propsRaw)) throw new ManifestError(`${where}.props`, "expected an array");

  return {
    band,
    name: typeof raw.name === "string" ? raw.name : `Band ${band + 1}`,
    fallbackBase: asColour(raw.fallbackBase, `${where}.fallbackBase`),
    accent: asColour(raw.accent, `${where}.accent`),
    platformSet: typeof raw.platformSet === "string" ? raw.platformSet : null,
    layers,
    props: propsRaw.map((entry, index) => parseProp(entry, `${where}.props[${index}]`)),
  };
};
