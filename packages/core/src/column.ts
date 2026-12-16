/**
 * The column generator (spec 3.2, 3.3, 3.6; amendments 1, 2 and 4).
 *
 * Rows are produced lazily, strictly in ascending row order. Each row consumes
 * EXACTLY its stream's fixed number of PRNG outputs, in a fixed order, whether
 * or not each one is used. The stream position after row i within a chunk is
 * always (i - firstRowOfChunk + 1) x DRAWS_PER_ROW[stream].
 *
 * Amendment 4: the column is generated a chunk at a time. Each chunk reseeds
 * every stream from its own keys; the carried generator state - the ladder
 * anchor, whether the previous row was destructible, and whether the summit has
 * been reached - crosses chunk boundaries, so a chunk continues the column
 * rather than standing alone.
 */
import {
  type ChunkData,
  type ChunkSource,
  DRAWS_PER_ROW,
  STREAM_COUNT,
  STREAM_ENEMIES,
  STREAM_PLATFORMS,
  STREAM_POWERUPS,
  chunkOf,
} from "./chunks.js";
import {
  type Band,
  MOVE_PHASE_STRIDE,
  PLATFORM_W,
  WORLD_W,
  bandIndexForY,
} from "./constants.js";
import { type EnemyType, ENEMY_TYPE_COUNT, enemyFitsClear } from "./enemies.js";
import { PowerUp, pickPowerUp } from "./powerups.js";
import { Xoshiro128, makeRngFromKey } from "./prng.js";

export const PlatformType = {
  STATIC: 0,
  MOVING: 1,
  BREAKABLE: 2,
  VANISHING: 3,
  SUMMIT: 4,
  /** Landing on one ends the run (amendment 4.4.2). Half-steps only. */
  THORNY: 5,
  /** Cannot be passed from below (4.4.3). Half-steps only. */
  SOLID: 6,
} as const;
export type PlatformType = (typeof PlatformType)[keyof typeof PlatformType];

/** An enemy standing on half of a row (amendment 4.6). */
export interface RowEnemy {
  readonly type: EnemyType;
  /** 0 is the left half of the platform, 1 the right. */
  readonly side: 0 | 1;
}

export interface Row {
  readonly index: number;
  /** Top edge, whole pixels, negative upward. */
  readonly y: number;
  /** Left edge at rest, whole pixels. */
  readonly x: number;
  /** Whole pixels. The summit spans the world; everything else is PLATFORM_W. */
  readonly width: number;
  readonly type: PlatformType;
  readonly spring: boolean;
  /** Movement constants for this row's band, so platformX stays a pure function. */
  readonly movePeriod: number;
  readonly moveRange: number;
  /** Null when the row is clear. Only static platforms above row 5 carry one. */
  readonly enemy: RowEnemy | null;
  /**
   * The pickup standing on this rung, or `PowerUp.NONE` (amendment 4.5).
   *
   * A value rather than an object, because a pickup has no side and no state
   * of its own: whether it has been taken lives in the Column beside
   * `destroyed`, keyed by row index, so the row stays the immutable record of
   * what the seed generated.
   */
  readonly pickup: PowerUp;
  /**
   * Which way this rung deflects a bounce: -1 left, 1 right, 0 not angled
   * (amendment 4.4.1).
   *
   * **A field beside the type rather than a type of its own**, because a
   * replacement type would stop a moving rung moving - `platformX` reads
   * `type === MOVING` - and that would move a platform, which Phase 3D's
   * ground rule 3 forbids outright. As a field, a rung keeps whatever it was
   * and gains a push, and the deflection applies to the band's rungs rather
   * than only to its static ones, which is the population decision B states
   * the rate against.
   *
   * The direction is fixed here, when the row is generated, so the same
   * platform always deflects the same way and nothing a player does draws
   * from a stream (ground rule 4).
   */
  readonly angled: -1 | 0 | 1;
}

/** Rows 0-5 are forced to STATIC with no spring, to give a clean start. */
export const FORCED_STATIC_ROWS = 5;

const pickType = (roll: number, cumulative: readonly [number, number, number, number]): PlatformType => {
  if (roll < cumulative[0]) return PlatformType.STATIC;
  if (roll < cumulative[1]) return PlatformType.MOVING;
  if (roll < cumulative[2]) return PlatformType.BREAKABLE;
  return PlatformType.VANISHING;
};

/**
 * A row that is still there after it has been touched. The ladder is made of
 * these, and the climb never depends on anything else.
 *
 * **THORNY and SOLID are deliberately not durable.** They replace a
 * breakable or a vanishing row, which are half-steps, and a half-step is
 * where amendment 4.4 puts them. Keeping them out of this predicate is what
 * makes the substitution free: the y a row is placed at, the ladder anchor
 * and "two destructible rows never follow one another" are all decided from
 * durability, so a type that swaps inside the same class moves nothing.
 */
const isDurable = (type: PlatformType): boolean =>
  type === PlatformType.STATIC || type === PlatformType.MOVING || type === PlatformType.SUMMIT;

/**
 * Whether a type is a **rung**: one of the rows the climb depends on, placed
 * a full step above the one below it.
 *
 * Exported because Phase 3D split two ideas that used to be the same one.
 * Until v1.4, "survives being touched" and "is a rung" picked out exactly the
 * same rows, so anything that wanted one could test for the other - which
 * several tests did, by listing BREAKABLE and VANISHING. A thorny or a solid
 * half-step survives being touched and is still a half-step, so that listing
 * is now wrong wherever it appears. This is the predicate to ask instead.
 */
export const isRung = (type: PlatformType): boolean => isDurable(type);

/** Whether a type is a half-step: the optional rows offered between rungs. */
export const isHalfStep = (type: PlatformType): boolean => !isDurable(type);

/**
 * Half a step's worth of the type roll, reused for the new types (4.4).
 *
 * The three new types "are extra outcomes of the existing type roll and cost
 * no extra draws" (Phase 3D, decision B). The low two digits of that draw
 * already choose between static, moving, breakable and vanishing, so the next
 * two digits choose whether the row is also angled, thorny or solid. Same
 * draw, different digits - which is what buys the new types without moving a
 * single platform, and without changing the mix of the four old ones.
 */
const newTypeRoll = (uType: number): number => Math.trunc(uType / 100) % 100;

/**
 * Which way an angled rung pushes, from a bit of the jitter draw that the
 * spacing never reaches: jitter is at most 22, so the roll uses six low bits
 * and bit 24 is free. Fixed at generation (ground rule 4).
 */
const deflectionOf = (uJitter: number): -1 | 1 => (((uJitter >>> 24) & 1) === 0 ? -1 : 1);

/** Whether two spans of whole pixels overlap around the cylinder. */
const spansOverlap = (aLeft: number, aWidth: number, bLeft: number, bWidth: number): boolean => {
  for (const offset of [-WORLD_W, 0, WORLD_W]) {
    const left = bLeft + offset;
    if (left < aLeft + aWidth && left + bWidth > aLeft) return true;
  }
  return false;
};

/**
 * Which enemy a roll of 0-99 lands on, or null when the band has none. The
 * cumulative table is the same shape as the platform one, so a band that
 * leaves a type at zero simply never produces it.
 */
const pickEnemy = (
  roll: number,
  cumulative: readonly [number, number, number, number],
): EnemyType | null => {
  for (let type = 0; type < ENEMY_TYPE_COUNT; type += 1) {
    if (roll < (cumulative[type] as number)) return type as EnemyType;
  }
  return null;
};

export class Column {
  private readonly rows: Row[] = [];
  private summitReached = false;
  /** y of the last indestructible row: the top of the ladder so far. */
  private anchorY = 0;
  /**
   * The whole span the anchor rung can occupy, in whole pixels: its left edge
   * and its width, widened by a moving rung's travel either way.
   *
   * Only 4.4.3 needs this. A solid half-step may not cover the path up from
   * the rung the player bounced off, and the rung above has not been
   * generated yet when the half-step is made - so the test is against the
   * rung below, which is the one the path starts on. See `generateNext`.
   */
  private anchorLeft = 0;
  private anchorWidth = PLATFORM_W;
  /**
   * Whether the row just emitted was a half-step. Two never follow one
   * another: both would be offered half a step above the same anchor and
   * could land on top of each other.
   *
   * It was called `previousDestructible` until Phase 3D, when a half-step
   * that is not destructible - thorny, solid - became possible and the two
   * words stopped meaning the same thing.
   */
  private previousHalfStep = false;

  /** The chunk whose keys the streams currently hold, or -1 before the first. */
  private loadedChunk = -1;
  private streams: Xoshiro128[] = [];
  /** Band parameters accumulated from every chunk delivered so far. */
  private readonly bands = new Map<number, Band>();
  /**
   * Every band index generation has looked up. Observation only: nothing in
   * generation reads it, so it cannot move a row. The server uses it to decide
   * exactly which bands a chunk must carry (amendment 4.2.2) - it generates the
   * chunk itself and then delivers precisely the bands generating it turned out
   * to need, rather than a guessed window that would leak how many bands lie
   * above.
   */
  private readonly seenBands = new Set<number>();
  /** The summit, once a chunk has disclosed it. Null until then. */
  private terminalY: number | null = null;
  private terminalMetres: number | null = null;

  /**
   * Destroyed rows, keyed by integer row index. This map may be READ by key and
   * WRITTEN, but never iterated anywhere that affects simulation results
   * (spec 3.6). Rendering may iterate it; the core may not.
   */
  private readonly destroyed = new Map<number, true>();

  /**
   * Robots part-way through a punch: row index to the frame it armed on and
   * the way it swung.
   *
   * This is per-enemy memory, which amendment 4.6 says an enemy must not have.
   * The owner took that decision deliberately in Phase 3A: a wind-up that
   * begins when the player comes near cannot be recovered from the current
   * state, because the start was an event. It is deterministic and replayable
   * all the same - the verifier replays the same frames in the same order -
   * and it is never iterated, only read and written by key, so spec 3.6 still
   * holds. Entries expire by age rather than by sweeping the map.
   */
  private readonly armed = new Map<number, { frame: number; direction: -1 | 1 }>();

  /**
   * Phase 3B's per-enemy state, under the same rule as `destroyed` and
   * `armed`: **read and written by key, never iterated by the core.** The
   * render-only views below are the single exception, and they are named so
   * that calling one from the core reads as the mistake it would be.
   *
   * `damage` is hit points taken, `defeated` the frame an enemy was killed on,
   * and `hitBy` the frame the swing or barrier activation that last hit it
   * began - which is all "once per activation" needs to be, since one action
   * cannot begin twice on the same frame.
   */
  private readonly damage = new Map<number, number>();
  private readonly defeated = new Map<number, number>();
  private readonly hitBy = new Map<number, number>();

  /**
   * Phase 3C, under the same rule: pickups already taken, keyed by row index.
   * A collected pickup is gone and never comes back (owner decision A), so one
   * bit per row is the whole of it.
   */
  private readonly collected = new Map<number, true>();

  /**
   * How many of each enemy type the run has defeated, indexed by type. An
   * array of four counters rather than anything derived from `defeated`,
   * because deriving it would mean iterating a Map and culled rows are gone
   * by the time anyone asks. The verifier stores it per run (Phase 3B, M3).
   */
  private readonly defeatsByType = [0, 0, 0, 0];

  /**
   * Enemies destroyed by a Halo rescue, counted apart from weapon defeats
   * (amendment 4 v1.4, decision H). Not by type: what the decision asks to
   * store is how often insurance did the killing.
   */
  private haloDefeatCount = 0;

  /**
   * How many of each pickup the run has taken, indexed by `PowerUp` id, so
   * index 0 is always zero. Six counters rather than anything derived from
   * `collected`, for the same two reasons as `defeatsByType`: deriving it
   * would mean iterating a Map, and the rows are culled by the time the
   * verifier asks (Phase 3C).
   */
  private readonly takenByType = [0, 0, 0, 0, 0, 0];

  constructor(private readonly source: ChunkSource) {}

  /** Highest row index generated so far, or -1 when none. */
  get topIndex(): number {
    return this.rows.length - 1;
  }

  /** True once the summit row has been emitted. No row is ever generated above it. */
  get complete(): boolean {
    return this.summitReached;
  }

  /** The summit height in metres, once disclosed; null while it is still secret. */
  get summitMetres(): number | null {
    return this.terminalMetres;
  }

  /**
   * Outputs drawn from one stream **since the current chunk was loaded**, for
   * the stream-alignment tests. Alignment is a per-chunk property now: every
   * chunk reseeds, so a stream's position depends only on how far into the
   * chunk the row is, not on how far up the column it is.
   */
  streamDraws(stream: number): number {
    return this.streams[stream]?.count ?? 0;
  }

  /** The chunk whose keys are loaded, or -1 before the first. */
  get currentChunk(): number {
    return this.loadedChunk;
  }

  /** Band indices looked up so far. See `seenBands`. Never read by generation. */
  get bandsSeen(): ReadonlySet<number> {
    return this.seenBands;
  }

  rowAt(index: number): Row {
    const row = this.rows[index];
    if (row === undefined) throw new Error(`row ${index} not generated`);
    return row;
  }

  isDestroyed(index: number): boolean {
    return this.destroyed.get(index) === true;
  }

  /**
   * Whether this row's pickup has been taken (amendment 4.5, owner decision A).
   *
   * Read and written by key, never iterated, like `destroyed` and the enemy
   * damage beside it: a Map's iteration order is insertion order, and a
   * simulation that read it would depend on the order the player happened to
   * touch things in.
   */
  isCollected(index: number): boolean {
    return this.collected.get(index) === true;
  }

  /**
   * Takes this row's pickup. A collected pickup is gone (decision A).
   *
   * The pickup is passed rather than read back from the row, because the
   * caller has already decided which pickup was actually taken: an ignored
   * Halo never reaches here at all.
   */
  collect(index: number, pickup: PowerUp): void {
    this.collected.set(index, true);
    this.takenByType[pickup] = (this.takenByType[pickup] ?? 0) + 1;
  }

  /** Pickups taken so far, indexed by `PowerUp` id. A copy, so nobody can write it. */
  pickupsTaken(): readonly number[] {
    return [...this.takenByType];
  }

  /** For the renderer and the verifier's per-run record, not the simulation. */
  collectedIndices(): number[] {
    return [...this.collected.keys()].sort((a, b) => a - b);
  }

  destroy(index: number): void {
    this.destroyed.set(index, true);
  }

  /** When a robot on this row began its punch, and which way. */
  robotArmed(index: number): { frame: number; direction: -1 | 1 } | undefined {
    return this.armed.get(index);
  }

  /** Starts a robot's punch. Re-arming an expired one simply overwrites it. */
  armRobot(index: number, frame: number, direction: -1 | 1): void {
    this.armed.set(index, { frame, direction });
  }

  /** Render-only view of the destroyed set. Never call this from the core. */
  destroyedIndices(): number[] {
    return [...this.destroyed.keys()];
  }

  // --- Enemy damage (Phase 3B) ----------------------------------------------

  /** Hit points this row's enemy has taken. */
  enemyDamage(index: number): number {
    return this.damage.get(index) ?? 0;
  }

  /** The frame this row's enemy was defeated on, or undefined if it lives. */
  enemyDefeated(index: number): number | undefined {
    return this.defeated.get(index);
  }

  /**
   * A defeated enemy stops touching the player, stops being a target, and -
   * if it is a Robot - loses its glove mid-punch. One lookup, so every one of
   * those reads the same answer.
   */
  isEnemyDefeated(index: number): boolean {
    return this.defeated.has(index);
  }

  /**
   * Takes `amount` off this row's enemy and returns true if that defeated it.
   *
   * It takes the hit points rather than looking them up, because hit points
   * are a fact about an enemy type and this class knows about rows. Damage on
   * an already-defeated enemy is ignored rather than accumulating, so a
   * piercing projectile and a barrier cannot both claim the same kill.
   */
  damageEnemy(
    index: number,
    amount: number,
    hitPoints: number,
    frame: number,
    type: EnemyType,
  ): boolean {
    if (this.defeated.has(index)) return false;
    const taken = (this.damage.get(index) ?? 0) + amount;
    this.damage.set(index, taken);
    if (taken < hitPoints) return false;
    this.defeated.set(index, frame);
    this.defeatsByType[type] = (this.defeatsByType[type] ?? 0) + 1;
    return true;
  }

  /** Defeats so far, indexed by enemy type. A copy, so nobody can write it. */
  defeats(): readonly number[] {
    return [...this.defeatsByType];
  }

  /**
   * An enemy destroyed by a Halo rescue rather than by a weapon (amendment 4
   * v1.4, decision H).
   *
   * It takes no damage and no hit points: the rescue is not a hit, it is the
   * enemy being removed from the world on the frame the player is saved. So
   * it is marked defeated directly, which is what makes it stop touching the
   * player, stop being a target and play its defeat frame - and it is
   * **counted apart from weapon defeats**, as the decision asks, because a
   * kill the player earned and one their insurance paid for are different
   * numbers and the leaderboard will want to tell them apart.
   *
   * An enemy already defeated is left alone, so two striking hazards on one
   * row cannot be counted twice.
   */
  defeatByHalo(index: number, frame: number): boolean {
    if (this.defeated.has(index)) return false;
    this.defeated.set(index, frame);
    this.haloDefeatCount += 1;
    return true;
  }

  /** Enemies destroyed by Halo rescues this run. */
  get haloDefeats(): number {
    return this.haloDefeatCount;
  }

  /**
   * Whether an action that began on `actionStart` has already hit this enemy.
   * This is the whole of "once per activation" for the barrier and "once per
   * swing" for the sword: an action cannot begin twice on one frame, so the
   * frame it began on identifies it.
   */
  wasHitBy(index: number, actionStart: number): boolean {
    return this.hitBy.get(index) === actionStart;
  }

  markHitBy(index: number, actionStart: number): void {
    this.hitBy.set(index, actionStart);
  }

  /** Render-only view of the defeated set. Never call this from the core. */
  defeatedIndices(): number[] {
    return [...this.defeated.keys()];
  }

  /** Render-only: how hurt an enemy looks. Never call this from the core. */
  damageTaken(index: number): number {
    return this.damage.get(index) ?? 0;
  }

  /**
   * Generates rows up to and including `index`, stopping early if the chunk a
   * row needs has not arrived.
   *
   * Returns true when every row up to `index` exists (or the summit was reached
   * first). Returns false when it is waiting for a chunk - the caller pauses,
   * and nothing has been left half-generated, because a row is only ever
   * appended once all of its inputs are in hand.
   */
  ensureRow(index: number): boolean {
    while (this.rows.length <= index && !this.summitReached) {
      if (!this.loadChunkFor(this.rows.length)) return false;
      this.rows.push(this.generateNext());
    }
    return true;
  }

  /** True when the chunk containing `rowIndex` is available. */
  hasChunkFor(rowIndex: number): boolean {
    const wanted = chunkOf(rowIndex);
    return wanted === this.loadedChunk || this.source.chunk(wanted) !== null;
  }

  /**
   * Makes `rowIndex`'s chunk the loaded one, reseeding every stream from its
   * keys. Returns false when the chunk has not arrived.
   */
  private loadChunkFor(rowIndex: number): boolean {
    const wanted = chunkOf(rowIndex);
    if (wanted === this.loadedChunk) return true;

    const data = this.source.chunk(wanted);
    if (data === null) return false;
    this.adopt(data);
    return true;
  }

  private adopt(data: ChunkData): void {
    if (data.keys.length !== STREAM_COUNT) {
      throw new Error(`chunk ${data.index} has ${data.keys.length} keys, expected ${STREAM_COUNT}`);
    }
    // Reseeding is the whole of a chunk boundary. The ladder anchor, the
    // previous row's type and the summit flag are untouched, so the column
    // continues rather than restarting.
    this.streams = data.keys.map((key) => makeRngFromKey(key));
    for (const delivery of data.bands) this.bands.set(delivery.index, delivery.band);
    if (data.terminal !== undefined) {
      this.terminalY = data.terminal.y;
      this.terminalMetres = data.terminal.metres;
    }
    this.loadedChunk = data.index;
  }

  private bandFor(y: number): Band {
    const index = bandIndexForY(y);
    this.seenBands.add(index);
    const band = this.bands.get(index);
    if (band === undefined) {
      // The chunk source is required to deliver every band its rows can fall
      // in. Guessing one would silently generate a different column.
      throw new Error(`chunk ${this.loadedChunk} did not deliver band ${index}`);
    }
    return band;
  }

  /**
   * Current-frame left edge of a row's platform, whole pixels, wrapped into
   * [0, WORLD_W). A pure function of (rowIndex, frame) - never accumulated.
   */
  platformX(row: Row, frame: number): number {
    if (row.type !== PlatformType.MOVING) return row.x;

    const period = row.movePeriod;
    const range = row.moveRange;
    const phase = (frame + row.index * MOVE_PHASE_STRIDE) % period;
    const half = period / 2;
    const tri = phase < half ? phase : period - phase;
    // Swings a full range either side of the row's home position. The base
    // spec wrote this with a factor of two, which halved the travel and left
    // the platform always to the left of home; the range the band table asks
    // for is the one it now gets. See DECISIONS.md.
    const offset = Math.trunc((tri * range * 4) / period) - range;

    let x = row.x + offset;
    if (x < 0) x += WORLD_W;
    else if (x >= WORLD_W) x -= WORLD_W;
    return x;
  }

  private generateNext(): Row {
    const index = this.rows.length;

    // Every stream draws its fixed count, in stream order, before anything is
    // decided. The enemy and power-up draws are discarded until Phase 3; taking
    // them now is what stops Phase 3 moving a single platform.
    const draws: number[][] = [];
    for (let stream = 0; stream < STREAM_COUNT; stream += 1) {
      const rng = this.streams[stream];
      if (rng === undefined) throw new Error(`stream ${stream} not seeded`);
      const count = DRAWS_PER_ROW[stream] as number;
      const taken: number[] = [];
      for (let i = 0; i < count; i += 1) taken.push(rng.next());
      draws.push(taken);
    }

    const platform = draws[STREAM_PLATFORMS] as number[];
    const uJitter = platform[0] as number;
    const uX = platform[1] as number;
    const uType = platform[2] as number;
    const uSpring = platform[3] as number;

    // Spacing is measured from the anchor - the last indestructible row - not
    // from whatever row happened to be emitted last. A destructible row does
    // not move the anchor, so the next rung is a full step above the same place
    // the destructible one was offered from, and the ladder keeps its spacing
    // whether or not anything in between survives.
    const from = this.bandFor(this.anchorY);
    const spacing = from.spacing + (uJitter % (from.jitter * 2 + 1)) - from.jitter;
    const rung = index === 0 ? 0 : this.anchorY - spacing;

    // Amendment 2.1: the summit replaces the first row that would reach or pass
    // it. Judged on the rung, so the summit lands on the ladder rather than on
    // a half-step that may not be there. The height arrives with a chunk; until
    // one discloses it, the column has no end in it.
    if (index > 0 && this.terminalY !== null && rung <= this.terminalY) {
      this.summitReached = true;
      this.anchorY = this.terminalY;
      this.anchorLeft = 0;
      this.anchorWidth = WORLD_W;
      this.previousHalfStep = false;
      return {
        index,
        y: this.terminalY,
        x: 0,
        width: WORLD_W,
        type: PlatformType.SUMMIT,
        spring: false,
        movePeriod: 0,
        moveRange: 0,
        enemy: null,
        pickup: PowerUp.NONE,
        angled: 0,
      };
    }

    const own = this.bandFor(rung);
    const x = uX % (WORLD_W - PLATFORM_W);
    let type = pickType(uType % 100, own.cumulative);

    // Two destructible rows never follow one another: both would be offered
    // half a step above the same anchor and could land on top of each other.
    // The roll is squeezed into the indestructible part of the table rather
    // than forced to STATIC, so the static-to-moving ratio the band asks for
    // survives the substitution.
    if (this.previousHalfStep && !isDurable(type)) {
      type = pickType(Math.trunc(((uType % 100) * own.cumulative[1]) / 100), own.cumulative);
    }

    let spring = uSpring % 1000 < own.springPerMille && type === PlatformType.STATIC;

    if (index <= FORCED_STATIC_ROWS) {
      type = PlatformType.STATIC;
      spring = false;
    }

    const durable = isDurable(type);
    // Half a step, so that losing it leaves the ladder untouched.
    const y = index === 0 ? 0 : durable ? rung : this.anchorY - (spacing >> 1);

    // The three new types, decided from the second two digits of the same
    // type roll (amendment 4.4, decisions A and B). Every one of them is a
    // substitution inside its own durability class, so nothing below this
    // point - the y above, the anchor, the ladder rule - can move.
    const uNew = newTypeRoll(uType);
    let angled: -1 | 0 | 1 = 0;
    if (index > FORCED_STATIC_ROWS && durable && uNew < own.angledPerCent) {
      angled = deflectionOf(uJitter);
    }
    if (index > FORCED_STATIC_ROWS && !durable) {
      if (uNew < own.thornyPerCent) {
        type = PlatformType.THORNY;
      } else if (uNew < own.thornyPerCent + own.solidPerCent && this.solidFits(x)) {
        type = PlatformType.SOLID;
      }
    }

    if (durable) {
      this.anchorY = y;
      this.anchorLeft = x;
      // A moving rung swings a full range either side of home (`platformX`),
      // so the span the player can bounce from is that much wider.
      this.anchorWidth = type === PlatformType.MOVING ? PLATFORM_W + own.moveRange * 2 : PLATFORM_W;
      if (type === PlatformType.MOVING) this.anchorLeft = x - own.moveRange;
    }
    this.previousHalfStep = !durable;

    // Enemies come only from the enemy stream, whose three draws were already
    // being taken and thrown away in Phase 2 - which is why adding them
    // cannot move a platform. They stand on static platforms only, above the
    // forced-static opening rows, so the climb never opens with a hazard and
    // a moving, breakable or vanishing row never carries one.
    //
    // **An angled rung carries no enemy** (Phase 3D, settled with 4.4): the
    // bounce throws the climber sideways at 3 px a frame, and asking them to
    // dodge from a platform that moves them is asking for a death they could
    // not have avoided. The draws are consumed either way.
    //
    // **And no enemy behind a fore column** (amendment 4 v1.6, decision A):
    // the framing art covers FORE_CLEAR px of each side of the screen, and an
    // enemy under one is an enemy the player cannot see. The drawn side is
    // taken if the whole body fits in the clear centre; if it does not, the
    // other half of the SAME platform is taken if that fits; and if neither
    // does, the row carries no enemy. Nothing is re-rolled and no draw is
    // skipped, so the stream's position after this row is what it always was.
    const enemyRolls = draws[STREAM_ENEMIES] as number[];
    let enemy: RowEnemy | null = null;
    if (index > FORCED_STATIC_ROWS && type === PlatformType.STATIC && angled === 0) {
      if ((enemyRolls[0] as number) % 1000 < own.enemyPerMille) {
        const kind = pickEnemy((enemyRolls[1] as number) % 100, own.enemyCumulative);
        if (kind !== null) {
          const drawn = ((enemyRolls[2] as number) & 1) as 0 | 1;
          const other = (drawn === 0 ? 1 : 0) as 0 | 1;
          if (enemyFitsClear(x, kind, drawn)) enemy = { type: kind, side: drawn };
          else if (enemyFitsClear(x, kind, other)) enemy = { type: kind, side: other };
        }
      }
    }

    // Pickups come only from the power-up stream, whose two draws were already
    // being taken and thrown away - which is why adding them cannot move a
    // platform or an enemy, and why both draws are taken whether or not this
    // row is eligible (owner decision D).
    //
    // Eligible is a **durable rung** - static or moving - above the forced
    // opening rows, carrying no enemy. Durable rather than static because
    // amendment 4.5 excludes half-steps rather than movement, and decision C
    // says a pickup on a moving rung rides with the platform; carrying no
    // enemy because a rung with both would ask the player to take a reward and
    // avoid a hazard in the same 62 pixels.
    //
    // **And not angled** (Phase 3D, settled with 4.4): a pickup you are
    // thrown off is a pickup you cannot take twice. A thorny or solid
    // half-step carries none either, and that needs no clause - a half-step
    // never carried one. The draws are consumed in every case.
    // **Seven kinds of pickup since 3E**, not five: the band's cumulative
    // weights grew by two entries and nothing else here changed, which is the
    // point. The roll is still `% 100` against a table that still ends at
    // 100, so bands 1 and 2 - whose weights reach 100 at the Rocket and
    // repeat it - place exactly what they placed before, row for row.
    const pickupRolls = draws[STREAM_POWERUPS] as number[];
    let pickup: PowerUp = PowerUp.NONE;
    if (index > FORCED_STATIC_ROWS && durable && enemy === null && angled === 0) {
      if ((pickupRolls[0] as number) % 1000 < own.powerupPerMille) {
        pickup = pickPowerUp((pickupRolls[1] as number) % 100, own.powerupCumulative) ?? PowerUp.NONE;
      }
    }

    return {
      index,
      y,
      x,
      width: PLATFORM_W,
      type,
      spring,
      enemy,
      pickup,
      angled,
      movePeriod: own.movePeriod,
      moveRange: own.moveRange,
    };
  }

  /**
   * Whether a half-step at `left` may be solid: amendment 4.4.3's "offset
   * sideways so a solid platform never covers the landing path to the rung
   * above it".
   *
   * **It chooses which half-steps are solid rather than moving one**, and
   * that is forced twice over. Phase 3D's ground rule 3 says every row's x
   * and y stay exactly where they are, so nothing may be offset; and the rung
   * above does not exist yet when this half-step is generated, so there is
   * nothing above to measure against.
   *
   * So the test is against the rung **below** - the anchor, the platform the
   * player bounces off - and it is the right test rather than a convenient
   * one. A solid half-step clear of the anchor's whole span can never make
   * the rung above unreachable: the player rises straight up off the anchor,
   * passes the half-step's height with it beside them rather than over them,
   * and from there the air is open, because a solid platform blocks upward
   * passage only at its own 62 pixels and only at its own height. What it
   * costs is one lateral line at one height, on a cylinder 360 wide.
   */
  private solidFits(left: number): boolean {
    return !spansOverlap(this.anchorLeft, this.anchorWidth, left, PLATFORM_W);
  }
}
