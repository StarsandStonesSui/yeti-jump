/**
 * Palette and band identities (spec 7.5, amendment 1 section 5, amendment
 * 4.2.2).
 *
 * The bands are no longer rock. The structure is unchanged - horizontal bands,
 * one hard rule between them, colour encoding altitude - but the content is
 * atmospheric. `--cut` stays the platform edge and HUD colour throughout and
 * does not change per band: only the field and its weather change.
 *
 * **The table itself is gone from the client.** It used to be eleven entries
 * right here, which told anyone who opened the bundle how many bands there are
 * and that the eleventh is the top. Identities now arrive with chunk data, one
 * at a time, as the climb reaches them: this module is a registry of what the
 * client has been told so far, and it starts empty.
 */
import { BAND_METRES } from "@cosmic-jump/core";

export const PALETTE = {
  void: "#0A0908",
  bit: "#F2E9DE",
  ledge: "#171310",
  cut: "#FFB000",
  fracture: "#E03E2F",
} as const;

/** What falls or drifts in a band. One band's row, delivered with the band. */
export interface BandWeather {
  readonly kind: string | null;
  readonly count: number;
}

export interface BandIdentity {
  readonly name: string;
  readonly base: string;
  readonly accent: string;
  /** Some bands have a second accent. */
  readonly accentAlt?: string;
  readonly platformSet: string | null;
  readonly weather: BandWeather;
  /** Where this band's scene manifest lives under `/scene`. Opaque. */
  readonly scene: string;
}

/**
 * What a band looks like before the server has said. It is never drawn in
 * normal play - a row only exists once its chunk has arrived, and a chunk
 * carries the bands its rows fall in - but the renderer must be total.
 */
export const UNKNOWN_BAND: BandIdentity = {
  name: "",
  base: "#101418",
  accent: PALETTE.cut,
  platformSet: null,
  weather: { kind: null, count: 0 },
  scene: "",
};

const known = new Map<number, BandIdentity>();
let summit: number | null = null;

/** Records what the server said about a band. Idempotent. */
export const learnBand = (index: number, band: BandIdentity): void => {
  known.set(index, band);
};

export const isKnownBand = (index: number): boolean => known.has(index);

export const knownBands = (): number[] => [...known.keys()].sort((a, b) => a - b);

/**
 * The highest band the client has heard of. It grows as the climb does, and
 * says nothing about how many there are in total.
 */
export const highestKnownBand = (): number => {
  let highest = -1;
  for (const index of known.keys()) if (index > highest) highest = index;
  return highest;
};

/**
 * The band the summit row sits in, once the chunk carrying the summit has
 * arrived. Null until then, which is most of every climb.
 */
export const summitBand = (): number | null => summit;

export const setSummitBand = (index: number): void => {
  summit = index;
};

export const isSummitBand = (index: number): boolean => summit !== null && index >= summit;

/** Between runs. A new run is told its bands again from its own chunks. */
export const forgetBands = (): void => {
  known.clear();
  summit = null;
};

export const identity = (index: number): BandIdentity =>
  known.get(Math.max(0, index)) ?? UNKNOWN_BAND;

/**
 * Which band an altitude falls in. Unclamped at the top on purpose: a ceiling
 * here would be the band count, and the client does not have one.
 */
export const bandIndexForMetres = (metres: number): number => {
  const index = Math.floor(metres / BAND_METRES);
  return index <= 0 ? 0 : index;
};

/**
 * The summit bar's gold. The summit band's accent once the chunk carrying the
 * summit has arrived, and the HUD gold before - which is what a client that
 * has not got there sees, because it has no bar to draw.
 */
export const summitAccent = (): string => {
  const index = summitBand();
  return index === null ? PALETTE.cut : identity(index).accent;
};

export const bandFill = (index: number): string => identity(index).base;
export const bandAccent = (index: number): string => identity(index).accent;
export const bandName = (index: number): string => identity(index).name;

export const bandLabel = (index: number): { depth: string; name: string } => ({
  depth: `${index * BAND_METRES} m`,
  name: bandName(index),
});

/** Render-layer only: lighten or darken a hex colour by a fraction. */
export const shade = (hex: string, amount: number): string => {
  const value = Number.parseInt(hex.slice(1), 16);
  const channel = (shift: number): number => {
    const raw = (value >> shift) & 0xff;
    const moved = amount >= 0 ? raw + (255 - raw) * amount : raw * (1 + amount);
    return Math.max(0, Math.min(255, Math.round(moved)));
  };
  return `rgb(${channel(16)}, ${channel(8)}, ${channel(0)})`;
};

export const withAlpha = (hex: string, alpha: number): string => {
  const value = Number.parseInt(hex.slice(1), 16);
  return `rgba(${(value >> 16) & 0xff}, ${(value >> 8) & 0xff}, ${value & 0xff}, ${alpha})`;
};
