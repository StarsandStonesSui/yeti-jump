/**
 * Delivered frame art, for enemies, weapons and power-ups (Phase 3C).
 *
 * All three manifests have the same shape - a scale, and a list of things each
 * holding a map from frame name to file - so they share one loader rather than
 * three that drift apart.
 *
 * **Art is optional frame by frame, not set by set.** A Pug that has delivered
 * `idle` and nothing else draws its idle from art and everything else from the
 * procedural placeholder. That is what lets art arrive one drawing at a time
 * instead of in complete sets, and it is why `frame()` returns null rather
 * than a fallback image: the caller knows how to draw the placeholder and this
 * does not.
 *
 * Loading never throws and never blocks a frame. A missing manifest is the
 * normal case for a fresh checkout, and the game has to play without it.
 */

export interface FrameManifest {
  readonly scale: number;
  readonly entries: ReadonlyMap<string, Readonly<Record<string, string>>>;
  /**
   * Where a hand closes on a weapon's **held** art, as a fraction of that
   * frame's own canvas, so the caller needs nothing but the size it is
   * drawing at (Phase 3I, decision J). Only the weapon manifest carries
   * these; the enemy and power-up manifests never have any.
   */
  readonly grips?: ReadonlyMap<string, { readonly x: number; readonly y: number }>;
}

/** What a manifest file looks like on disk, whichever of the three it is. */
interface RawManifest {
  scale?: unknown;
  enemies?: unknown;
  weapons?: unknown;
  powerups?: unknown;
}

const parse = (raw: unknown): FrameManifest | null => {
  if (typeof raw !== "object" || raw === null) return null;
  const manifest = raw as RawManifest;
  const list = manifest.enemies ?? manifest.weapons ?? manifest.powerups;
  if (!Array.isArray(list)) return null;

  const entries = new Map<string, Record<string, string>>();
  const grips = new Map<string, { x: number; y: number }>();
  for (const item of list) {
    if (typeof item !== "object" || item === null) continue;
    const entry = item as { id?: unknown; frames?: unknown; grip?: unknown };
    if (typeof entry.id !== "string" || entry.id === "") continue;
    const frames: Record<string, string> = {};
    for (const [name, src] of Object.entries((entry.frames ?? {}) as Record<string, unknown>)) {
      if (typeof src === "string") frames[name] = src;
    }
    entries.set(entry.id, frames);

    // Stored as a fraction of the canvas it was measured in, because the
    // caller draws the frame at whatever size it likes and a fraction is the
    // one form that survives that. A malformed grip is dropped, and the
    // renderer then falls back to the middle of the art.
    const grip = entry.grip as { x?: unknown; y?: unknown; canvas?: unknown } | undefined;
    const canvas = grip?.canvas;
    if (
      typeof grip?.x === "number" &&
      typeof grip?.y === "number" &&
      Array.isArray(canvas) &&
      typeof canvas[0] === "number" &&
      typeof canvas[1] === "number" &&
      canvas[0] > 0 &&
      canvas[1] > 0
    ) {
      grips.set(entry.id, { x: grip.x / canvas[0], y: grip.y / canvas[1] });
    }
  }

  const scale = typeof manifest.scale === "number" && manifest.scale > 0 ? manifest.scale : 1;
  return { scale, entries, grips };
};

/**
 * One manifest's art, decoded on demand.
 *
 * Bitmaps are decoded when a frame is first asked for rather than all at once,
 * because most of a run never meets most of the enemies: decoding four
 * enemies' worth of frames at startup would pay for art the player may never
 * see, on the frame they can least afford it.
 */
export class FrameCache {
  private manifest: FrameManifest | null = null;
  private readonly bitmaps = new Map<string, ImageBitmap>();
  private readonly pending = new Set<string>();
  private started = false;
  /** Set by tests that want the procedural placeholders and no network. */
  disabled = false;

  constructor(
    private readonly base: string,
    private readonly file: string,
  ) {}

  /** Idempotent: callers may start this from several places. */
  load(): void {
    if (this.started || this.disabled) return;
    this.started = true;
    void this.fetchManifest();
  }

  private async fetchManifest(): Promise<void> {
    try {
      const response = await fetch(`${this.base}/${this.file}`);
      if (!response.ok) return;
      this.manifest = parse(await response.json());
    } catch {
      // No art delivered yet is the normal case; the placeholders cover it.
    }
  }

  /** Source pixels per world pixel, for drawing at the right size. */
  get scale(): number {
    return this.manifest?.scale ?? 1;
  }

  /** True once a manifest has arrived, whether or not it had anything in it. */
  get ready(): boolean {
    return this.manifest !== null;
  }

  /**
   * The bitmap for one frame, or null to draw the placeholder.
   *
   * Asking for a frame that is not decoded yet starts decoding it and returns
   * null, so the first frame or two of a newly-seen enemy are procedural and
   * the rest are art. That is deliberate: the alternative is holding the
   * drawing until the decode lands, which would be a visible stall at exactly
   * the moment something appeared on screen.
   */
  frame(id: string, name: string): ImageBitmap | null {
    const key = `${id}:${name}`;
    const ready = this.bitmaps.get(key);
    if (ready !== undefined) return ready;

    const src = this.manifest?.entries.get(id)?.[name];
    if (src === undefined || this.pending.has(key)) return null;
    this.pending.add(key);
    void this.decode(key, src);
    return null;
  }

  /** Whether this frame exists in the manifest at all, decoded or not. */
  has(id: string, name: string): boolean {
    return this.manifest?.entries.get(id)?.[name] !== undefined;
  }

  /**
   * Where a hand closes on this weapon's held art, as a fraction of the box
   * it is drawn in, or the middle when the manifest states none - which is
   * where every held weapon was drawn before decision J.
   */
  grip(id: string): { readonly x: number; readonly y: number } {
    return this.manifest?.grips?.get(id) ?? { x: 0.5, y: 0.5 };
  }

  private async decode(key: string, src: string): Promise<void> {
    try {
      const response = await fetch(`${this.base}/${src}`);
      if (!response.ok) return;
      this.bitmaps.set(key, await createImageBitmap(await response.blob()));
    } catch {
      // A frame that will not decode stays on its placeholder for ever, which
      // is the same outcome as never having delivered it.
    } finally {
      this.pending.delete(key);
    }
  }

  /** Test seam: hand the cache a manifest and bitmaps without a network. */
  accept(manifest: FrameManifest, bitmaps: ReadonlyMap<string, ImageBitmap> = new Map()): void {
    this.manifest = manifest;
    this.started = true;
    for (const [key, bitmap] of bitmaps) this.bitmaps.set(key, bitmap);
  }
}

/**
 * Draws a frame into a box in world pixels, whatever size the art is.
 *
 * **The box is the collision geometry**, so what is on screen is what can hit
 * you. Art that is a different shape is scaled to fit rather than cropped or
 * centred at its own size: a sprite drawn 2 px wider than its hitbox would
 * teach the player a hitbox that is not there, and 2 px is the whole margin
 * between a clean dodge and a death.
 */
export const drawFrame = (
  ctx: CanvasRenderingContext2D,
  bitmap: ImageBitmap,
  left: number,
  top: number,
  width: number,
  height: number,
): void => {
  ctx.drawImage(bitmap, left, top, width, height);
};
