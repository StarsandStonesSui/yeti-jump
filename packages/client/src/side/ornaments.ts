/**
 * The side panels' drawn furniture (prompt G1).
 *
 * Every shape the panels wear that is not a word or a number: the plaque
 * badges, the tracker's cap and base, the "you" marker, the vine, the
 * snowcaps, the icicles and the rail. One set per edition.
 *
 * **Three rules hold everything in this file.**
 *
 * 1. **It is drawn once.** Each of these goes into the page when the panel is
 *    built and is never touched again - no animation, no re-render on a tick,
 *    nothing that reads the clock. The panels sit over a column redrawing
 *    sixty times a second and they are on their own compositor layer, so an
 *    ornament that never changes is rastered once and composited thereafter.
 *    An ornament that changed would be paid for beside every frame of a climb.
 * 2. **No filter, no blur, no gradient.** Phase 3J measured a full-screen
 *    blur at a third of WebKit's frame rate and a soft gradient on four boxes
 *    at another third (DECISIONS.md, "The panels must not cost the climb
 *    frames"). These are flat fills and strokes. The one exception is the
 *    rope, which is an SVG `<pattern>` of flat stripes - a tile rastered once,
 *    not a gradient evaluated per pixel per frame.
 * 3. **Markup, not colour.** Every fill is a `var(--side-*)` token, so one
 *    SVG is dressed by whichever edition's token block is in force. Nothing
 *    here names a hex colour and nothing here reads the address: `main.ts`
 *    picks the set, which is the same way the board and the stats are chosen
 *    (`PanelsDeps`).
 *
 * The shapes are traced from the Claude Design canvas this prompt was given
 * (`Claude outputs/panels-design/`), with the hard offset shadows and the
 * inset undersides moved out into the stylesheet as real borders - an inset
 * shadow is on the brief's forbidden list whether or not it is blurred.
 */

/** One edition's furniture. Every value is SVG markup or a URL. */
export interface Ornaments {
  /** The badge on the "Your climb" plaque. */
  readonly climbBadge: string;
  /** The badge on the "Everyone else" plaque. */
  readonly boardBadge: string;
  /** The unlabelled cap at the top of the tracker, which carries the "?". */
  readonly cap: string;
  /** Two small motes above the cap, so the top of the rail is not bare. */
  readonly motes: string;
  /** The marker at the foot of the rail, and what to call it. */
  readonly base: string;
  readonly baseLabel: string;
  /** The rail itself: a bar, or a rope. */
  readonly rail: string;
  /** The "you" marker's own shape, at the end of its line. */
  readonly you: string;
  /** Hung off the tracker card. Empty for an edition that hangs nothing. */
  readonly hanging: string;
  /** Drooped over the top of a plaque, a card or a tab. Empty for none. */
  readonly snowcap: string;
  /** Hung under a plaque. Empty for none. */
  readonly icicles: string;
  /** The badge on the "Next" banner. */
  readonly nextBadge: string;
  /** The badge on the "Lately" heading. */
  readonly latelyBadge: string;
  /** The badge on the power-ups tab. A URL, drawn as an image. */
  readonly kitIcon: string;
  /** The badge on the how-to-play tab. */
  readonly rulesBadge: string;
  /** The "through the walls" diagram in the how-to-play panel. */
  readonly wrap: string;
  /** The glyph on the "fall off the bottom" tile. */
  readonly fall: string;
  /** The glyph on the "land on thorns" tile. */
  readonly thorns: string;
  /** The picture on the "touch an enemy" tile. A URL, drawn as an image. */
  readonly foe: string;
  /** The badge on the closing card at the foot of how-to-play. */
  readonly seal: string;
}

/* -------------------------------------------------------------- the pieces */

/** The four-pointed star Cosmic Jump's plaques wear. */
const STAR_4 =
  "M12 1 C13 8 16 11 23 12 C16 13 13 16 12 23 C11 16 8 13 1 12 C8 11 11 8 12 1 Z";
/** The five-pointed star that marks where the climber is. */
const STAR_5 = "M12 1.5 L14.8 8.3 L22 8.9 L16.5 13.6 L18.2 20.8 L12 17 L5.8 20.8 L7.5 13.6 L2 8.9 L9.2 8.3 Z";
/** The crown the boards already draw, as one path. */
const CROWN = "M1 10 L1 3 L4.5 6 L7 1 L9.5 6 L13 3 L13 10 Z";
/** A six-armed snowflake, Yeti Jump's answer to the star. */
const FLAKE =
  "M12 2 L12 22 M3.3 7 L20.7 17 M3.3 17 L20.7 7 M9 3.5 L12 6 L15 3.5 M9 20.5 L12 18 L15 20.5";
/** The cloud the "?" sits in. One outline, both editions. */
const CLOUD =
  "M16 46 C5 46 2 34 11 30 C8 18 22 12 29 18 C32 6 50 5 53 17 C62 12 74 20 69 30 C77 33 74 46 63 46 Z";
/**
 * A snowcap, drooping over whatever it is laid on.
 *
 * Stretched to the width of its host with `preserveAspectRatio="none"` and
 * `vector-effect="non-scaling-stroke"`, so one path caps a narrow tab and a
 * wide card without the outline thickening or thinning.
 */
const SNOWCAP =
  "M2 10 C2 4 8 2 16 3 C34 0 52 5 72 2 C98 0 126 5 154 2 C176 0 198 3 198 9 C198 14 191 13 187 12 C184 17 177 17 175 12 C150 13 124 12 100 13 C97 17 90 17 88 13 C62 13 34 14 16 13 C8 14 2 14 2 10 Z";
/** Three icicles, hung under a plaque. */
const ICICLES = "M1 1 L6 11 L11 1 M14 1 L17 7 L20 1 M23 1 L28 10 L33 1";
/** A clock face, for "Lately". */
const CLOCK_FACE = `<circle cx="8" cy="8" r="6.5" fill="var(--side-plaque)" stroke="var(--side-outline)" stroke-width="2"></circle><path d="M8 4.5 L8 8 L10.5 9.5" fill="none" stroke="var(--side-outline)" stroke-width="1.8" stroke-linecap="round"></path>`;
/**
 * The "?" disc on the how-to-play tab.
 *
 * The glyph takes its face from a class rather than a `font-family`
 * attribute: a presentation attribute is a CSS property and accepts `var()`
 * for a colour, but the two served faces are named in `--display`, and
 * spelling the fallback stack a second time here is how one copy of it drifts
 * from the other.
 */
const RULES_DISC = `<circle cx="14" cy="14" r="12" fill="var(--side-card-alt)" stroke="var(--side-outline)" stroke-width="2.5"></circle><text class="svg-display" x="14" y="20" text-anchor="middle" font-size="17" fill="var(--side-ink)">?</text>`;

/**
 * An arrow falling off the bottom of the view, for the first of the three
 * tiles that say how a run ends. Two strokes: the edge it leaves, and the
 * arrow leaving it.
 */
const FALL = `<path d="M4 8 L36 8" stroke="var(--side-ink)" stroke-width="2.5" stroke-dasharray="4 4" stroke-linecap="round"></path><path d="M20 14 L20 32 M12 25 L20 33 L28 25" fill="none" stroke="var(--side-height)" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"></path>`;

/** A row of thorns on a rung, for the third tile. */
const THORNS = `<path d="M5 30 L10 16 L15 30 L20 12 L25 30 L30 16 L35 30 Z" fill="var(--side-leaf)" stroke="var(--side-outline)" stroke-width="2.5" stroke-linejoin="round"></path><rect x="3" y="29" width="34" height="7" rx="3.5" fill="var(--side-rung)" stroke="var(--side-outline)" stroke-width="2.5"></rect>`;

/**
 * Leaving one side of the column and arriving at the other.
 *
 * The one picture in the guide that has to carry a rule rather than decorate
 * one, so it is labelled rather than `aria-hidden`: a reader who cannot see
 * it is told what it shows, and the sentence beside it says the same thing.
 */
const WRAP = `<svg width="92" height="64" viewBox="0 0 92 64" role="img" aria-label="Leaving the left side of the column brings you back in at the right"><rect x="18" y="4" width="56" height="56" rx="6" fill="var(--side-card-alt)" stroke="var(--side-ink)" stroke-width="2.5"></rect><rect x="28" y="44" width="18" height="5" rx="2.5" fill="var(--side-leaf)" stroke="var(--side-outline)" stroke-width="1.5"></rect><path d="M28 32 C16 32 8 30 3 24" fill="none" stroke="var(--side-height)" stroke-width="3" stroke-dasharray="3 4" stroke-linecap="round"></path><path d="M89 24 C84 30 76 32 66 32" fill="none" stroke="var(--side-height)" stroke-width="3" stroke-dasharray="3 4" stroke-linecap="round"></path><path d="M69 27 L63 32 L69 37" fill="none" stroke="var(--side-height)" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"></path><circle cx="58" cy="32" r="6.5" fill="var(--side-plaque)" stroke="var(--side-outline)" stroke-width="2"></circle></svg>`;

/** The bubble's own icon, which is what the power-ups tab wears. */
const BUBBLE_ICON = "/powerups/bubble/icon.webp";
/** Lofi's snowball, which is the Yeti "you" marker and his own weapon. */
export const SNOWBALL_ICON = "/weapons/snowball/icon.webp";

const svg = (width: number, height: number, box: string, body: string): string =>
  `<svg width="${width}" height="${height}" viewBox="${box}" aria-hidden="true" focusable="false">${body}</svg>`;

/* ------------------------------------------------------------ Cosmic Jump */

/**
 * A hand-drawn vine, hung off the corner of the tracker card.
 *
 * It echoes the vines in the climb, which is what the design asks for, and it
 * is the one ornament that overhangs its card - so the card it hangs from does
 * not clip (`overflow: visible` on `.tracker`, and the leaves are inside the
 * panel's own box, which does).
 */
const VINE = svg(
  64,
  132,
  "0 0 64 132",
  [
    `<path d="M40 2 C58 22 20 40 38 62 C54 82 24 98 34 128" fill="none" stroke="var(--side-outline)" stroke-width="8" stroke-linecap="round"></path>`,
    `<path d="M40 2 C58 22 20 40 38 62 C54 82 24 98 34 128" fill="none" stroke="var(--side-stem)" stroke-width="4" stroke-linecap="round"></path>`,
    `<path d="M44 24 C56 14 64 22 60 30 C52 34 46 30 44 24 Z" fill="var(--side-leaf)" stroke="var(--side-outline)" stroke-width="2.5" stroke-linejoin="round"></path>`,
    `<path d="M30 50 C16 42 8 52 12 58 C20 62 28 58 30 50 Z" fill="var(--side-leaf)" stroke="var(--side-outline)" stroke-width="2.5" stroke-linejoin="round"></path>`,
    `<path d="M44 84 C58 78 62 88 56 94 C48 96 44 90 44 84 Z" fill="var(--side-leaf)" stroke="var(--side-outline)" stroke-width="2.5" stroke-linejoin="round"></path>`,
    `<circle cx="22" cy="100" r="4.5" fill="var(--side-petal)" stroke="var(--side-outline)" stroke-width="2"></circle>`,
    `<circle cx="15" cy="95" r="4.5" fill="var(--side-petal)" stroke="var(--side-outline)" stroke-width="2"></circle>`,
    `<circle cx="15" cy="105" r="4.5" fill="var(--side-petal)" stroke="var(--side-outline)" stroke-width="2"></circle>`,
    `<circle cx="8" cy="100" r="4.5" fill="var(--side-petal)" stroke="var(--side-outline)" stroke-width="2"></circle>`,
    `<circle cx="15" cy="100" r="3.5" fill="var(--side-plaque)" stroke="var(--side-outline)" stroke-width="1.5"></circle>`,
  ].join(""),
);

export const COSMIC: Ornaments = {
  climbBadge: svg(
    18,
    18,
    "0 0 24 24",
    `<path d="${STAR_4}" fill="var(--side-petal)" stroke="var(--side-outline)" stroke-width="2" stroke-linejoin="round"></path>`,
  ),
  boardBadge: svg(
    20,
    16,
    "0 0 14 11",
    `<path d="${CROWN}" fill="var(--side-petal)" stroke="var(--side-outline)" stroke-width="1.5" stroke-linejoin="round"></path>`,
  ),
  cap: svg(
    78,
    52,
    "0 0 78 52",
    `<path d="${CLOUD}" fill="var(--side-petal)" stroke="var(--side-outline)" stroke-width="3" stroke-linejoin="round"></path>`,
  ),
  motes: [
    svg(14, 14, "0 0 24 24", `<path d="${STAR_4}" fill="var(--side-plaque)"></path>`),
    svg(9, 9, "0 0 24 24", `<path d="${STAR_4}" fill="var(--side-petal)"></path>`),
  ].join(""),
  // A game platform: light top, darker underside, the shape the plaques take.
  base: `<span class="tracker-base-slab" aria-hidden="true"></span>`,
  baseLabel: "Start",
  rail: `<span class="tracker-bar" aria-hidden="true"></span>`,
  you: svg(
    32,
    32,
    "0 0 24 24",
    `<path d="${STAR_5}" fill="var(--side-height)" stroke="var(--side-outline)" stroke-width="1.8" stroke-linejoin="round"></path>`,
  ),
  hanging: VINE,
  snowcap: "",
  icicles: "",
  nextBadge: svg(
    28,
    28,
    "0 0 28 28",
    [
      `<circle cx="14" cy="14" r="12" fill="var(--side-plaque)" stroke="var(--side-outline)" stroke-width="2.5"></circle>`,
      `<circle cx="14" cy="14" r="7" fill="var(--side-petal)" stroke="var(--side-outline)" stroke-width="2"></circle>`,
      `<circle cx="14" cy="14" r="2.6" fill="var(--side-outline)"></circle>`,
    ].join(""),
  ),
  latelyBadge: svg(16, 16, "0 0 16 16", CLOCK_FACE),
  kitIcon: BUBBLE_ICON,
  rulesBadge: svg(28, 28, "0 0 28 28", RULES_DISC),
  wrap: WRAP,
  fall: svg(40, 40, "0 0 40 40", FALL),
  thorns: svg(40, 40, "0 0 40 40", THORNS),
  foe: "/enemies/squid/idle.webp",
  seal: svg(
    22,
    22,
    "0 0 24 24",
    `<path d="${STAR_4}" fill="var(--side-plaque)" stroke="var(--side-outline)" stroke-width="2" stroke-linejoin="round"></path>`,
  ),
};

/* -------------------------------------------------------------- Yeti Jump */

/**
 * The rail, as a twisted rope.
 *
 * **A `<pattern>`, and no `viewBox`**, which is the whole trick: with no
 * viewBox the user space is CSS pixels, so the stripes tile at a fixed 11 px
 * whatever height the rail happens to be. A stretched viewBox would shear the
 * twist as the panel grew, and a `repeating-linear-gradient` - the obvious way
 * to write this - is on the brief's forbidden list, because a gradient on a
 * box beside the column cost a third of WebKit's frame rate the last time one
 * was measured.
 *
 * The id is namespaced: one edition is in force at a time, but a duplicate id
 * in a document is a bug waiting for the second one.
 */
const ROPE = `<svg class="tracker-rope" aria-hidden="true" focusable="false"><defs><pattern id="cj-rope" width="16" height="11" patternUnits="userSpaceOnUse" patternTransform="rotate(-20)"><rect width="16" height="11" fill="var(--side-rope-light)"></rect><rect y="6" width="16" height="5" fill="var(--side-rope-dark)"></rect></pattern></defs><rect x="1.5" y="1.5" width="13" height="100%" rx="6" fill="url(#cj-rope)" stroke="var(--side-outline)" stroke-width="3"></rect></svg>`;

export const YETI: Ornaments = {
  climbBadge: svg(
    18,
    18,
    "0 0 24 24",
    `<path d="${FLAKE}" fill="none" stroke="var(--side-outline)" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"></path>`,
  ),
  boardBadge: svg(
    20,
    16,
    "0 0 14 11",
    `<path d="${CROWN}" fill="var(--side-petal)" stroke="var(--side-outline)" stroke-width="1.5" stroke-linejoin="round"></path>`,
  ),
  cap: svg(
    78,
    52,
    "0 0 78 52",
    `<path d="${CLOUD}" fill="var(--side-petal)" stroke="var(--side-outline)" stroke-width="3" stroke-linejoin="round"></path>`,
  ),
  motes: [
    svg(
      14,
      14,
      "0 0 24 24",
      `<path d="M12 2 L12 22 M3.3 7 L20.7 17 M3.3 17 L20.7 7" fill="none" stroke="var(--side-plaque)" stroke-width="2.6" stroke-linecap="round"></path>`,
    ),
    svg(
      10,
      10,
      "0 0 24 24",
      `<path d="M12 2 L12 22 M3.3 7 L20.7 17 M3.3 17 L20.7 7" fill="none" stroke="var(--side-petal)" stroke-width="3" stroke-linecap="round"></path>`,
    ),
  ].join(""),
  // A mound of snow, which is what base camp stands on.
  base: svg(
    84,
    26,
    "0 0 84 26",
    `<path d="M3 23 C6 10 18 4 30 8 C38 1 52 2 58 9 C70 6 80 13 81 23 Z" fill="var(--side-petal)" stroke="var(--side-outline)" stroke-width="3" stroke-linejoin="round"></path>`,
  ),
  baseLabel: "Base camp",
  rail: ROPE,
  // Lofi's own snowball, which is also the first row of his field kit.
  you: `<img src="${SNOWBALL_ICON}" alt="" width="30" height="30" decoding="async">`,
  hanging: "",
  snowcap: `<svg class="snowcap" viewBox="0 0 200 18" preserveAspectRatio="none" aria-hidden="true" focusable="false"><path d="${SNOWCAP}" fill="var(--side-petal)" stroke="var(--side-outline)" stroke-width="2.5" stroke-linejoin="round" vector-effect="non-scaling-stroke"></path></svg>`,
  icicles: svg(
    34,
    12,
    "0 0 34 12",
    `<path d="${ICICLES}" fill="var(--side-frost)" stroke="var(--side-outline)" stroke-width="2" stroke-linejoin="round"></path>`,
  ),
  nextBadge: svg(
    30,
    28,
    "0 0 30 28",
    [
      `<path d="M2 26 L12 8 L17 16 L20 12 L28 26 Z" fill="var(--side-frost)" stroke="var(--side-outline)" stroke-width="2.4" stroke-linejoin="round"></path>`,
      `<path d="M9 13.5 L12 8 L15 13 L13 12 L11 14 Z" fill="var(--side-petal)" stroke="var(--side-outline)" stroke-width="1.6" stroke-linejoin="round"></path>`,
      `<path d="M12 8 L12 1 M12 1 L18 3 L12 5" fill="var(--side-plaque)" stroke="var(--side-outline)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"></path>`,
    ].join(""),
  ),
  latelyBadge: svg(16, 16, "0 0 16 16", CLOCK_FACE),
  kitIcon: SNOWBALL_ICON,
  rulesBadge: svg(28, 28, "0 0 28 28", RULES_DISC),
  wrap: WRAP,
  fall: svg(40, 40, "0 0 40 40", FALL),
  thorns: svg(40, 40, "0 0 40 40", THORNS),
  foe: "/enemies/robot/idle.webp",
  // Lofi himself, on the card that says a climb belongs to a wallet.
  seal: `<img src="/player/lofi_the_yeti/neutral.webp" alt="" width="34" height="44" decoding="async">`,
};

/**
 * Turns one of the strings above into nodes.
 *
 * **`DOMParser`, not `innerHTML`**, and the distinction is worth the two
 * lines: everything in this file is a literal in this file, but the panels'
 * own rule is that a name off the wire or out of storage is set as text and
 * never as markup (`text()` in `panels.ts`). Keeping the one place that does
 * parse markup to a named helper that only ever sees constants is what stops
 * the next person reaching for `innerHTML` with a band name in their hand.
 *
 * Returns an empty fragment for an empty string and for anything that will not
 * parse, so an ornament can never be the thing that stops a panel appearing.
 */
export const drawn = (markup: string): DocumentFragment => {
  const fragment = document.createDocumentFragment();
  if (markup === "") return fragment;
  try {
    const parsed = new DOMParser().parseFromString(`<body>${markup}</body>`, "text/html");
    for (const node of [...parsed.body.childNodes]) fragment.append(document.importNode(node, true));
  } catch {
    // An ornament is decoration. A panel with one fewer leaf on it is fine.
  }
  return fragment;
};
