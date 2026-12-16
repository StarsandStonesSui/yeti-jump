/**
 * The server's view of a run's column (amendment 4.2.1, 4.2.2).
 *
 * The server generates the column itself, which is how it can say exactly
 * which bands a chunk's rows fall in and which chunk contains the summit. It
 * runs the same `Column` the client and the replay run, fed by a source that
 * knows everything; the client is then handed, chunk by chunk, only what
 * generating that chunk turned out to need.
 *
 * Delivering the summit to this source from chunk 0 does not change what it
 * generates. The generator consults the summit height only to decide whether a
 * rung has reached it, so every row below the summit is identical whether the
 * height was known or not - which is exactly why a client that learns it late
 * still produces the same column.
 */
import {
  BANDS,
  BAND_IDENTITIES,
  type BandIdentity,
  type BandParams,
  SUMMIT_METRES,
  sceneSlug,
} from "@cosmic-jump/bands";
import {
  type Band,
  type BandDelivery,
  type ChunkData,
  type ChunkSource,
  Column,
  PX_PER_METRE,
  PlatformType,
  ROWS_PER_CHUNK,
  bandIndexForY,
  chunkOf,
  terminalFromY,
} from "@cosmic-jump/core";
import type { BandOnTheWire, ChunkKeys } from "@cosmic-jump/shared";
import { deriveChunkKeys, toHex } from "./keys.js";

export interface ColumnOptions {
  readonly summitMetres?: number;
  readonly bands?: readonly BandParams[];
  readonly identities?: readonly BandIdentity[];
}

const at = <T>(table: readonly T[], index: number): T =>
  table[Math.max(0, Math.min(table.length - 1, index))] as T;

export class ServerColumn {
  /** The table this column was generated against. The chunk bound sizes a
   * Rocket's allowance from its tightest row spacing. */
  readonly bands: readonly BandParams[];
  private readonly identities: readonly BandIdentity[];
  private readonly summitY: number;
  private readonly column: Column;

  /**
   * A source with every chunk in hand, for replay. The verifier never pauses;
   * a starved replay would mean a bug here, not a property of the run.
   */
  readonly source: ChunkSource;

  /** Band indices that first became necessary in each chunk, by chunk index. */
  private readonly newBands: number[][] = [];
  /** How many chunks have been generated through. */
  private generated = 0;
  private summitRow: number | null = null;

  constructor(
    private readonly masterSeed: Uint8Array,
    options: ColumnOptions = {},
  ) {
    this.bands = options.bands ?? BANDS;
    this.identities = options.identities ?? BAND_IDENTITIES;
    this.summitY = -((options.summitMetres ?? SUMMIT_METRES) * PX_PER_METRE);
    this.source = {
      chunk: (index: number): ChunkData => ({
        index,
        keys: deriveChunkKeys(this.masterSeed, index),
        bands: this.everyBand(),
        terminal: terminalFromY(this.summitY),
      }),
    };
    this.column = new Column(this.source);
  }

  /**
   * All bands, for the server's own generation. Never sent anywhere, so it can
   * be generous: a couple past the end of the table costs nothing, and the
   * entries clamp.
   */
  private everyBand(): BandDelivery[] {
    const out: BandDelivery[] = [];
    for (let index = 0; index <= this.bands.length + 2; index += 1) {
      out.push({ index, band: at(this.bands, index) as Band });
    }
    return out;
  }

  /** The chunk the summit row falls in, generating as far as it takes to know. */
  get summitChunk(): number {
    this.generateThrough(Number.POSITIVE_INFINITY);
    return chunkOf(this.summitRow as number);
  }

  /** The summit row's index, generating as far as it takes to know. */
  get summitRowIndex(): number {
    this.generateThrough(Number.POSITIVE_INFINITY);
    return this.summitRow as number;
  }

  private generateThrough(chunk: number): void {
    while (this.generated <= chunk && !this.column.complete) {
      const index = this.generated;
      const before = new Set(this.column.bandsSeen);
      this.column.ensureRow((index + 1) * ROWS_PER_CHUNK - 1);
      this.newBands[index] = [...this.column.bandsSeen].filter((band) => !before.has(band));
      this.generated = index + 1;
    }
    if (this.summitRow === null && this.column.complete) {
      this.summitRow = this.column.topIndex;
      if (this.column.rowAt(this.summitRow).type !== PlatformType.SUMMIT) {
        throw new Error(`column completed on a row that is not the summit: ${this.summitRow}`);
      }
    }
  }

  private onTheWire(index: number): BandOnTheWire {
    const params = at(this.bands, index);
    const identity = at(this.identities, index);
    return {
      index,
      params: {
        cumulative: [...params.cumulative] as [number, number, number, number],
        springPerMille: params.springPerMille,
        spacing: params.spacing,
        jitter: params.jitter,
        movePeriod: params.movePeriod,
        moveRange: params.moveRange,
        enemyPerMille: params.enemyPerMille,
        enemyCumulative: [...params.enemyCumulative] as [number, number, number, number],
        powerupPerMille: params.powerupPerMille,
        powerupCumulative: [...params.powerupCumulative] as [
          number,
          number,
          number,
          number,
          number,
          number,
          number,
        ],
        angledPerCent: params.angledPerCent,
        thornyPerCent: params.thornyPerCent,
        solidPerCent: params.solidPerCent,
      },
      identity: {
        name: identity.name,
        base: identity.base,
        accent: identity.accent,
        ...(identity.accentAlt === undefined ? {} : { accentAlt: identity.accentAlt }),
        platformSet: identity.platformSet,
        weather: { kind: identity.weather.kind, count: identity.weather.count },
        scene: sceneSlug(Math.max(0, Math.min(this.identities.length - 1, index))),
      },
    };
  }

  /**
   * One chunk as the client sees it, or null past the summit. The keys are
   * derived; the bands are the ones generating this chunk actually needed; the
   * terminal row appears only on the chunk that holds it.
   */
  describe(index: number): ChunkKeys | null {
    if (!Number.isInteger(index) || index < 0) return null;
    this.generateThrough(index);
    // Null while the summit is still above this chunk, which is the ordinary
    // case: almost every run asks for chunks it never reaches the top from.
    const summit = this.summitRow;
    if (summit !== null && index > chunkOf(summit)) return null;

    const bands = [...(this.newBands[index] ?? [])];
    const terminal = summit !== null && index === chunkOf(summit);
    if (terminal) {
      // The summit's own band is never looked up while generating - the
      // generator stops at the summit rather than placing a row in the band
      // above it - so it would otherwise never be delivered, and the client
      // would have nothing to draw the top of the climb with.
      const summitBand = bandIndexForY(this.summitY);
      if (!bands.includes(summitBand)) bands.push(summitBand);
    }

    return {
      index,
      keys: deriveChunkKeys(this.masterSeed, index).map(toHex),
      bands: bands.sort((a, b) => a - b).map((band) => this.onTheWire(band)),
      ...(terminal ? { terminal: { rowIndex: this.summitRow as number, y: this.summitY } } : {}),
    };
  }
}
