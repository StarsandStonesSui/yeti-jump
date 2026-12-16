/**
 * A chunk source for tests and for generating the golden fixtures.
 *
 * The real server derives chunk keys with HMAC-SHA256 (amendment 4.1.4), which
 * core may not import. This derives them with the PRNG core already has, so the
 * fixtures can be regenerated anywhere with no crypto dependency and no node
 * built-ins. It is **documented and fixed**: the fixtures are only meaningful
 * if anyone can reproduce the keys that produced them.
 *
 *   words  = seedToWords(seed)                       the 32-char hex test seed
 *   rng    = xoshiro128**(words[0] ^ 0x9e3779b9 ^ chunkIndex,
 *                         words[1] ^ streamId,
 *                         words[2] ^ (chunkIndex * 2654435761 | 0),
 *                         words[3] | 1)
 *   key    = the next 16 bytes out of rng, four per draw, big-endian
 *
 * The xor of the golden-ratio constant into word 0 is there so that chunk 0 of
 * a seed does not produce the same words the seed itself would, which would
 * make a chunked column start identically to the old unchunked one and hide a
 * class of mistake.
 *
 * This is NOT the production derivation and must never be used as one: it is
 * reversible from a key, and the whole point of the real scheme is that it is
 * not.
 */
import {
  type Band,
  type BandDelivery,
  type ChunkData,
  type ChunkSource,
  type PickupWeights,
  ROWS_PER_CHUNK,
  STREAM_COUNT,
  Xoshiro128,
  seedToWords,
} from "../src/index.js";

/**
 * The band table the fixtures are generated against. It is a copy of
 * `@cosmic-jump/bands`, which core may not depend on; `bands.test.ts` in the
 * verifier asserts the two are identical, so a drift between them fails a test
 * rather than silently regenerating different fixtures.
 */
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
): Band => {
  const [a, b, c, d] = weights;
  const [p, s, r, h] = enemies;
  const [shoes, bub, halo, ray, rocket, bow, witch] = powerups;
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
      shoes + bub,
      shoes + bub + halo,
      shoes + bub + halo + ray,
      shoes + bub + halo + ray + rocket,
      shoes + bub + halo + ray + rocket + bow,
      shoes + bub + halo + ray + rocket + bow + witch,
    ],
  };
};

/**
 * Owner decision E, in the same groups @cosmic-jump/bands uses, with the two new
 * pickups taking their share from band 3 up (v1.5, decision G).
 *
 * These four arrays must match `@cosmic-jump/bands` entry for entry; the
 * verifier's `bands.test.ts` is what checks it.
 */
const SHOES_ONLY: PickupWeights = [50, 30, 20, 0, 0, 0, 0];
const WITH_RAY: PickupWeights = [40, 25, 15, 10, 10, 0, 0];
const MIDDLE: PickupWeights = [29, 20, 10, 12, 11, 10, 8];
const UPPER: PickupWeights = [25, 21, 8, 16, 12, 10, 8];

export const TEST_BANDS: readonly Band[] = [
  band([100, 0, 0, 0], 40, 78, 22, 240, 54, 15, [100, 0, 0, 0], 60, SHOES_ONLY, [0, 0, 0]),
  band([82, 18, 0, 0], 38, 78, 22, 240, 54, 25, [100, 0, 0, 0], 60, WITH_RAY, [0, 0, 0]),
  band([72, 18, 10, 0], 35, 78, 22, 240, 54, 40, [100, 0, 0, 0], 55, MIDDLE, [8, 0, 0]),
  band([64, 18, 12, 6], 32, 78, 22, 240, 54, 55, [60, 40, 0, 0], 55, MIDDLE, [8, 10, 0]),
  band([52, 28, 12, 8], 28, 78, 22, 210, 60, 70, [45, 30, 25, 0], 55, MIDDLE, [9, 12, 8]),
  band([70, 20, 6, 4], 55, 78, 22, 240, 54, 55, [45, 30, 25, 0], 50, UPPER, [10, 13, 9]),
  band([50, 30, 12, 8], 30, 78, 22, 180, 60, 90, [30, 25, 25, 20], 50, UPPER, [11, 15, 11]),
  band([44, 26, 14, 16], 28, 78, 22, 180, 60, 100, [25, 25, 25, 25], 50, UPPER, [13, 17, 12]),
  band([44, 28, 14, 14], 34, 88, 20, 164, 70, 110, [20, 25, 30, 25], 50, UPPER, [0, 18, 14]),
  band([38, 30, 16, 16], 40, 96, 18, 150, 70, 120, [15, 25, 30, 30], 50, UPPER, [0, 20, 15]),
];

/**
 * The same bands, with enemies on from the bottom and at a rate nothing could
 * miss.
 *
 * The shipped table starts enemies at band 3, a thousand metres up, and the
 * autopilot never climbs that far - so fixtures generated against it pin
 * nothing about enemies at all. This table exists to be hit. It is test data,
 * clearly labelled, and the golden cases that use it say which table they
 * were recorded against.
 */
export const TEST_BANDS_DENSE: readonly Band[] = TEST_BANDS.map((entry) => ({
  ...entry,
  enemyPerMille: 300,
  enemyCumulative: [25, 50, 75, 100] as const,
}));

/**
 * The same bands with pickups on from the bottom, at a rate nothing could miss
 * and with all five types in every band.
 *
 * The shipped table puts sixty pickups per thousand eligible rungs, so 400 rows
 * of a real column carry perhaps twenty - and band 1 places no Ray Gun and no
 * Rocket at all, so a fixture recorded against it would pin nothing about two
 * of the five. This table is what makes `fixtures/powerups.json` able to fail.
 *
 * Enemies are **off**, because a rung carrying an enemy carries no pickup
 * (decision D): leaving them on at 300 per thousand would hide most of what
 * this is recording behind the enemy stream's own placement.
 */
/**
 * Pickups **and** enemies, both turned up, so that a run meets a weapon
 * pickup and has something to shoot with it (Phase 3E).
 *
 * `TEST_BANDS_PICKUPS` turns enemies off on purpose - a rung with an enemy
 * carries no pickup, so leaving them on would hide placement behind the enemy
 * stream - and `TEST_BANDS_DENSE` places no pickups at all. Neither can
 * record what the Crossbow and the Tiny Witch actually do, because one needs
 * the pickup and the other needs a target: the witch fires only while an
 * enemy is in view (4.5.7).
 *
 * Squids, at two hit points, so a climb survives long enough to collect
 * several pickups rather than dying at the first Pug - the same reason the
 * solver's armed table uses them.
 */
export const TEST_BANDS_ARMOURY: readonly Band[] = TEST_BANDS.map((entry, index) => ({
  ...entry,
  enemyPerMille: 250,
  enemyCumulative: [0, 100, 100, 100] as const,
  powerupPerMille: 300,
  // Weighted towards the three weapon pickups, which are what this table
  // exists to record; bands 1 and 2 keep the five, as everywhere else, so
  // nothing about the shipped low bands is implied by it.
  powerupCumulative: (index < 2
    ? ([20, 40, 60, 80, 100, 100, 100] as const)
    : ([10, 20, 25, 50, 55, 80, 100] as const)) as PickupWeights,
}));

export const TEST_BANDS_PICKUPS: readonly Band[] = TEST_BANDS.map((entry, index) => ({
  ...entry,
  enemyPerMille: 0,
  powerupPerMille: 400,
  // **Bands 1 and 2 keep the five**, and bands 3 and up spread evenly over all
  // seven (v1.5). The shape has to follow the shipped table's, because Phase
  // 3E's ground rule 3 says bands 1 and 2 of `fixtures/powerups.json` stay
  // byte-identical - and a flat seven-way split in every band would change
  // which pickup every band-1 roll lands on.
  powerupCumulative: (index < 2
    ? ([20, 40, 60, 80, 100, 100, 100] as const)
    : ([15, 29, 43, 57, 71, 85, 100] as const)) as PickupWeights,
}));

export const TEST_SUMMIT_METRES = 5000;
export const TEST_SUMMIT_Y = -(TEST_SUMMIT_METRES * 10);
export const TEST_BAND_COUNT = TEST_BANDS.length;

/** The documented test key derivation. See the header. */
export const testChunkKey = (seed: string, chunkIndex: number, streamId: number): Uint8Array => {
  const words = seedToWords(seed);
  const rng = new Xoshiro128([
    ((words[0] ^ 0x9e3779b9 ^ chunkIndex) >>> 0) as number,
    ((words[1] ^ streamId) >>> 0) as number,
    ((words[2] ^ (Math.imul(chunkIndex, 2654435761) >>> 0)) >>> 0) as number,
    ((words[3] | 1) >>> 0) as number,
  ]);
  const key = new Uint8Array(16);
  for (let i = 0; i < 4; i += 1) {
    const value = rng.next();
    key[i * 4] = (value >>> 24) & 0xff;
    key[i * 4 + 1] = (value >>> 16) & 0xff;
    key[i * 4 + 2] = (value >>> 8) & 0xff;
    key[i * 4 + 3] = value & 0xff;
  }
  return key;
};

/**
 * Which bands a chunk's rows can fall in. The real server knows exactly,
 * because it generates the column; a test source cannot know before generating,
 * so it delivers a generous window around where the chunk is likely to be and
 * lets the column pick. Over-delivering is safe - the column only ever reads
 * the band a row actually lands in - and under-delivering throws loudly.
 */
const bandsForChunk = (chunkIndex: number, bands: readonly Band[]): BandDelivery[] => {
  // The tightest possible spacing is 56 px a row, the loosest 114.
  const lowest = Math.floor((chunkIndex * ROWS_PER_CHUNK * 56) / 5000);
  const highest = Math.ceil(((chunkIndex + 1) * ROWS_PER_CHUNK * 114) / 5000) + 1;
  const out: BandDelivery[] = [];
  for (let index = Math.max(0, lowest - 1); index <= highest; index += 1) {
    const entry = bands[Math.min(index, bands.length - 1)];
    if (entry) out.push({ index, band: entry });
  }
  return out;
};

export interface TestSourceOptions {
  readonly bands?: readonly Band[];
  /** Null leaves the column endless, as a client that has not reached the top sees it. */
  readonly summitMetres?: number | null;
  /** Chunks at or above this index are withheld, to exercise pausing. */
  readonly withholdFrom?: number;
}

export class TestChunkSource implements ChunkSource {
  readonly requested: number[] = [];
  private readonly bands: readonly Band[];
  private readonly summitMetres: number | null;
  private readonly withholdFrom: number;

  constructor(
    readonly seed: string,
    options: TestSourceOptions = {},
  ) {
    this.bands = options.bands ?? TEST_BANDS;
    this.summitMetres = options.summitMetres === undefined ? TEST_SUMMIT_METRES : options.summitMetres;
    this.withholdFrom = options.withholdFrom ?? Number.POSITIVE_INFINITY;
  }

  chunk(index: number): ChunkData | null {
    this.requested.push(index);
    if (index >= this.withholdFrom) return null;

    const keys: Uint8Array[] = [];
    for (let stream = 0; stream < STREAM_COUNT; stream += 1) keys.push(testChunkKey(this.seed, index, stream));

    // The terminal row is disclosed from the chunk where the summit could
    // first be reached, which is at the LOOSEST spacing: wider rows cover the
    // height in fewer rows, so they arrive at it sooner. Disclosing from the
    // tightest spacing instead would hand the column its ending long after it
    // had already generated past it.
    const terminal =
      this.summitMetres !== null && (index + 1) * ROWS_PER_CHUNK * 114 >= this.summitMetres * 10
        ? { y: -(this.summitMetres * 10), metres: this.summitMetres }
        : undefined;

    return {
      index,
      keys,
      bands: bandsForChunk(index, this.bands),
      ...(terminal ? { terminal } : {}),
    };
  }
}

/** The shorthand every test and the fixture generator uses. */
export const testSource = (seed: string, options?: TestSourceOptions): TestChunkSource =>
  new TestChunkSource(seed, options);
