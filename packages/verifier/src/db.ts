/**
 * Storage. SQLite through better-sqlite3: one file, synchronous, no
 * operational overhead, and no ORM.
 *
 * Amendment 4 retired the daily round, so the column that used to hold a round
 * id now holds the Brisbane day a run was submitted on. The two were always the
 * same string for a run that counted, which is why the migration is a rename
 * rather than a backfill.
 */
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import Database from "better-sqlite3";
import {
  BOT_RUNS_TO_BLOCK,
  type Decision,
  SQL_COUNTS_AS_BOT,
  SQL_COUNTS_TOWARDS_BADGES,
  type WalletStanding,
  isDecision,
} from "./standing.js";

export interface SubmittedRun {
  id: string;
  /** The Brisbane day the run was submitted on, `YYYY-MM-DD`. */
  day: string;
  nickname: string;
  metres: number;
  frames: number;
  tape: string;
  tapeHash: string;
  traceHash: number;
  claimedMetres: number;
  claimedFrames: number;
  clientBuild: string;
  flags: string[];
  signals: Record<string, number>;
  /** The rules the run was scored under. Leaderboards filter on it. */
  rulesVersion: number;
  summited: boolean;
  /** Ended by an enemy. Stored for the result and for play data, never ranked. */
  struck: boolean;
  /**
   * Ended by landing on a thorny platform (amendment 4.4.2, Phase 3D).
   *
   * Its own field beside `struck` for the same reason `struck` is beside
   * `summited`: a player who stepped on something is owed a different
   * sentence from one who missed, and a run that recorded neither would be
   * indistinguishable from a fall.
   */
  thorny: boolean;
  /**
   * Ended by the Rising Flame (amendment 5). Beside `thorny` and `struck`, for
   * the reason they are beside each other: it is a different ending, and the
   * only one a player reaches by standing still.
   */
  burned: boolean;
  /**
   * The climb (amendment 5): 0 the classic climb, 1 the Cinder Dominion
   * climb. Every board filters on it, because a metre climbed with fire
   * behind it is not the same contest as one without.
   */
  mode: number;
  ip: string;
  createdAt: number;
  /** Null when the run counts. Rejected runs are kept for investigation. */
  rejection: string | null;
  /** The opened run this tape was played on (amendment 4.1.7). */
  openRunId: string;
  /** Who it counts for, until wallets arrive (amendment 4.1.11). */
  playerToken: string;
  /**
   * The wallet the run belongs to (amendment 8.2.1), or `""`.
   *
   * Empty for every Cosmic Jump run, which is the truth about them: they are
   * keyed on the player token and a wallet there is an optional attribute
   * (amendment 7.1.4). Every Yeti query filters on a non-empty address, so
   * nothing already stored needed migrating.
   *
   * **It is the server's own note of who opened the run**, copied from the
   * session at `open` and never taken from a submission. A client that could
   * name the address its run counts for could name somebody else's.
   */
  walletAddress: string;
  /**
   * The bot verdict (amendment 8.6): `clean`, `review`, `bot`, or `""` for a
   * run that was never judged.
   *
   * **Shadow mode in Y1**: stored, shown on the admin page, and read by
   * nothing else. Only Yeti runs are judged, because only Yeti runs lead to a
   * badge.
   */
  verdict: string;
  /** The weighed sum behind the verdict, so the admin page can show its work. */
  verdictScore: number;
  /**
   * What the owner decided about this run, or `""` (amendment 8 §8.8.11 and
   * §8.8.12).
   *
   * **It never overwrites `verdict`.** The record shows both what the machine
   * thought and what the owner decided, so a threshold change cannot silently
   * rewrite history and a decision can be reversed back to the verdict.
   */
  decision: Decision;
  /** When that decision was made, unix ms, or 0. */
  decidedAt: number;
  /** sha256 of the master seed: the commitment of amendment 4.8.1. */
  seedHash: string;
  /** Ed25519 over the canonical record, lowercase hex. Empty when rejected. */
  signature: string;
  /**
   * The costume the run was climbed in (amendment 4.7.2, v1.2). Cosmetic and
   * outside the tape, so it changes no score; it is stored so a replay can
   * wear it. Empty for a run submitted before the field existed, and such a
   * run falls back to the faction mapping.
   */
  characterId: string;
  /**
   * What the replay counted the run doing with its weapon (Phase 3B). Not a
   * signal and not ranked: the first question about a new system is how much
   * anyone uses it, and there is no play data yet to answer it with.
   */
  shotsFired: number;
  /** Enemies defeated, indexed by enemy type: [Pug, Squid, Robot, Helmet]. */
  defeated: readonly number[];
  /**
   * Pickups taken, indexed by `PowerUp` id, so index 0 is always zero
   * (Phase 3C). Power-ups are the first system whose whole point is player
   * choice, so which ones are actually taken is the first question anyone
   * will ask of them - and the answer has to come from the replay, because
   * what a client says it picked up is not interesting.
   */
  pickedUp: readonly number[];
  /** Halos spent, and Bubbles popped. */
  haloRescues: number;
  bubblePops: number;
  /**
   * Whether this run was climbed during the private play-test (Phase 3H,
   * decision E).
   *
   * The play-test leaderboard is a fresh one and the real launch leaves every
   * run of it out. A flag rather than a separate database, because the runs
   * are the play data the tuning will come from: throwing the table away at
   * launch would throw that away with it, and a `WHERE playtest = 0` is the
   * whole of "leave them all out".
   */
  playtest: boolean;
  /**
   * What the climb cost in network terms (decision J), as the client's own
   * figures: requests, median and worst round trip, frames spent waiting and
   * refusals. Stored, never ranked and never checked - a client that lies
   * about its own latency has told a lie about its own latency.
   */
  latency: Record<string, number>;
  /**
   * Enemies destroyed by a Halo rescue (amendment 4 v1.4, decision H), kept
   * apart from `defeated`: a kill the player earned and one their insurance
   * paid for are different numbers, and the decision asks for them stored
   * per run as such.
   */
  haloDefeats: number;
}

interface RunRow {
  id: string;
  day: string;
  nickname: string;
  metres: number;
  frames: number;
  tape: string;
  tape_hash: string;
  trace_hash: number;
  claimed_metres: number;
  claimed_frames: number;
  client_build: string;
  flags: string;
  signals: string;
  rules_version: number;
  summited: number;
  struck: number;
  thorny: number;
  burned: number | null;
  mode: number | null;
  ip: string;
  created_at: number;
  rejection: string | null;
  open_run_id: string | null;
  player_token: string | null;
  seed_hash: string | null;
  signature: string | null;
  character_id: string | null;
  shots_fired: number | null;
  defeated: string | null;
  picked_up: string | null;
  halo_rescues: number | null;
  bubble_pops: number | null;
  halo_defeats: number | null;
  playtest: number | null;
  latency: string | null;
  wallet_address: string | null;
  verdict: string | null;
  verdict_score: number | null;
  decision: string | null;
  decided_at: number | null;
}

const EMPTY = "''";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS runs (
  id             TEXT PRIMARY KEY,
  day            TEXT NOT NULL,
  nickname       TEXT NOT NULL,
  metres         INTEGER NOT NULL,
  frames         INTEGER NOT NULL,
  tape           TEXT NOT NULL,
  tape_hash      TEXT NOT NULL,
  trace_hash     INTEGER NOT NULL,
  claimed_metres INTEGER NOT NULL,
  claimed_frames INTEGER NOT NULL,
  client_build   TEXT NOT NULL,
  flags          TEXT NOT NULL,
  signals        TEXT NOT NULL,
  rules_version  INTEGER NOT NULL DEFAULT 1,
  summited       INTEGER NOT NULL DEFAULT 0,
  struck         INTEGER NOT NULL DEFAULT 0,
  ip             TEXT NOT NULL,
  created_at     INTEGER NOT NULL,
  rejection      TEXT,
  open_run_id    TEXT NOT NULL DEFAULT ${EMPTY},
  player_token   TEXT NOT NULL DEFAULT ${EMPTY},
  seed_hash      TEXT NOT NULL DEFAULT ${EMPTY},
  signature      TEXT NOT NULL DEFAULT ${EMPTY},
  character_id   TEXT NOT NULL DEFAULT ${EMPTY},
  shots_fired    INTEGER NOT NULL DEFAULT 0,
  defeated       TEXT NOT NULL DEFAULT '[]',
  picked_up      TEXT NOT NULL DEFAULT '[]',
  halo_rescues   INTEGER NOT NULL DEFAULT 0,
  bubble_pops    INTEGER NOT NULL DEFAULT 0,
  thorny         INTEGER NOT NULL DEFAULT 0,
  burned         INTEGER NOT NULL DEFAULT 0,
  mode           INTEGER NOT NULL DEFAULT 0,
  halo_defeats   INTEGER NOT NULL DEFAULT 0,
  playtest       INTEGER NOT NULL DEFAULT 0,
  latency        TEXT NOT NULL DEFAULT '{}',
  wallet_address TEXT NOT NULL DEFAULT ${EMPTY},
  verdict        TEXT NOT NULL DEFAULT ${EMPTY},
  verdict_score  INTEGER NOT NULL DEFAULT 0,
  decision       TEXT NOT NULL DEFAULT ${EMPTY},
  decided_at     INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS runs_tape ON runs (day, tape_hash);
CREATE INDEX IF NOT EXISTS runs_board
  ON runs (day, rules_version, metres DESC, frames ASC, created_at ASC);
CREATE INDEX IF NOT EXISTS runs_by_player ON runs (player_token, day);
CREATE UNIQUE INDEX IF NOT EXISTS runs_open ON runs (open_run_id)
  WHERE open_run_id <> ${EMPTY};

CREATE TABLE IF NOT EXISTS attempts (
  day TEXT NOT NULL,
  ip  TEXT NOT NULL,
  at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS attempts_by_ip ON attempts (day, ip, at DESC);

-- Wallets (amendment 7.1). Both tables are new in Phase 4A, so they need no
-- migration: an older database simply does not have them, and the schema
-- creates them on the next start. Nothing in \`runs\` changes, which is the
-- whole point of 7.1.4 - the player token stays the identity and a wallet is
-- attached beside it, so no play-test history is touched.

-- An issued, unanswered challenge. Rows are kept after use rather than
-- deleted, because "this nonce was already used" and "there is no such nonce"
-- are different answers and the player deserves the accurate one.
-- The address is in the challenge, not only in the answer. A signature is then
-- good for one address and one player: it cannot be replayed to link a
-- different wallet, because the text that was signed names this one.
CREATE TABLE IF NOT EXISTS wallet_challenges (
  nonce        TEXT PRIMARY KEY,
  player_token TEXT NOT NULL,
  address      TEXT NOT NULL,
  issued_at    INTEGER NOT NULL,
  expires_at   INTEGER NOT NULL,
  used_at      INTEGER,
  -- 'link' or 'session' (Y3): a challenge is answered only by the route it was
  -- issued for.
  purpose      TEXT NOT NULL DEFAULT 'link'
);
CREATE INDEX IF NOT EXISTS wallet_challenges_by_player ON wallet_challenges (player_token);
CREATE INDEX IF NOT EXISTS wallet_challenges_expiry ON wallet_challenges (expires_at);

-- The link itself. The two constraints are the two rules of 7.1.4, enforced by
-- the database rather than by a check that could be forgotten: an address
-- belongs to at most one player (PRIMARY KEY), and a player has at most one
-- address (UNIQUE).
CREATE TABLE IF NOT EXISTS wallet_links (
  address      TEXT PRIMARY KEY,
  player_token TEXT NOT NULL UNIQUE,
  linked_at    INTEGER NOT NULL
);

-- Yeti sessions (amendment 8.1). A wallet is REQUIRED to play Yeti Jump, and
-- a session is what carries amendment 7.1.2's one signature forward so that a
-- player is not asked to sign before every climb.
--
-- Deliberately NOT \`wallet_links\`, and §8.1.4 is the whole reason: a link
-- allows one address per player token, a player token is per browser, so a
-- player connecting the same wallet on a second device would be refused with
-- ADDRESS_TAKEN - correctly, by the rules that keep one player off a board
-- twice. A wallet may hold as many sessions as it has devices.
--
-- \`player_token\` is kept for the record of which browser signed in, and is
-- read by nothing: a Yeti run is keyed on the address.
CREATE TABLE IF NOT EXISTS wallet_sessions (
  token        TEXT PRIMARY KEY,
  address      TEXT NOT NULL,
  player_token TEXT NOT NULL,
  issued_at    INTEGER NOT NULL,
  expires_at   INTEGER NOT NULL,
  last_used_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS wallet_sessions_by_address ON wallet_sessions (address);
CREATE INDEX IF NOT EXISTS wallet_sessions_expiry ON wallet_sessions (expires_at);

-- The SuiNS name cache (amendment 8.3). Read from MAINNET, read-only, because
-- an address is the same on every network and the names people own are
-- registered there. An empty name means "looked, and this address has none",
-- which is a fact worth caching; a lookup that FAILED writes nothing.
CREATE TABLE IF NOT EXISTS suins_names (
  address    TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  fetched_at INTEGER NOT NULL
);

-- The owner's unblocks (Y2, the owner's answer to open question 3).
--
-- A TIME, not a flag, and that is the whole design: only runs standing at
-- "bot" and created AFTER the most recent unblock count towards the three. So
-- an unblock forgives what is behind it and leaves the rule standing in front
-- of it - a wallet the owner unblocks is not permanently exempt, and one that
-- goes back to botting is blocked again after three more. Removing the row
-- undoes the unblock, because section 8.6.6's 'either decision can be undone' applies
-- to this decision too.
CREATE TABLE IF NOT EXISTS wallet_unblocks (
  address      TEXT PRIMARY KEY,
  unblocked_at INTEGER NOT NULL
);

-- Which badges a wallet owns on-chain, cached (amendment 8 §8.8.10).
--
-- The cabinet shows what the wallet OWNS, read from the chain, not what the
-- server thinks it should own. Reading it on every profile view would be one
-- chain call per viewer, so it is cached for a few minutes exactly as §8.3's
-- SuiNS names are - and, as there, a lookup that FAILED writes nothing, so a
-- node being down shows yesterday's answer rather than "no badges".
CREATE TABLE IF NOT EXISTS badge_mints (
  address    TEXT PRIMARY KEY,
  climber    INTEGER NOT NULL,
  summit     INTEGER NOT NULL,
  fetched_at INTEGER NOT NULL
);
`;

const text = (value: string | null): string => value ?? "";

/**
 * A stored decision, or `""` for anything this version does not know about.
 *
 * Narrow rather than cast: a column is bytes until something checks it, and a
 * value nobody recognises must read as "nobody has decided" rather than as a
 * decision with a name this code has never heard of.
 */
const decisionOf = (value: string): Decision => (isDecision(value) ? value : "");

const toRecord = (row: RunRow): SubmittedRun => ({
  id: row.id,
  day: row.day,
  nickname: row.nickname,
  metres: row.metres,
  frames: row.frames,
  tape: row.tape,
  tapeHash: row.tape_hash,
  traceHash: row.trace_hash,
  claimedMetres: row.claimed_metres,
  claimedFrames: row.claimed_frames,
  clientBuild: row.client_build,
  flags: JSON.parse(row.flags) as string[],
  signals: JSON.parse(row.signals) as Record<string, number>,
  rulesVersion: row.rules_version,
  summited: row.summited === 1,
  struck: row.struck === 1,
  thorny: row.thorny === 1,
  burned: row.burned === 1,
  mode: row.mode ?? 0,
  ip: row.ip,
  createdAt: row.created_at,
  rejection: row.rejection,
  openRunId: text(row.open_run_id),
  playerToken: text(row.player_token),
  seedHash: text(row.seed_hash),
  signature: text(row.signature),
  characterId: text(row.character_id),
  shotsFired: row.shots_fired ?? 0,
  defeated: JSON.parse(row.defeated ?? "[]") as number[],
  pickedUp: JSON.parse(row.picked_up ?? "[]") as number[],
  haloRescues: row.halo_rescues ?? 0,
  bubblePops: row.bubble_pops ?? 0,
  haloDefeats: row.halo_defeats ?? 0,
  playtest: row.playtest === 1,
  latency: JSON.parse(row.latency ?? "{}") as Record<string, number>,
  walletAddress: text(row.wallet_address),
  verdict: text(row.verdict),
  verdictScore: row.verdict_score ?? 0,
  decision: decisionOf(text(row.decision)),
  decidedAt: row.decided_at ?? 0,
});

export class Store {
  private readonly db: Database.Database;

  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new Database(path);
    this.db.pragma("journal_mode = WAL");
    // Migrations run first: the schema below names columns an older database
    // does not have yet, and indexing one of them would fail.
    this.migrate();
    this.db.exec(SCHEMA);
  }

  /** The connection, so the run store can share it rather than open a second. */
  get handle(): Database.Database {
    return this.db;
  }

  /**
   * Older databases predate the rules version, the summit flag and the run
   * identity of amendment 4. Their runs were scored under older rules and stay
   * stamped as such, which is what keeps them off a current leaderboard without
   * anyone purging anything by hand.
   */
  private migrate(): void {
    const columnsOf = (table: string): Set<string> =>
      new Set(
        (this.db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map(
          (column) => column.name,
        ),
      );

    const runs = columnsOf("runs");
    if (runs.size === 0) return; // A new database: the schema builds it whole.

    // The round id WAS the Brisbane date, so the rename loses nothing.
    if (runs.has("round_id") && !runs.has("day")) {
      this.db.exec("DROP INDEX IF EXISTS runs_tape");
      this.db.exec("DROP INDEX IF EXISTS runs_board");
      this.db.exec("ALTER TABLE runs RENAME COLUMN round_id TO day");
    }
    const added: readonly (readonly [string, string])[] = [
      ["rules_version", "INTEGER NOT NULL DEFAULT 1"],
      ["summited", "INTEGER NOT NULL DEFAULT 0"],
      ["struck", "INTEGER NOT NULL DEFAULT 0"],
      ["open_run_id", `TEXT NOT NULL DEFAULT ${EMPTY}`],
      ["player_token", `TEXT NOT NULL DEFAULT ${EMPTY}`],
      ["seed_hash", `TEXT NOT NULL DEFAULT ${EMPTY}`],
      ["signature", `TEXT NOT NULL DEFAULT ${EMPTY}`],
      // Phase 3B. A run submitted before this has no costume recorded, and
      // the empty default is read as "fall back to the faction mapping",
      // which for those runs is still the right answer: they were climbed
      // when each faction had exactly one character.
      ["character_id", `TEXT NOT NULL DEFAULT ${EMPTY}`],
      // An older run fired nothing, because it could not: the defaults say
      // exactly that rather than claiming the data is missing.
      ["shots_fired", "INTEGER NOT NULL DEFAULT 0"],
      ["defeated", "TEXT NOT NULL DEFAULT '[]'"],
      // Phase 3C. An older run picked nothing up, because it could not.
      ["picked_up", "TEXT NOT NULL DEFAULT '[]'"],
      ["halo_rescues", "INTEGER NOT NULL DEFAULT 0"],
      ["bubble_pops", "INTEGER NOT NULL DEFAULT 0"],
      // Phase 3D. An older run could not land on thorns and its Halo
      // destroyed nothing, so both defaults are the truth about those runs
      // rather than a stand-in for data that went missing.
      ["thorny", "INTEGER NOT NULL DEFAULT 0"],
      ["halo_defeats", "INTEGER NOT NULL DEFAULT 0"],
      // Phase 3H. A run recorded before the play-test is not a play-test run,
      // so 0 is the truth about those rows; and nothing before decision J
      // reported its latency, so an empty object is the truth about theirs.
      ["playtest", "INTEGER NOT NULL DEFAULT 0"],
      ["latency", "TEXT NOT NULL DEFAULT '{}'"],
      // Amendment 5. Every run stored before it was the classic climb, and no
      // classic run can be burned, so both defaults are the truth about the
      // rows that already exist - the play-test board carries on unchanged.
      ["burned", "INTEGER NOT NULL DEFAULT 0"],
      ["mode", "INTEGER NOT NULL DEFAULT 0"],
      // Amendment 8. Every run stored before Y1 belongs to no wallet, because
      // there was no wallet to belong to, and none of them was judged - so
      // both empty defaults are the truth about those rows rather than
      // missing data. A run with no verdict is a run nothing turns on.
      ["wallet_address", `TEXT NOT NULL DEFAULT ${EMPTY}`],
      ["verdict", `TEXT NOT NULL DEFAULT ${EMPTY}`],
      ["verdict_score", "INTEGER NOT NULL DEFAULT 0"],
      // Y2. Nobody had decided anything about a run stored before the buttons
      // existed, so an empty decision and a zero time are the truth about
      // those rows rather than missing data. The verdict beside them is never
      // overwritten by a decision (amendment 8 §8.8.11).
      ["decision", `TEXT NOT NULL DEFAULT ${EMPTY}`],
      ["decided_at", "INTEGER NOT NULL DEFAULT 0"],
    ];
    for (const [name, definition] of added) {
      if (!runs.has(name)) this.db.exec(`ALTER TABLE runs ADD COLUMN ${name} ${definition}`);
    }
    // Y3 (the wallet-safety review's finding 5): what a challenge was issued
    // for. Every challenge before this was a link, and any still live expires
    // within five minutes of the deploy either way.
    const challengeColumns = new Set(
      (this.db.prepare("PRAGMA table_info(wallet_challenges)").all() as { name: string }[]).map(
        (column) => column.name,
      ),
    );
    if (challengeColumns.size > 0 && !challengeColumns.has("purpose")) {
      this.db.exec("ALTER TABLE wallet_challenges ADD COLUMN purpose TEXT NOT NULL DEFAULT 'link'");
    }
    // The boards filter on the climb now, so the index they read leads with
    // it. Created here rather than in SCHEMA because an older database only
    // has the column once the loop above has added it.
    this.db.exec(
      `CREATE INDEX IF NOT EXISTS runs_board_mode
         ON runs (day, rules_version, mode, metres DESC, frames ASC, created_at ASC)`,
    );
    // The Yeti boards, the per-wallet run count and the summit flag all ask
    // the same question - this wallet's runs in this climb - and amendment
    // 8.2.3 derives the count rather than keeping one, so this is the index
    // that makes deriving it a lookup. Created here for the same reason the
    // one above is: an older database only has the column once the loop has
    // added it.
    this.db.exec(
      `CREATE INDEX IF NOT EXISTS runs_by_wallet ON runs (wallet_address, mode)`,
    );

    const attempts = columnsOf("attempts");
    if (attempts.has("round_id") && !attempts.has("day")) {
      this.db.exec("DROP INDEX IF EXISTS attempts_by_ip");
      this.db.exec("ALTER TABLE attempts RENAME COLUMN round_id TO day");
    }
  }

  close(): void {
    this.db.close();
  }

  /**
   * Throws if the database cannot be read (Phase 3H). The health check calls
   * it: a process that is listening but cannot reach its own volume is not
   * healthy, and that is the failure a mount can produce.
   */
  check(): void {
    this.db.prepare("SELECT COUNT(*) AS runs FROM runs").get();
  }

  /**
   * A consistent copy of the whole database, written to `path` (Phase 3H,
   * decision C).
   *
   * SQLite's own online backup, not a file copy. The database runs in WAL
   * mode, so the newest runs are in `cosmic-jump.db-wal` rather than in the file
   * itself: copying the one file while somebody is climbing would hand over a
   * leaderboard missing the last few minutes of it, and say nothing about
   * having done so.
   */
  async backupTo(path: string): Promise<void> {
    mkdirSync(dirname(path), { recursive: true });
    await this.db.backup(path);
  }

  insertRun(record: SubmittedRun): void {
    this.db
      .prepare(
        `INSERT INTO runs (id, day, nickname, metres, frames, tape, tape_hash, trace_hash,
           claimed_metres, claimed_frames, client_build, flags, signals, rules_version,
           summited, struck, ip, created_at, rejection, open_run_id, player_token, seed_hash,
           signature, character_id, shots_fired, defeated, picked_up, halo_rescues,
           bubble_pops, thorny, halo_defeats, playtest, latency, burned, mode,
           wallet_address, verdict, verdict_score)
         VALUES (@id, @day, @nickname, @metres, @frames, @tape, @tape_hash, @trace_hash,
           @claimed_metres, @claimed_frames, @client_build, @flags, @signals, @rules_version,
           @summited, @struck, @ip, @created_at, @rejection, @open_run_id, @player_token,
           @seed_hash, @signature, @character_id, @shots_fired, @defeated, @picked_up,
           @halo_rescues, @bubble_pops, @thorny, @halo_defeats, @playtest, @latency,
           @burned, @mode, @wallet_address, @verdict, @verdict_score)`,
      )
      .run({
        id: record.id,
        day: record.day,
        nickname: record.nickname,
        metres: record.metres,
        frames: record.frames,
        tape: record.tape,
        tape_hash: record.tapeHash,
        trace_hash: record.traceHash,
        claimed_metres: record.claimedMetres,
        claimed_frames: record.claimedFrames,
        client_build: record.clientBuild,
        flags: JSON.stringify(record.flags),
        signals: JSON.stringify(record.signals),
        rules_version: record.rulesVersion,
        summited: record.summited ? 1 : 0,
        struck: record.struck ? 1 : 0,
        ip: record.ip,
        created_at: record.createdAt,
        rejection: record.rejection,
        open_run_id: record.openRunId,
        player_token: record.playerToken,
        seed_hash: record.seedHash,
        signature: record.signature,
        character_id: record.characterId,
        shots_fired: record.shotsFired,
        defeated: JSON.stringify(record.defeated),
        picked_up: JSON.stringify(record.pickedUp),
        halo_rescues: record.haloRescues,
        bubble_pops: record.bubblePops,
        thorny: record.thorny ? 1 : 0,
        halo_defeats: record.haloDefeats,
        playtest: record.playtest ? 1 : 0,
        latency: JSON.stringify(record.latency),
        burned: record.burned ? 1 : 0,
        mode: record.mode,
        wallet_address: record.walletAddress,
        verdict: record.verdict,
        verdict_score: record.verdictScore,
      });
  }

  findByTapeHash(day: string, tapeHash: string): SubmittedRun | null {
    const row = this.db
      .prepare(`SELECT * FROM runs WHERE day = ? AND tape_hash = ?`)
      .get(day, tapeHash) as RunRow | undefined;
    return row ? toRecord(row) : null;
  }

  runById(id: string): SubmittedRun | null {
    const row = this.db.prepare(`SELECT * FROM runs WHERE id = ?`).get(id) as RunRow | undefined;
    return row ? toRecord(row) : null;
  }

  runForOpenRun(openRunId: string): SubmittedRun | null {
    const row = this.db.prepare(`SELECT * FROM runs WHERE open_run_id = ?`).get(openRunId) as
      | RunRow
      | undefined;
    return row ? toRecord(row) : null;
  }

  leaderboard(day: string, rulesVersion: number, mode: number, limit: number): SubmittedRun[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM runs
         WHERE day = ? AND rules_version = ? AND mode = ? AND rejection IS NULL
         ORDER BY metres DESC, frames ASC, created_at ASC LIMIT ?`,
      )
      .all(day, rulesVersion, mode, limit) as RunRow[];
    return rows.map(toRecord);
  }

  /**
   * Amendment 1: altitude first, then frames, then who got there first. Time
   * breaks ties at every altitude, not only at the summit, so there is never an
   * incentive to stall.
   */
  rankOf(
    day: string,
    rulesVersion: number,
    mode: number,
    metres: number,
    frames: number,
    createdAt: number,
  ): number {
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS ahead FROM runs
         WHERE day = ? AND rules_version = ? AND mode = ? AND rejection IS NULL
           AND (metres > ?
                OR (metres = ? AND frames < ?)
                OR (metres = ? AND frames = ? AND created_at < ?))`,
      )
      .get(day, rulesVersion, mode, metres, metres, frames, metres, frames, createdAt) as {
      ahead: number;
    };
    return row.ahead + 1;
  }

  bestForPlayer(
    day: string,
    rulesVersion: number,
    mode: number,
    playerToken: string,
  ): SubmittedRun | null {
    if (playerToken === "") return null;
    const row = this.db
      .prepare(
        `SELECT * FROM runs
         WHERE day = ? AND rules_version = ? AND mode = ? AND player_token = ? AND rejection IS NULL
         ORDER BY metres DESC, frames ASC, created_at ASC LIMIT 1`,
      )
      .get(day, rulesVersion, mode, playerToken) as RunRow | undefined;
    return row ? toRecord(row) : null;
  }

  /** Every accepted run of a calendar month, for the points board (4.1.11). */
  acceptedInMonth(month: string, rulesVersion: number, mode: number): SubmittedRun[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM runs
         WHERE day LIKE ? AND rules_version = ? AND mode = ? AND rejection IS NULL
         ORDER BY day ASC, metres DESC, frames ASC, created_at ASC`,
      )
      .all(`${month}-%`, rulesVersion, mode) as RunRow[];
    return rows.map(toRecord);
  }

  recordAttempt(day: string, ip: string, at: number): void {
    this.db.prepare(`INSERT INTO attempts (day, ip, at) VALUES (?, ?, ?)`).run(day, ip, at);
  }

  attemptStats(day: string, ip: string): { count: number; lastAt: number } {
    return this.db
      .prepare(
        `SELECT COUNT(*) AS count, COALESCE(MAX(at), 0) AS lastAt FROM attempts
         WHERE day = ? AND ip = ?`,
      )
      .get(day, ip) as { count: number; lastAt: number };
  }

  /* ------------------------------------- the Yeti boards (amendment 8.2.2) */

  /**
   * One entry per wallet: that wallet's best verified run in the window.
   *
   * `day` is a Brisbane day, `month` a Brisbane month, and neither is an
   * all-time board. The ordering is amendment 1's - altitude, then frames,
   * then who got there first - so taking the first row per wallet off an
   * ordered list is that wallet's best run by the board's own definition.
   *
   * **Grouped here rather than in SQL** on purpose: `GROUP BY` with a
   * three-part tiebreak needs a window function or a correlated subquery, and
   * both are harder to read than "walk the ordered rows and keep the first of
   * each". The table holds thousands of rows, not millions, and the index
   * `runs_board_mode` already does the sorting.
   *
   * **Rejected runs and runs with no wallet are not on it.** A run with no
   * address is a Cosmic Jump run or a Yeti run from before Y1, and neither
   * belongs on a board whose rows are wallets.
   */
  bestPerWallet(
    mode: number,
    rulesVersion: number,
    window: { day?: string; month?: string } = {},
    /**
     * The board switch (amendment 8 §8.8.11), as a predicate.
     *
     * It is applied **before** the per-wallet grouping, which is the only
     * order that works: a wallet whose best run is hidden should show its
     * next best, not disappear. With the switch off the predicate is absent
     * and nothing is filtered, which is what the boards do today.
     */
    keep?: (run: SubmittedRun) => boolean,
  ): SubmittedRun[] {
    const clauses = [
      "mode = ?",
      "rules_version = ?",
      "rejection IS NULL",
      `wallet_address <> ${EMPTY}`,
    ];
    const values: (string | number)[] = [mode, rulesVersion];
    if (window.day !== undefined) {
      clauses.push("day = ?");
      values.push(window.day);
    }
    if (window.month !== undefined) {
      clauses.push("day LIKE ?");
      values.push(`${window.month}-%`);
    }
    const rows = this.db
      .prepare(
        `SELECT * FROM runs WHERE ${clauses.join(" AND ")}
         ORDER BY metres DESC, frames ASC, created_at ASC`,
      )
      .all(...values) as RunRow[];

    const best = new Map<string, SubmittedRun>();
    for (const row of rows) {
      const record = toRecord(row);
      if (keep !== undefined && !keep(record)) continue;
      if (!best.has(record.walletAddress)) best.set(record.walletAddress, record);
    }
    return [...best.values()];
  }

  /**
   * A wallet's verified run count and whether it has summited
   * (amendment 8.2.3), **derived rather than counted into a column**.
   *
   * A counter is a second copy of a fact and the two copies drift: a run
   * removed in a clean-up, a verdict reversed, a backup restored, and the
   * counter is wrong with nothing to notice it. A wrong counter is a wrong
   * badge, and a badge cannot be unminted.
   *
   * No rules-version filter, deliberately: "ten verified runs" is about runs
   * the verifier accepted, not about which board they would rank on.
   */
  walletRunStats(address: string, mode: number): { runs: number; summited: boolean } {
    if (address === "") return { runs: 0, summited: false };
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS runs, COALESCE(MAX(summited), 0) AS summited FROM runs
         WHERE wallet_address = ? AND mode = ? AND rejection IS NULL`,
      )
      .get(address, mode) as { runs: number; summited: number };
    return { runs: row.runs, summited: row.summited === 1 };
  }

  /** A wallet's best verified runs in a climb, highest first (amendment 8.5). */
  topRunsForWallet(address: string, mode: number, limit: number): SubmittedRun[] {
    if (address === "") return [];
    const rows = this.db
      .prepare(
        `SELECT * FROM runs
         WHERE wallet_address = ? AND mode = ? AND rejection IS NULL
         ORDER BY metres DESC, frames ASC, created_at ASC LIMIT ?`,
      )
      .all(address, mode, limit) as RunRow[];
    return rows.map(toRecord);
  }

  /**
   * The newest accepted runs of one climb, for the highlights feed.
   *
   * **Not `runsOfClimb`.** That one is the admin page's and deliberately
   * carries everything, refusals included; this is public, so it is the same
   * `rejection IS NULL` and `rules_version` filter every board applies. A run
   * the verifier refused was never a climb, and a run scored under older rules
   * is not comparable with one scored under these.
   *
   * Newest first, which is the whole point: a board is sorted by height and
   * capped, so a climb that happened five minutes ago and did not reach the
   * top is not on it at all.
   */
  recentAccepted(mode: number, rulesVersion: number, limit: number): SubmittedRun[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM runs
         WHERE mode = ? AND rules_version = ? AND rejection IS NULL
         ORDER BY created_at DESC, id DESC LIMIT ?`,
      )
      .all(mode, rulesVersion, limit) as RunRow[];
    return rows.map(toRecord);
  }

  /**
   * Runs of one climb for the admin page (amendment 8.6.4), newest first.
   *
   * Rejected runs are **included**: a `SCORE_MISMATCH` is exactly the run the
   * owner wants to see, and this is the only list that shows it.
   */
  runsOfClimb(mode: number, limit: number, filter: { address?: string } = {}): SubmittedRun[] {
    const clauses = ["mode = ?"];
    const values: (string | number)[] = [mode];
    if (filter.address !== undefined) {
      clauses.push("wallet_address = ?");
      values.push(filter.address);
    }
    const rows = this.db
      .prepare(
        `SELECT * FROM runs WHERE ${clauses.join(" AND ")} ORDER BY created_at DESC LIMIT ?`,
      )
      .all(...values, limit) as RunRow[];
    return rows.map(toRecord);
  }

  /* ---------------- the owner's decisions and the block (amendment 8.8.11) */

  /**
   * Records what the owner decided about one run, with the time.
   *
   * **The verdict is not touched.** `decision` is a second column beside it,
   * so the record keeps both, a decision can be reversed back to the verdict,
   * and a later change to §8.6.8's thresholds cannot silently rewrite what the
   * owner already looked at.
   *
   * Returns false for a run that does not exist, which is what the admin page
   * shows when somebody follows a stale link.
   */
  decideRun(id: string, decision: Decision, at: number): boolean {
    const result = this.db
      .prepare("UPDATE runs SET decision = ?, decided_at = ? WHERE id = ?")
      .run(decision, decision === "" ? 0 : at, id);
    return result.changes > 0;
  }

  /** When this wallet was last unblocked, or 0 for never. */
  unblockedAt(address: string): number {
    if (address === "") return 0;
    const row = this.db
      .prepare("SELECT unblocked_at FROM wallet_unblocks WHERE address = ?")
      .get(address) as { unblocked_at: number } | undefined;
    return row?.unblocked_at ?? 0;
  }

  /** The owner's unblock, at this moment. Running it again moves the time on. */
  unblockWallet(address: string, at: number): void {
    this.db
      .prepare(
        `INSERT INTO wallet_unblocks (address, unblocked_at) VALUES (?, ?)
         ON CONFLICT(address) DO UPDATE SET unblocked_at = excluded.unblocked_at`,
      )
      .run(address, at);
  }

  /** Undoes an unblock, so every bot run counts again (§8.6.6). */
  reblockWallet(address: string): void {
    this.db.prepare("DELETE FROM wallet_unblocks WHERE address = ?").run(address);
  }

  /**
   * Everything the mint gate needs about one wallet, in one query
   * (amendment 8 §8.8.11).
   *
   * Derived from the runs on every read, never counted into a column: a
   * counter is a second copy of a fact, the two copies drift, and a wrong
   * counter is a wrong badge. The `runs_by_wallet` index makes it a lookup.
   *
   * The two `CASE` conditions are `standing.ts`'s own SQL, so a query and a
   * predicate cannot disagree about what a run stands at.
   */
  walletStanding(address: string, mode: number): WalletStanding {
    const unblocked = this.unblockedAt(address);
    if (address === "") {
      return { runs: 0, summited: false, botRuns: 0, blocked: false, unblockedAt: 0 };
    }
    const row = this.db
      .prepare(
        `SELECT
           SUM(CASE WHEN ${SQL_COUNTS_TOWARDS_BADGES} THEN 1 ELSE 0 END) AS runs,
           MAX(CASE WHEN ${SQL_COUNTS_TOWARDS_BADGES} AND summited = 1 THEN 1 ELSE 0 END) AS summited,
           SUM(CASE WHEN ${SQL_COUNTS_AS_BOT} AND created_at > ? THEN 1 ELSE 0 END) AS bot_runs
         FROM runs
         WHERE wallet_address = ? AND mode = ? AND rejection IS NULL`,
      )
      .get(unblocked, address, mode) as {
      runs: number | null;
      summited: number | null;
      bot_runs: number | null;
    };
    const botRuns = row.bot_runs ?? 0;
    return {
      runs: row.runs ?? 0,
      summited: (row.summited ?? 0) === 1,
      botRuns,
      blocked: botRuns >= BOT_RUNS_TO_BLOCK,
      unblockedAt: unblocked,
    };
  }

  /* ------------------------- the minted-badge cache (amendment 8.8.10) */

  cachedMints(
    address: string,
  ): { climber: boolean; summit: boolean; fetchedAt: number } | null {
    const row = this.db
      .prepare("SELECT climber, summit, fetched_at FROM badge_mints WHERE address = ?")
      .get(address) as { climber: number; summit: number; fetched_at: number } | undefined;
    if (row === undefined) return null;
    return { climber: row.climber === 1, summit: row.summit === 1, fetchedAt: row.fetched_at };
  }

  cacheMints(
    address: string,
    mints: { climber: boolean; summit: boolean },
    at: number,
  ): void {
    this.db
      .prepare(
        `INSERT INTO badge_mints (address, climber, summit, fetched_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(address) DO UPDATE SET
           climber = excluded.climber, summit = excluded.summit, fetched_at = excluded.fetched_at`,
      )
      .run(address, mints.climber ? 1 : 0, mints.summit ? 1 : 0, at);
  }

  /* ------------------------------- the blank slate (amendment 8.11) */

  /**
   * **Every** row of one climb, rejected and wallet-less rows included, for
   * the backup that has to exist before anything is cleared (ground rule 5).
   *
   * Not `bestPerWallet` and not `runsOfClimb`: a backup that left out the
   * rows nothing ranks is a backup that loses the rows somebody will one day
   * ask about.
   */
  runsForBackup(mode: number): SubmittedRun[] {
    const rows = this.db
      .prepare(`SELECT * FROM runs WHERE mode = ? ORDER BY created_at ASC`)
      .all(mode) as RunRow[];
    return rows.map(toRecord);
  }

  /**
   * Removes every row of one climb, and returns how many went.
   *
   * It touches `runs` and nothing else - not `open_runs`, not `attempts`, not
   * the wallet tables - so a player signed in through a session stays signed
   * in across the clearing, and no other climb is affected.
   */
  deleteRunsOfClimb(mode: number, before: number = Number.MAX_SAFE_INTEGER): number {
    // `before` (Y3, §8.9.9): only rows created before the switch, so a run
    // somebody finished between the switch and the reset is kept.
    const result = this.db
      .prepare(`DELETE FROM runs WHERE mode = ? AND created_at < ?`)
      .run(mode, before);
    return result.changes;
  }

  /** Whether a run with this id is stored. For the reset's `--restore`. */
  hasRun(id: string): boolean {
    return this.db.prepare("SELECT 1 FROM runs WHERE id = ?").get(id) !== undefined;
  }

  /* ------------------------------ the SuiNS name cache (amendment 8.3) */

  /**
   * What the cache holds for a set of addresses, however old it is.
   *
   * Freshness is not decided here: this answers "what was read, and when",
   * and the resolver in `names.ts` decides what counts as fresh. One query
   * for a whole board rather than one per row, because a board asks about
   * twenty wallets at once.
   *
   * An address never looked up is simply absent from the map. An address
   * that was looked up and has no name is present with an **empty** name,
   * which is a fact worth remembering (amendment 8.3).
   */
  cachedNames(addresses: readonly string[]): Map<string, { name: string; fetchedAt: number }> {
    const found = new Map<string, { name: string; fetchedAt: number }>();
    const wanted = [...new Set(addresses.filter((address) => address !== ""))];
    if (wanted.length === 0) return found;
    const holes = wanted.map(() => "?").join(", ");
    const rows = this.db
      .prepare(`SELECT address, name, fetched_at FROM suins_names WHERE address IN (${holes})`)
      .all(...wanted) as { address: string; name: string; fetched_at: number }[];
    for (const row of rows) found.set(row.address, { name: row.name, fetchedAt: row.fetched_at });
    return found;
  }

  /**
   * Remembers what a lookup said about one address.
   *
   * Only ever called for a lookup that **answered** - with a name, or with
   * "this address has none". A lookup that failed writes nothing, because a
   * network error is not evidence that somebody has no name (amendment 8.3),
   * and caching one would hide a real name for a day.
   */
  cacheName(address: string, name: string, at: number): void {
    if (address === "") return;
    this.db
      .prepare(
        `INSERT INTO suins_names (address, name, fetched_at) VALUES (?, ?, ?)
         ON CONFLICT(address) DO UPDATE SET name = excluded.name, fetched_at = excluded.fetched_at`,
      )
      .run(address, name, at);
  }

  allRuns(day?: string): SubmittedRun[] {
    const rows = (
      day === undefined
        ? this.db.prepare(`SELECT * FROM runs ORDER BY created_at ASC`).all()
        : this.db.prepare(`SELECT * FROM runs WHERE day = ? ORDER BY created_at ASC`).all(day)
    ) as RunRow[];
    return rows.map(toRecord);
  }
}
