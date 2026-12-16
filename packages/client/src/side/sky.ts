/**
 * The band's sky, out to the screen edges (the desktop panels brief, item 1).
 *
 * On a wide screen the 360 x 640 column sits in the middle with a lot of
 * nothing either side of it. This fills that nothing with the sky of the band
 * the climber is in, so the column sits inside its world rather than in a
 * black void.
 *
 * **It is blurred once, never per frame.** That is the performance condition
 * the brief sets and it is met twice over. The band's sky layer - a layer the
 * renderer is already drawing, so nothing new is fetched and nothing new is
 * decoded - is drawn into a canvas 48 px wide. Upscaling 48 px across a
 * 2,560 px screen is itself a blur, and the browser does it on the GPU as part
 * of compositing; a small static `filter: blur()` in the stylesheet smooths
 * what is left. Both are properties of an element that does not change between
 * bands, so the whole thing is rasterised once and then simply drawn.
 *
 * **Two elements, cross-faded.** Entering a band fades the new sky up over the
 * old one across 1.5 s, which is the brief's figure; under
 * `prefers-reduced-motion` the stylesheet drops the transition and the swap is
 * instant. Nothing else about either element ever moves.
 *
 * `far`, `mid` and `near` stay retired (Phase 3D, decision G) and are not
 * consulted here: the sky is the whole of the fill.
 */

/**
 * The two sizes the blur is made of, in the column's own aspect ratio so that
 * a sky authored for a 360 x 640 viewport is not stretched before it is
 * spread.
 *
 * The sky is drawn down to `TINY` - sixteen pixels across, where no detail at
 * all survives - and then back up to `WASH`, which smooths the sixteen into a
 * soft gradient. That second step is the blur: the browser's own bilinear
 * filter, run once, on an image small enough that it costs nothing.
 *
 * **There is deliberately no CSS `filter` on the result.** A
 * `filter: blur()` across the whole screen is re-rasterised far more often
 * than "once" in practice, and it cost a WebKit frame budget dearly - the
 * brief's condition is that the game's frame rate must not drop, and a blur
 * the browser is still thinking about every frame breaks it. A pre-blurred
 * image is the brief's own first suggestion, and this is one.
 */
const TINY_W = 16;
const TINY_H = 28;
const WASH_W = 96;
const WASH_H = 170;

/** How much of the sky is taken out, which is the brief's 60%. */
const DARKEN = "rgba(0, 0, 0, 0.6)";

/**
 * A plain vertical wash, for a band whose art has not arrived yet.
 *
 * The darkening is in the gradient for the same reason it is painted into the
 * picture above: the element must carry no filter.
 */
const washFor = (base: string): string =>
  `linear-gradient(180deg, ${DARKEN} 0%, rgba(0, 0, 0, 0.74) 100%), ` +
  `linear-gradient(180deg, ${base} 0%, ${base} 100%)`;

export interface SkyArt {
  /** The sky layer of a band, or null while it is still arriving. */
  readonly art: (band: number) => CanvasImageSource | null;
  /** The band's flat colour, which stands in until the art is there. */
  readonly base: (band: number) => string;
}

const canvasOf = (width: number, height: number): HTMLCanvasElement | null => {
  try {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    return canvas;
  } catch {
    return null;
  }
};

/** The two slots every pane has, so a band change is a swap between them. */
const SLOTS = ["a", "b"] as const;

export class SideSky {
  /** Every layer in every pane, by slot. Two panes means two of each. */
  private readonly slots: Record<string, HTMLElement[]>;
  private readonly tiny: HTMLCanvasElement | null;
  private readonly wash: HTMLCanvasElement | null;
  private front = 0;
  /** What each shown band was drawn from, so an upgrade is not a repaint. */
  private showing: { band: number; fromArt: boolean } | null = null;

  constructor(
    root: HTMLElement,
    private readonly source: SkyArt,
  ) {
    this.slots = { a: [], b: [] };
    for (const layer of root.querySelectorAll<HTMLElement>(".sky-layer")) {
      this.slots[layer.dataset.slot ?? "a"]?.push(layer);
    }
    this.tiny = canvasOf(TINY_W, TINY_H);
    this.wash = canvasOf(WASH_W, WASH_H);
  }

  private layersOf(slot: number): HTMLElement[] {
    return this.slots[SLOTS[slot % SLOTS.length] as string] ?? [];
  }

  /** Back to nothing, between runs: a band the next run has not reached. */
  clear(): void {
    this.showing = null;
    for (const slot of SLOTS) {
      for (const layer of this.slots[slot] ?? []) {
        layer.dataset.shown = "off";
        layer.style.backgroundImage = "";
      }
    }
  }

  /**
   * Shows a band, in both margins at once. Cheap to call repeatedly: it does
   * nothing at all unless the band has changed, or unless the art for the band
   * it is already showing has arrived since.
   */
  show(band: number): void {
    if (band < 0) return;
    const art = this.source.art(band);
    const fromArt = art !== null;
    if (this.showing !== null && this.showing.band === band) {
      // Same band: the only thing worth redrawing for is the colour standing
      // in being replaced by the real sky.
      if (!fromArt || this.showing.fromArt) return;
    }

    const image = fromArt ? this.pictureOf(art) : null;
    const next = (this.front + 1) % SLOTS.length;
    const incoming = this.layersOf(next);
    const outgoing = this.layersOf(this.front);
    if (incoming.length === 0) return;

    const picture = image ?? washFor(this.source.base(band));
    for (const layer of incoming) {
      layer.style.backgroundImage = picture;
      layer.dataset.shown = "on";
    }
    for (const layer of outgoing) layer.dataset.shown = "off";
    this.front = next;
    this.showing = { band, fromArt: image !== null };
  }

  /**
   * One band's sky as a `url(...)`, pre-blurred by being tiny.
   *
   * Null when there is no canvas to draw into, or when the draw fails - an
   * `ImageBitmap` that has been closed because its band was evicted, for
   * instance. The caller then falls back to the band's flat colour, which is
   * the same thing the column itself falls back to.
   */
  private pictureOf(art: CanvasImageSource): string | null {
    const tiny = this.tiny;
    const wash = this.wash;
    if (tiny === null || wash === null) return null;
    try {
      const small = tiny.getContext("2d");
      const big = wash.getContext("2d");
      if (small === null || big === null) return null;

      // Down to sixteen pixels across, which is the blur...
      small.clearRect(0, 0, TINY_W, TINY_H);
      small.imageSmoothingEnabled = true;
      small.drawImage(art, 0, 0, TINY_W, TINY_H);

      // ...and back up, which is what smooths the sixteen into a gradient.
      big.clearRect(0, 0, WASH_W, WASH_H);
      big.imageSmoothingEnabled = true;
      big.imageSmoothingQuality = "high";
      big.drawImage(tiny, 0, 0, WASH_W, WASH_H);

      // The darkening is painted in rather than left to the stylesheet, so the
      // element the browser ends up with has no filter on it at all.
      big.fillStyle = DARKEN;
      big.fillRect(0, 0, WASH_W, WASH_H);

      return `url(${wash.toDataURL("image/png")})`;
    } catch {
      return null;
    }
  }
}
