/**
 * The run store (amendment 4.1.7), replacing `SeedProvider`.
 *
 * Nothing outside this module may generate a master seed, derive a chunk key,
 * or cache a key beyond the run it belongs to. This is the forward
 * compatibility hook `SeedProvider` used to be: a later implementation can draw
 * the master seed from a Sui checkpoint instead of a CSPRNG without anything
 * above it changing.
 */
import { randomBytes, randomUUID } from "node:crypto";
import type { BandParams } from "@cosmic-jump/bands";
import { PREFETCH_CHUNKS, RULES_VERSION } from "@cosmic-jump/core";
import type { ChunkKeys } from "@cosmic-jump/shared";
import type Database from "better-sqlite3";
import { ServerColumn } from "./column.js";
import { drawMasterSeed } from "./keys.js";

export interface OpenedRun {
  runId: string;
  rulesVersion: number;
  /** Echoed back, or newly issued. See "Player identity before wallets", 4.1.11. */
  playerToken: string;
  /** The climb the run was opened for (amendment 5). 0 is the classic climb. */
  mode: number;
  chunks: ChunkKeys[];
}

export interface RunRecord {
  runId: string;
  /** 32 bytes, server-side only. */
  masterSeed: Uint8Array;
  playerToken: string;
  /**
   * The climb (amendment 5). Fixed when the run is opened, so a submission
   * cannot move a climb from one board to another by naming a different one.
   */
  mode: number;
  openedAt: number;
  submittedAt: number | null;
  /** Chunk index to the wall-clock ms of the FIRST request for it. For pace. */
  keyRequests: Map<number, number>;
  /**
   * The wallet that opened the run (amendment 8.2.1), or `""`.
   *
   * Fixed here, at `open`, from the session the request carried, and carried
   * onto the submitted run by the verifier - exactly as `mode` is, and for
   * the same reason: a submission that could name its own wallet could name
   * somebody else's.
   */
  walletAddress: string;
}

export interface RunStore {
  /** Draws a master seed, stores it, returns the run and its first keys. */
  open(
    address: string,
    at: number,
    playerToken?: string,
    mode?: number,
    walletAddress?: string,
  ): Promise<OpenedRun>;
  /** Derives one chunk's keys. Records the wall-clock time of the request. */
  chunk(runId: string, index: number, at: number): Promise<ChunkKeys | null>;
  /** Everything the verifier needs to replay, including the master seed. */
  forReplay(runId: string): Promise<RunRecord | null>;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS open_runs (
  id            TEXT PRIMARY KEY,
  master_seed   BLOB NOT NULL,
  player_token  TEXT NOT NULL,
  rules_version INTEGER NOT NULL,
  ip            TEXT NOT NULL,
  opened_at     INTEGER NOT NULL,
  submitted_at  INTEGER
);
CREATE INDEX IF NOT EXISTS open_runs_by_ip ON open_runs (ip, opened_at DESC);
CREATE INDEX IF NOT EXISTS open_runs_by_token ON open_runs (player_token);

CREATE TABLE IF NOT EXISTS chunk_requests (
  run_id      TEXT NOT NULL,
  chunk_index INTEGER NOT NULL,
  at          INTEGER NOT NULL,
  PRIMARY KEY (run_id, chunk_index)
);
`;

interface OpenRunRow {
  id: string;
  master_seed: Buffer;
  player_token: string;
  rules_version: number;
  ip: string;
  opened_at: number;
  submitted_at: number | null;
  mode: number;
  wallet_address: string | null;
}

/** A player token is 16 random bytes, hex (amendment 4.1.11). */
export const issuePlayerToken = (): string => randomBytes(16).toString("hex");
const TOKEN = /^[0-9a-f]{32}$/;

/**
 * How many generated columns to keep in memory. A column is at most a few
 * hundred rows, and every chunk request for the same run would otherwise
 * regenerate the whole thing from row zero.
 */
const COLUMN_CACHE = 256;

export interface SqliteRunStoreOptions {
  readonly summitMetres?: number;
  /**
   * The band table every run is generated against. Production never sets it:
   * the default is the real one. A test sets it to put enemies where a short
   * climb will meet them, which the shipped table deliberately does not.
   */
  readonly bands?: readonly BandParams[];
  /**
   * Where a master seed comes from. Production never sets this: the default
   * is the CSPRNG amendment 4.1.2 requires. It exists so that a test can be
   * reproducible, which for a determinism project is worth a seam.
   */
  readonly drawSeed?: () => Uint8Array;
}

export class SqliteRunStore implements RunStore {
  private readonly columns = new Map<string, ServerColumn>();

  constructor(
    private readonly db: Database.Database,
    private readonly options: SqliteRunStoreOptions = {},
  ) {
    this.db.exec(SCHEMA);
    // Amendment 5. A database from before it has no climb recorded against an
    // open run, and every one of those runs was the classic climb, which is
    // exactly what the default says.
    const columns = this.db.prepare(`PRAGMA table_info(open_runs)`).all() as { name: string }[];
    if (!columns.some((column) => column.name === "mode")) {
      this.db.exec(`ALTER TABLE open_runs ADD COLUMN mode INTEGER NOT NULL DEFAULT 0`);
    }
    // Amendment 8. Every run opened before Y1 belonged to no wallet, because
    // there was no wallet to belong to, which is exactly what the empty
    // default says about those rows.
    if (!columns.some((column) => column.name === "wallet_address")) {
      this.db.exec(`ALTER TABLE open_runs ADD COLUMN wallet_address TEXT NOT NULL DEFAULT ''`);
    }
    // After the column exists, never in SCHEMA: `SCHEMA` runs before the two
    // ALTERs above, so an index named here would be an index on a column a
    // new database does not have yet.
    this.db.exec(`CREATE INDEX IF NOT EXISTS open_runs_by_wallet ON open_runs (wallet_address)`);
  }

  private columnFor(runId: string, masterSeed: Uint8Array): ServerColumn {
    const cached = this.columns.get(runId);
    if (cached) return cached;
    const built = new ServerColumn(masterSeed, {
      ...(this.options.summitMetres === undefined ? {} : { summitMetres: this.options.summitMetres }),
      ...(this.options.bands === undefined ? {} : { bands: this.options.bands }),
    });
    if (this.columns.size >= COLUMN_CACHE) {
      const oldest = this.columns.keys().next();
      if (!oldest.done) this.columns.delete(oldest.value);
    }
    this.columns.set(runId, built);
    return built;
  }

  private rowFor(runId: string): OpenRunRow | null {
    const row = this.db.prepare(`SELECT * FROM open_runs WHERE id = ?`).get(runId) as
      | OpenRunRow
      | undefined;
    return row ?? null;
  }

  open(
    address: string,
    at: number,
    playerToken?: string,
    mode = 0,
    walletAddress = "",
  ): Promise<OpenedRun> {
    const runId = randomUUID();
    const masterSeed = (this.options.drawSeed ?? drawMasterSeed)();
    const token = playerToken !== undefined && TOKEN.test(playerToken)
      ? playerToken
      : issuePlayerToken();

    this.db
      .prepare(
        `INSERT INTO open_runs
           (id, master_seed, player_token, rules_version, ip, opened_at, mode, wallet_address)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(runId, Buffer.from(masterSeed), token, RULES_VERSION, address, at, mode, walletAddress);

    const column = this.columnFor(runId, masterSeed);
    const chunks: ChunkKeys[] = [];
    const record = this.db.prepare(
      `INSERT OR IGNORE INTO chunk_requests (run_id, chunk_index, at) VALUES (?, ?, ?)`,
    );
    for (let index = 0; index < PREFETCH_CHUNKS; index += 1) {
      const chunk = column.describe(index);
      if (chunk === null) break;
      record.run(runId, index, at);
      chunks.push(chunk);
    }

    return Promise.resolve({ runId, rulesVersion: RULES_VERSION, playerToken: token, mode, chunks });
  }

  chunk(runId: string, index: number, at: number): Promise<ChunkKeys | null> {
    const row = this.rowFor(runId);
    if (row === null) return Promise.resolve(null);
    if (!Number.isInteger(index) || index < 0) return Promise.resolve(null);

    const column = this.columnFor(runId, new Uint8Array(row.master_seed));
    const chunk = column.describe(index);
    // The request is recorded whether or not there is a chunk to hand back:
    // asking for a chunk past the summit is itself worth knowing about.
    this.db
      .prepare(`INSERT OR IGNORE INTO chunk_requests (run_id, chunk_index, at) VALUES (?, ?, ?)`)
      .run(runId, index, at);
    return Promise.resolve(chunk);
  }

  forReplay(runId: string): Promise<RunRecord | null> {
    const row = this.rowFor(runId);
    if (row === null) return Promise.resolve(null);

    const requests = this.db
      .prepare(`SELECT chunk_index, at FROM chunk_requests WHERE run_id = ?`)
      .all(runId) as { chunk_index: number; at: number }[];

    return Promise.resolve({
      runId: row.id,
      masterSeed: new Uint8Array(row.master_seed),
      playerToken: row.player_token,
      mode: row.mode,
      openedAt: row.opened_at,
      submittedAt: row.submitted_at,
      keyRequests: new Map(requests.map((request) => [request.chunk_index, request.at])),
      walletAddress: row.wallet_address ?? "",
    });
  }

  /** The generated column for a run, for replay and for the pace comparison. */
  columnOf(record: RunRecord): ServerColumn {
    return this.columnFor(record.runId, record.masterSeed);
  }

  /**
   * The column for an open run, by id alone.
   *
   * The chunk route needs it on every request (amendment 4.1.6), and
   * `forReplay` would read the whole key-request history to get there - a few
   * hundred rows, re-read several times a second, for a column the cache
   * usually already holds.
   */
  columnForRun(runId: string): ServerColumn | null {
    const row = this.rowFor(runId);
    if (row === null) return null;
    return this.columnFor(runId, new Uint8Array(row.master_seed));
  }

  /** The climb an open run was opened for, or null for no such run (amendment 5). */
  modeOfRun(runId: string): number | null {
    const row = this.rowFor(runId);
    return row === null ? null : row.mode;
  }

  /** A run is one climb and one submission. */
  markSubmitted(runId: string, at: number): void {
    this.db.prepare(`UPDATE open_runs SET submitted_at = ? WHERE id = ?`).run(at, runId);
    // The column is no longer needed: the run is over and the replay is done.
    this.columns.delete(runId);
  }

  /** Opens from one address since `since`, for the rate limit on open (4.1.6). */
  opensSince(address: string, since: number): { count: number; lastAt: number } {
    return this.db
      .prepare(
        `SELECT COUNT(*) AS count, COALESCE(MAX(opened_at), 0) AS lastAt
         FROM open_runs WHERE ip = ? AND opened_at >= ?`,
      )
      .get(address, since) as { count: number; lastAt: number };
  }
}
