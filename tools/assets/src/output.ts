/** What a processor hands back. Everything here is JSON-safe except the buffers. */
import type { Asset } from "./discover.js";
import type { Finding } from "./findings.js";
import type { Rgba } from "./image.js";

export interface Output {
  /** Absolute path the bytes are written to. */
  readonly path: string;
  readonly bytes: Buffer;
}

/** A debug image for the report, written under artifacts/asset-report/overlays. */
export interface Overlay {
  readonly name: string;
  readonly image: Rgba;
}

export interface Processed {
  readonly id: string;
  readonly asset: Asset;
  readonly outputs: Output[];
  readonly overlays: Overlay[];
  readonly findings: Finding[];
  readonly applied: string[];
  /** Whatever the manifest writer and the report need. Must survive JSON.stringify. */
  readonly meta: Record<string, unknown>;
}

/** Overlay file names are derived from the raw id so two assets can never collide. */
export const overlayName = (id: string, what: string): string =>
  `${id.replace(/^assets\/raw\//, "").replace(/[^a-z0-9]+/gi, "_")}-${what}.png`;
