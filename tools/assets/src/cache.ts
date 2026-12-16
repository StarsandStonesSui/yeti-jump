/**
 * Idempotency (amendment 3 section 9).
 *
 * An asset is skipped when its raw bytes, its sidecar, the flags it depends on
 * and the pipeline itself are all unchanged, and every output it wrote is still
 * on disk with the bytes it wrote. "The pipeline's own version" is a hash of its
 * source rather than a number someone has to remember to bump: a version that
 * is not bumped makes a cache that serves stale art after a fix.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import sharp from "sharp";
import type { Asset } from "./discover.js";
import type { Finding } from "./findings.js";
import { BASE, CACHE, REPORT, ROOT } from "./paths.js";

export interface Entry {
  readonly key: string;
  readonly asset: Asset;
  /** Repository-relative output path -> sha256 of what was written. */
  readonly outputs: Record<string, string>;
  readonly overlays: string[];
  readonly findings: Finding[];
  readonly applied: string[];
  readonly meta: Record<string, unknown>;
  readonly failed: boolean;
}

export interface State {
  entries: Record<string, Entry>;
}

export const sha256 = (bytes: Buffer | string): string => createHash("sha256").update(bytes).digest("hex");

/** Hash of every source file the pipeline's output depends on, plus the codec version. */
export const pipelineVersion = (() => {
  let memo: string | null = null;
  return (): string => {
    if (memo !== null) return memo;
    const hash = createHash("sha256");
    const src = join(ROOT, "tools/assets/src");
    for (const name of readdirSync(src).sort()) {
      if (name.endsWith(".ts")) hash.update(name).update(readFileSync(join(src, name)));
    }
    for (const shared of ["packages/client/src/scene/manifest.ts", "packages/client/src/scene/seam.ts"]) {
      hash.update(shared).update(readFileSync(join(ROOT, shared)));
    }
    hash.update(JSON.stringify(sharp.versions));
    memo = hash.digest("hex");
    return memo;
  };
})();

export const loadState = (): State => {
  if (!existsSync(CACHE)) return { entries: {} };
  try {
    const parsed = JSON.parse(readFileSync(CACHE, "utf8")) as State;
    return parsed && typeof parsed.entries === "object" ? parsed : { entries: {} };
  } catch {
    // A corrupt cache is not worth failing over; it only costs a rebuild.
    return { entries: {} };
  }
};

export const saveState = (state: State): void => {
  mkdirSync(dirname(CACHE), { recursive: true });
  const sorted: Record<string, Entry> = {};
  for (const id of Object.keys(state.entries).sort()) sorted[id] = state.entries[id] as Entry;
  writeFileSync(CACHE, `${JSON.stringify({ entries: sorted }, null, 2)}\n`);
};

export const cacheKey = (parts: ReadonlyArray<Buffer | string | null>): string => {
  const hash = createHash("sha256");
  hash.update(pipelineVersion());
  for (const part of parts) {
    // Length-prefixed, so ["ab", "c"] and ["a", "bc"] can never collide.
    const bytes = part === null ? Buffer.alloc(0) : Buffer.isBuffer(part) ? part : Buffer.from(part);
    hash.update(`${bytes.length}:`).update(bytes);
  }
  return hash.digest("hex");
};

/** True when a cached entry is still exactly what is on disk. */
export const stillValid = (entry: Entry | undefined, key: string): entry is Entry => {
  if (entry === undefined || entry.key !== key) return false;
  for (const [path, digest] of Object.entries(entry.outputs)) {
    const full = join(BASE, path);
    if (!existsSync(full) || sha256(readFileSync(full)) !== digest) return false;
  }
  for (const overlay of entry.overlays) {
    if (!existsSync(join(REPORT, "overlays", overlay))) return false;
  }
  return true;
};
