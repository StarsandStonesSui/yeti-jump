/**
 * The first step every keyed asset shares: decode, separate the art from its
 * background, and measure how cleanly that went.
 */
import type { RawFile } from "./discover.js";
import { tolerances } from "./discover.js";
import { type Finding, pass, warn } from "./findings.js";
import { type Rgba, decode } from "./image.js";
import { alphaIsSupplied, chromaKey, interiorPartials, nearBackground, solidify } from "./key.js";

export const INTERIOR_WARN = 0.02;

export interface Prepared {
  readonly image: Rgba;
  readonly findings: Finding[];
  /** Overrides and automatic decisions worth recording in the report. */
  readonly applied: string[];
}

/**
 * Keys a file by colour, or - when the file arrives with a real transparent
 * background - by its own alpha. Art that was never on magenta should not be
 * put through a magenta key: purples and pinks in it would be eaten.
 */
export const prepare = async (file: RawFile): Promise<Prepared> => {
  const findings: Finding[] = [];
  const applied: string[] = [];
  const source = await decode(file.path);
  const sidecar = file.sidecar;
  const supplied = alphaIsSupplied(source, source.hadAlpha);

  let image: Rgba;
  let keyedStats: { untraced: number; art: number } | null = null;
  if (supplied) {
    image = source;
    applied.push("transparent background supplied: used the file's own alpha, chroma key skipped");
  } else {
    const { inner, outer } = tolerances(sidecar);
    const keyed = chromaKey(source, {
      ...(inner !== undefined ? { inner } : {}),
      ...(outer !== undefined ? { outer } : {}),
      ...(sidecar.despill ? { despill: sidecar.despill } : {}),
      ...(sidecar.erode ? { erode: sidecar.erode } : {}),
    });
    image = keyed;
    keyedStats = { untraced: keyed.untraced, art: keyed.art };
    if (inner !== undefined || outer !== undefined) {
      applied.push(`sidecar: key tolerance inner ${inner ?? 40}, outer ${outer ?? 90}`);
    }
    if (sidecar.despill) applied.push(`sidecar: despill "${sidecar.despill}"`);
    if (sidecar.erode) applied.push(`sidecar: ${sidecar.erode} px alpha erosion`);
  }

  if (sidecar.solidify !== undefined) {
    const changed = solidify(image, sidecar.solidify);
    applied.push(`sidecar: ${changed} pixels at alpha ${sidecar.solidify} or above made fully opaque`);
  }

  const near = nearBackground(image);

  // For supplied alpha, any translucency away from an edge is worth a word.
  // After a key, fades are meant to be translucent; what matters is the part
  // the key could trace to no purer colour and so had to guess at.
  const interior = keyedStats
    ? { fraction: keyedStats.art === 0 ? 0 : keyedStats.untraced / keyedStats.art }
    : interiorPartials(image, near);
  const share = keyedStats
    ? `${(interior.fraction * 100).toFixed(1)}% of the art is partly transparent with no purer colour to trace it to`
    : `${(interior.fraction * 100).toFixed(1)}% of the art is partly transparent away from any edge`;
  if (interior.fraction > INTERIOR_WARN) {
    findings.push(
      supplied
        ? warn(
            file.id,
            "translucent art",
            share,
            "The file's own alpha never reaches fully opaque inside the figure, so whatever is behind it shows through faintly. " +
              "Usually a background remover's doing. Re-export solid, or opt in to snapping near-opaque pixels to opaque.",
            "solidify",
          )
        : warn(
            file.id,
            "key eating art",
            share,
            "The art has colours close to magenta (purples, pinks) and the key is making them see-through. " +
              "Lower the tolerances, or regenerate on a backdrop further from the art's colours.",
            "outerTolerance",
          ),
    );
  } else {
    findings.push(pass(file.id, supplied ? "translucent art" : "key eating art", share));
  }

  return { image, findings, applied };
};
