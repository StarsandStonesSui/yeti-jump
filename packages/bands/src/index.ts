/**
 * The band table, the band identities and the summit height.
 *
 * This package exists so that the client cannot import them (amendment 4
 * section 4.2.2). A table of eleven bands tells its reader how many bands there
 * are, and the eleventh is the summit; shipping it to the browser would hide
 * the ending from a player while handing it to anyone who opened the bundle.
 * The server and the verifier read it, and deliver each band to the client only
 * when the player reaches it.
 *
 * It deliberately has **no dependency on `@cosmic-jump/core`**, even though core
 * declares the `Band` interface this data satisfies. Core's own dev scripts and
 * tests need this table, and a dependency here would make that a cycle.
 * TypeScript is structural, so the data below is assignable to `Band` without
 * either package importing the other.
 */

/**
 * A band's cumulative pickup weights: seven entries, ending at 100
 * (amendment 4.5, widened by v1.5's decision G).
 *
 * Declared here rather than imported from `@cosmic-jump/core`, for the reason the
 * header gives: this package may not depend on core. TypeScript is structural,
 * so this and core's `PickupWeights` are the same type without either package
 * importing the other, and the verifier's `bands.test.ts` asserts the two
 * tables are identical.
 */
export type PickupWeights = readonly [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
];

export interface BandParams {
  /** Cumulative weights over [STATIC, MOVING, BREAKABLE, VANISHING], ending at 100. */
  readonly cumulative: readonly [number, number, number, number];
  readonly springPerMille: number;
  readonly spacing: number;
  readonly jitter: number;
  readonly movePeriod: number;
  readonly moveRange: number;
  /**
   * How many of a band's eligible rows carry an enemy, per thousand. Eligible
   * means a static platform above row 5 (amendment 4.6, Phase 3A).
   */
  readonly enemyPerMille: number;
  /**
   * Cumulative weights over [Pug, Squid, Robot, Pug with Helmet], ending at
   * 100. A type with no weight does not appear in that band.
   */
  readonly enemyCumulative: readonly [number, number, number, number];
  /**
   * How many of a band's eligible rungs carry a pickup, per thousand. Eligible
   * means a durable rung above row 5 carrying no enemy (amendment 4.5, owner
   * decision D, Phase 3C).
   */
  readonly powerupPerMille: number;
  /**
   * Cumulative weights over [Spring Shoes, Bubble, Halo, Ray Gun, Rocket,
   * Crossbow, Tiny Witch], ending at 100. A pickup with no weight does not
   * appear in that band.
   *
   * Seven entries since amendment 4 v1.5's decision G. Bands 1 and 2 reach
   * 100 at the Rocket and repeat it twice, which is what keeps the two new
   * pickups out of them - and keeps those bands byte-identical in
   * `fixtures/powerups.json`.
   */
  readonly powerupCumulative: PickupWeights;
  /**
   * The share of this band's **rungs** that deflect, as a whole percentage
   * (amendment 4.4.1, Phase 3D, decision B). Zero in bands 1, 2 and 11, and
   * from v1.7's decision A **zero in bands 9 and 10** as well: at
   * `ANGLED_VX` 2.5 those two bands have two frames of reachability margin
   * and one, where the rule asks for three, so they carry no angled
   * platforms rather than a push the climber cannot recover from.
   *
   * A rate of 0 is a rate that never matches - the comparison is against two
   * digits of the type roll (4.4) - so a band without angled rungs costs no
   * draw, moves no row, and needs no case of its own anywhere.
   */
  readonly angledPerCent: number;
  /**
   * The share of this band's **half-steps** that are thorny, and the share
   * that are solid, as whole percentages (4.4.2, 4.4.3, decisions A and B).
   *
   * They partition one roll, thorny first, so the two together may not exceed
   * 100 - which at the shipped 20 and 15 they are nowhere near.
   */
  readonly thornyPerCent: number;
  readonly solidPerCent: number;
}

/**
 * What falls, drifts or blows in a band (amendment 1 section 6). It travels
 * with the band rather than sitting in a table in the client, because a table
 * with one row per band is the band count, and the band count is the one thing
 * the client may not have (amendment 4.2.2).
 */
export interface BandWeather {
  readonly kind: "mote" | "streak" | "rain" | "sleet" | "snow" | null;
  readonly count: number;
}

export interface BandIdentity {
  readonly name: string;
  readonly base: string;
  readonly accent: string;
  readonly accentAlt?: string;
  /** Null for the summit, whose only platform is drawn in code. */
  readonly platformSet: "green" | "arid" | "storm" | "ice" | null;
  readonly weather: BandWeather;
}

const band = (
  weights: readonly [number, number, number, number],
  springPerMille: number,
  spacing: number,
  jitter: number,
  movePeriod: number,
  moveRange: number,
  enemyPerMille = 0,
  enemies: readonly [number, number, number, number] = [0, 0, 0, 0],
  powerupPerMille = 0,
  powerups: PickupWeights = [0, 0, 0, 0, 0, 0, 0],
  newTypes: readonly [number, number, number] = [0, 0, 0],
): BandParams => {
  const [a, b, c, d] = weights;
  const [p, s, r, h] = enemies;
  const [shoes, bubble, halo, ray, rocket, bow, witch] = powerups;
  const [angled, thorny, solid] = newTypes;
  return {
    angledPerCent: angled,
    thornyPerCent: thorny,
    solidPerCent: solid,
    cumulative: [a, a + b, a + b + c, a + b + c + d],
    springPerMille,
    spacing,
    jitter,
    movePeriod,
    moveRange,
    enemyPerMille,
    enemyCumulative: [p, p + s, p + s + r, p + s + r + h],
    powerupPerMille,
    powerupCumulative: [
      shoes,
      shoes + bubble,
      shoes + bubble + halo,
      shoes + bubble + halo + ray,
      shoes + bubble + halo + ray + rocket,
      shoes + bubble + halo + ray + rocket + bow,
      shoes + bubble + halo + ray + rocket + bow + witch,
    ],
  };
};

/**
 * Power-up rates, per thousand eligible rungs, with weights over
 * [Spring Shoes, Bubble, Halo, Ray Gun, Rocket] (owner decision E, Phase 3C).
 *
 * Eligible means a durable rung - static or moving - above row 5 that carries
 * no enemy (decision D).
 *
 * Decision E also gives band 11 a rate, 40 with [35, 30, 15, 20, 0]. It has
 * nowhere to live and nothing to apply to: band 11 begins at the summit height,
 * and the summit row replaces the first rung that reaches it (amendment 2.1),
 * so the only row band 11 ever contains is the summit itself - which is not a
 * rung and carries no pickup. The number is recorded in the amendment rather
 * than in a table entry that could never be read.
 */
/**
 * The new platform types' rates, as a share of the rows they may occupy
 * (amendment 4.4, Phase 3D, decisions A and B). Angled is a share of the
 * band's **rungs**; thorny and solid are shares of its **half-steps**.
 *
 * Angled starts in band 3, thorny in band 4 and solid in band 5, so each one
 * is introduced on its own with nothing else new beside it. None of the three
 * appears in bands 1 or 2, which teach, or in band 11, whose only row is the
 * summit - and the summit is neither a rung the roll reaches nor a half-step.
 *
 * They cost no extra draws: all three are decided from the platform stream's
 * existing type roll (§4.4, and DECISIONS.md, "Phase 3D").
 */
const SHOES_ONLY: PickupWeights = [50, 30, 20, 0, 0, 0, 0];
const WITH_RAY: PickupWeights = [40, 25, 15, 10, 10, 0, 0];
/**
 * Bands 3 to 5 and 6 to 10, with the Crossbow at 10 and the Tiny Witch at 8
 * and the other five scaled to 82% of what they were (v1.5, decision G).
 *
 * The scaling is exact and the rounding is **largest remainder**, so the five
 * still sum to 82 and all seven to 100. Written as the final integers rather
 * than as an expression, because this is the table the amendment prints and a
 * computed one could not be read off against it.
 *
 *   MIDDLE was [35, 25, 12, 15, 13]; x 82/100 is
 *             [28.70, 20.50, 9.84, 12.30, 10.66]; floors sum to 79, and the
 *             three largest remainders (Halo .84, Shoes .70, Rocket .66) take
 *             the last three -> [29, 20, 10, 12, 11].
 *   UPPER  was [30, 25, 10, 20, 15]; x 82/100 is
 *             [24.60, 20.50, 8.20, 16.40, 12.30]; floors sum to 80, and the
 *             two largest remainders (Shoes .60, Bubble .50) take the last
 *             two -> [25, 21, 8, 16, 12].
 */
const MIDDLE: PickupWeights = [29, 20, 10, 12, 11, 10, 8];
const UPPER: PickupWeights = [25, 21, 8, 16, 12, 10, 8];

/** Height of each band, in metres. Not secret: it is visible from play. */
export const BAND_METRES = 500;

/** How many generated bands there are, before the summit. Secret. */
export const BAND_COUNT = 10;

/** The summit height, in metres. Secret: see amendment 4 section 4.2. */
export const SUMMIT_METRES = 5000;

/** The summit row's y, in whole pixels, negative upward. */
export const SUMMIT_Y = -(SUMMIT_METRES * 10);

/**
 * Amendment 1.1. The shape of this curve is deliberate and should be played
 * through several times before any value in it is changed:
 *
 * - Band 1 teaches: all static, no exceptions.
 * - Band 6 is a relief beat. It gets easier and springier straight after
 *   Thunderhead, on purpose.
 * - Enemies start in band 1, at about one row in seventy, and rise to one in
 *   eight at the top. Band 1 is a single Pug in a whole band: enough to teach
 *   that they exist while there is still nothing else going wrong. Each type
 *   joins a band or two after the last. Band 6 dips, because it is the relief
 *   beat and a relief beat with more enemies in it is not one. These are
 *   starting points, retuned once already.
 * - Bands 9 and 10 widen row spacing. That is the only difficulty lever here
 *   which is not platform mix, and it is what makes the top feel thin rather
 *   than merely busy. Spring rates rise alongside to keep them possible.
 * - **Bands 9 and 10 have no angled rungs** (v1.7, decision A). It is the
 *   same widened spacing that takes them away: the wider the rows, the fewer
 *   frames of air there are to recover a deflection in, and at 2.5 px/frame
 *   neither band has the three the rule asks for.
 */
export const BANDS: readonly BandParams[] = [
  //                                                     enemies: rate, [pug, squid, robot, helmet]          new types: [angled, thorny, solid]
  band([100, 0, 0, 0], 40, 78, 22, 240, 54, 15, [100, 0, 0, 0], 60, SHOES_ONLY, [0, 0, 0]), // 1 Dawn Meadow
  band([82, 18, 0, 0], 38, 78, 22, 240, 54, 25, [100, 0, 0, 0], 60, WITH_RAY, [0, 0, 0]), // 2 High Summer
  band([72, 18, 10, 0], 35, 78, 22, 240, 54, 40, [100, 0, 0, 0], 55, MIDDLE, [8, 0, 0]), // 3 Dust Season
  band([64, 18, 12, 6], 32, 78, 22, 240, 54, 55, [60, 40, 0, 0], 55, MIDDLE, [8, 10, 0]), // 4 Autumn Squall
  band([52, 28, 12, 8], 28, 78, 22, 210, 60, 70, [45, 30, 25, 0], 55, MIDDLE, [9, 12, 8]), // 5 Thunderhead
  band([70, 20, 6, 4], 55, 78, 22, 240, 54, 55, [45, 30, 25, 0], 50, UPPER, [10, 13, 9]), // 6 Above the Storm
  band([50, 30, 12, 8], 30, 78, 22, 180, 60, 90, [30, 25, 25, 20], 50, UPPER, [11, 15, 11]), // 7 First Frost
  band([44, 26, 14, 16], 28, 78, 22, 180, 60, 100, [25, 25, 25, 25], 50, UPPER, [13, 17, 12]), // 8 Blizzard
  band([44, 28, 14, 14], 34, 88, 20, 164, 70, 110, [20, 25, 30, 25], 50, UPPER, [0, 18, 14]), // 9 Stratosphere
  band([38, 30, 16, 16], 40, 96, 18, 150, 70, 120, [15, 25, 30, 30], 50, UPPER, [0, 20, 15]), // 10 Aurora
];

/**
 * Amendment 1.5, amended by amendment 4 section 4.2.3: band 11 was called
 * "Summit", which announced the ending in the one place a player is guaranteed
 * to look. It is now "Starfield".
 */
export const BAND_IDENTITIES: readonly BandIdentity[] = [
  { name: "Dawn Meadow", base: "#4A5038", accent: "#E8C36A", platformSet: "green", weather: { kind: "mote", count: 30 } },
  { name: "High Summer", base: "#5A5226", accent: "#FFD98A", platformSet: "green", weather: { kind: "mote", count: 20 } },
  { name: "Dust Season", base: "#5A4326", accent: "#E8A54B", platformSet: "arid", weather: { kind: "streak", count: 50 } },
  { name: "Autumn Squall", base: "#3E4436", accent: "#C9723A", platformSet: "arid", weather: { kind: "rain", count: 60 } },
  { name: "Thunderhead", base: "#242C33", accent: "#7FD4E8", platformSet: "storm", weather: { kind: "rain", count: 80 } },
  { name: "Above the Storm", base: "#3A4C5E", accent: "#F2E2C4", platformSet: "green", weather: { kind: "mote", count: 8 } },
  { name: "First Frost", base: "#2A3A42", accent: "#A8DCE8", platformSet: "ice", weather: { kind: "sleet", count: 50 } },
  { name: "Blizzard", base: "#1C2733", accent: "#F2F6FA", platformSet: "storm", weather: { kind: "snow", count: 100 } },
  { name: "Stratosphere", base: "#171C2E", accent: "#FF9E6B", platformSet: "ice", weather: { kind: "mote", count: 15 } },
  { name: "Aurora", base: "#0E0B1C", accent: "#5CE8B0", accentAlt: "#B57FE8", platformSet: "ice", weather: { kind: null, count: 0 } },
  // The summit's only platform is the bar, drawn in code, so it needs no set.
  { name: "Starfield", base: "#050508", accent: "#FFC24B", platformSet: null, weather: { kind: null, count: 0 } },
];

/** Band index for an altitude in metres, clamped to the generated bands. */
export const bandIndexForMetres = (metres: number): number => {
  const index = Math.floor(metres / BAND_METRES);
  if (index <= 0) return 0;
  return index > BAND_COUNT ? BAND_COUNT : index;
};

/** Band index for a row's y in whole pixels. Never the player's position. */
export const bandIndexForY = (y: number): number => {
  const index = Math.floor(-y / (BAND_METRES * 10));
  // <= 0 rather than < 0: Math.floor(-0) is -0, which is not less than zero.
  if (index <= 0) return 0;
  return index > BAND_COUNT - 1 ? BAND_COUNT - 1 : index;
};

export const bandAt = (index: number): BandParams =>
  BANDS[Math.max(0, Math.min(BANDS.length - 1, index))] as BandParams;

/**
 * Where a band's scene art lives under `packages/client/public/scene`
 * (amendment 4.2.2).
 *
 * These are deliberately opaque and deliberately not in order. Sequential
 * `b01.json … b11.json` names are themselves a disclosure: anyone could ask
 * for `b12.json`, get a 404, and know there are eleven bands and therefore
 * where the climb ends. A client is told its band's name only when it reaches
 * that band, with the chunk that carries it.
 *
 * They are fixed strings rather than a hash of the index, because a hash with
 * a known input is a name anyone can compute, and the salt that stopped that
 * would have to live somewhere anyway. Changing one means moving files; adding
 * a band means adding one.
 */
export const SCENE_SLUGS: readonly string[] = [
  "2007b1e372b4",
  "60f4b8f5bd04",
  "b1db28eebfc9",
  "216849b26489",
  "ffcbbc1af20d",
  "07d13e5c0870",
  "25c5805841e5",
  "e11cd0712026",
  "11c3caec9d20",
  "5a5deef3108a",
  "de9ffc8847b1",
];

export const sceneSlug = (index: number): string => {
  const slug = SCENE_SLUGS[index];
  if (slug === undefined) throw new Error(`no scene slug for band ${index}`);
  return slug;
};
