/**
 * Run handling (spec 6.1, 6.2; amendment 4.1). Kept free of HTTP so it can be
 * tested directly and driven from scripts.
 *
 * The authoritative score is always the one computed here by replaying. There
 * is no score field on the wire that this service is willing to believe.
 */
import { createHash, randomUUID } from "node:crypto";
import { Mode, RULES_VERSION, isMode, runTape } from "@cosmic-jump/core";
import {
  type ChunkKeys,
  type DailyBoardResponse,
  HIGHLIGHTS_LIMIT,
  type HighlightsResponse,
  type LeaderboardEntry,
  type MonthlyBoardEntry,
  type MonthlyBoardResponse,
  type OpenRunResponse,
  type Rejection,
  type RunLatency,
  type SubmitRunResponse,
  SUBMITTABLE_TAPE_VERSIONS,
  TapeError,
  type YetiBoardEntry,
  type YetiBoardResponse,
  type YetiProfileResponse,
  type YetiMintNoteResponse,
  type YetiBoardWindow,
  dayAt,
  dayBounds,
  decodeTapeBytes,
  isDay,
  isMonth,
  monthOf,
  shortAddress,
} from "@cosmic-jump/shared";
import { BANDS, type BandParams } from "@cosmic-jump/bands";
import { needsWallet } from "./climbs.js";
import type { Store, SubmittedRun } from "./db.js";
import { type Badges, type CabinetFacts, developmentBadges } from "./badges.js";
import { type BadgeChain, mintCall } from "./badgeChain.js";
import { type EligibilitySigner, NOTE_TTL_MS } from "./eligibility.js";
import { type MintReader, type Mints, noMints } from "./mints.js";
import { CLIMBER_RUNS } from "./badges.js";
import { type YetiVisibility, showEverything } from "./visibility.js";
import type { Decision } from "./standing.js";
import { type Names, addressesOnly } from "./names.js";
import { pace } from "./pace.js";
import { ReplayCache, rocketBurstChunks } from "./replay.js";
import { type RecordSigner, type VerifiedRun, sha256Hex } from "./record.js";
import type { SqliteRunStore } from "./runs.js";
import { type SignalMoment, analyse } from "./signals.js";
import { verdictOf } from "./verdict.js";

/** Spec 6.2: submissions per IP per day, plus one per 10 seconds. */
export const MAX_SUBMISSIONS_PER_DAY = 30;
export const MIN_SUBMISSION_GAP_MS = 10_000;

/**
 * Amendment 4.1.6 rate-limits `open` per address without saying by how much.
 * An opened run that is never submitted costs a row and nothing else, so these
 * are generous: they exist to stop a script filling the table, not to ration
 * play. Starting points.
 */
export const MAX_OPENS_PER_DAY = 200;
export const MIN_OPEN_GAP_MS = 2_000;

const LEADERBOARD_LIMIT = 100;

/**
 * How many rows a Yeti board hands back (amendment 8.2.2).
 *
 * Twenty, which is the landing page's board (open question 8): a readable
 * page on a phone, and one entry per wallet rather than one per run, so twenty
 * rows are twenty players.
 */
export const YETI_BOARD_LIMIT = 20;

/** How many of a wallet's climbs its profile lists (amendment 8.5). */
export const YETI_PROFILE_RUNS = 5;

export interface OpenInput {
  ip: string;
  playerToken?: string;
  /**
   * The climb (amendment 5). Absent from a client built before it, which can
   * only climb the classic climb, so absent means 0.
   */
  mode?: number;
  /**
   * The wallet the request's session signs in (amendment 8.1.3).
   *
   * Resolved from the session header by the route, because the route is where
   * a credential is read; the rule about which climbs need one is here,
   * because that is a rule about the game.
   *
   * **Three values, and the difference matters.** An address is a signed-in
   * wallet. `""` is "this server looked, and nobody is signed in" - which is
   * what refuses a Yeti climb. **Absent** is "this server cannot check a
   * session at all", because it was built with no wallet routes: a
   * development run and every unit test that does not care. Such a server
   * cannot sign anybody in either, so requiring a session there would make
   * Yeti Jump unplayable rather than gated - the same shape the invite gate
   * already has, where no code configured means no gate.
   *
   * A production server always has the wallet routes (`index.ts` builds them
   * unconditionally), so "absent" never happens there.
   */
  walletAddress?: string;
}

export interface SubmitInput {
  runId: string;
  tape: string;
  nickname: string;
  /**
   * The costume, outside the tape because it is cosmetic (amendment 4.7.2,
   * v1.2). Absent from an older client. Nothing here validates it against the
   * character list: the verifier has no character list, by design - costumes
   * are an asset-pipeline fact - and a wrong id costs a viewer the right
   * costume and nothing else. The route's pattern is the only check, and it
   * is there to keep the column a usable identifier rather than to vouch for
   * it.
   */
  characterId?: string;
  ip: string;
  /**
   * The client's network log for the climb (Phase 3H, decision J). Outside
   * the tape and outside the signed record: it describes the delivery of the
   * column, not the climb, and nothing is ranked on it.
   */
  latency?: RunLatency;
}

/** What the service is told about the deployment it is part of (Phase 3H). */
export interface ServiceOptions {
  /**
   * Where a wallet's display name comes from (amendment 8.3). Absent means
   * shortened addresses and no lookup, which is every unit test and a
   * development run.
   */
  readonly names?: Names;
  /**
   * The trophy cabinet and the art behind it (amendment 8.7). Absent is the
   * development cabinet, whose art addresses are derived from a development
   * secret and mean nothing outside the process that built them.
   */
  readonly badges?: Badges;
  /**
   * Which badges a wallet owns, read from the chain (amendment 8 §8.8.10).
   * Absent is a reader that says "nothing", which is every unit test and a
   * development run - and a working cabinet, because minting is simply not
   * offered.
   */
  readonly mints?: MintReader;
  /**
   * Where the badge contract is, and what to call on it (§8.8.10). Absent
   * means this server offers no mint: the note route answers 404 and no slot
   * is mintable.
   */
  readonly badgeChain?: BadgeChain | null;
  /**
   * The key that signs an eligibility note (§8.8.6). Absent means the same
   * as an absent contract: no note can be signed, so none is offered.
   */
  readonly eligibility?: EligibilitySigner | null;
  /**
   * The board switch (§8.8.11). Absent shows everything, which is what it
   * does today and what every unit test expects unless it says otherwise.
   */
  readonly visibility?: YetiVisibility;
  /**
   * The Summit reveal (§8.9.8). Absent is never revealed, which is what every
   * server before Y3 did and what every unit test expects unless it says so.
   */
  readonly reveal?: { revealed(): boolean; check(): Promise<boolean> };
  /**
   * Tag every run this process stores as a play-test run (decision E).
   *
   * On by default, because every run stored anywhere today is one. The launch
   * turns it off with `COSMIC_JUMP_PLAYTEST=0`, and the launch leaderboard is
   * then `WHERE playtest = 0` without anyone deleting anything.
   */
  readonly playtest?: boolean;
}

export type OpenResult = { ok: true; run: OpenRunResponse } | { ok: false; rejection: Rejection };

const refuse = (rejection: Rejection): SubmitRunResponse => ({
  accepted: false,
  metres: 0,
  frames: 0,
  summited: false,
  struck: false,
  rank: null,
  rejection,
  flags: [],
});

const toEntry = (record: SubmittedRun, rank: number): LeaderboardEntry => ({
  rank,
  nickname: record.nickname,
  metres: record.metres,
  frames: record.frames,
  summited: record.summited,
  runId: record.id,
  at: record.createdAt,
});

/** Altitude, then frames, then who got there first. */
const byScore = (a: SubmittedRun, b: SubmittedRun): number =>
  b.metres - a.metres || a.frames - b.frames || a.createdAt - b.createdAt;

interface MonthlyTally {
  playerToken: string;
  nickname: string;
  points: number;
  days: number;
  best: SubmittedRun;
}

export class Service {
  private readonly replays: ReplayCache;
  /** Amendment 8.3. Display only, and never on the path of a climb. */
  private readonly names: Names;
  /** Amendment 8.7. The only thing that knows what a badge is called. */
  private readonly badges: Badges;
  /** Amendment 8.8.10. What a wallet owns on-chain, cached. */
  private readonly mints: MintReader;
  /** Amendment 8.8.11. The board switch, read from one place. */
  private readonly visibility: YetiVisibility;

  constructor(
    private readonly store: Store,
    private readonly runs: SqliteRunStore,
    private readonly signer: RecordSigner,
    private readonly now: () => number = Date.now,
    bands: readonly BandParams[] = BANDS,
    private readonly options: ServiceOptions = {},
  ) {
    this.replays = new ReplayCache(rocketBurstChunks(bands));
    this.names = options.names ?? addressesOnly;
    this.badges = options.badges ?? developmentBadges;
    this.mints = options.mints ?? noMints;
    this.visibility = options.visibility ?? showEverything;
  }

  /** Whether this server can offer a mint at all (§8.8.10). */
  get minting(): boolean {
    return (this.options.badgeChain ?? null) !== null && (this.options.eligibility ?? null) !== null;
  }

  /** Which network a wallet has to be on to mint here, for the page to say. */
  get badgeNetwork(): string {
    return this.options.badgeChain?.network ?? "";
  }

  /** The verifier's public key, so a signature over a record can be checked. */
  get publicKeyHex(): string {
    return this.signer.publicKeyHex;
  }

  /** Throws if the storage cannot be read. The health check's whole body. */
  ready(): void {
    this.store.check();
  }

  async open(input: OpenInput): Promise<OpenResult> {
    const at = this.now();
    const { opensAt } = dayBounds(dayAt(at));
    const opens = this.runs.opensSince(input.ip, opensAt);
    if (opens.count >= MAX_OPENS_PER_DAY) return { ok: false, rejection: "RATE_LIMITED" };
    if (at - opens.lastAt < MIN_OPEN_GAP_MS) return { ok: false, rejection: "RATE_LIMITED" };

    const mode = input.mode ?? Mode.CLASSIC;
    if (!isMode(mode)) return { ok: false, rejection: "MODE_MISMATCH" };

    /**
     * The wallet, where the climb needs one (amendment 8.1.3).
     *
     * **This is the only place a climb is refused for want of a wallet**, and
     * that is the design rather than an implementation detail: a player is
     * asked to connect before the climb starts, never part-way through, and
     * the way to guarantee that is for no later request to ask.
     */
    const walletAddress = input.walletAddress ?? "";
    if (input.walletAddress !== undefined && needsWallet(mode) && walletAddress === "") {
      return { ok: false, rejection: "WALLET_REQUIRED" };
    }

    const run = await this.runs.open(input.ip, at, input.playerToken, mode, walletAddress);
    return { ok: true, run };
  }

  /**
   * One chunk's keys, if the tape so far entitles the client to it
   * (amendment 4.1.6 v1.2).
   *
   * **The tape is the only statement about altitude the server can trust.** A
   * claimed height is a number the client chose; a tape replays. So every
   * request carries the tape so far, the server replays it - resuming from
   * the last one, through `ReplayCache` - and refuses anything beyond the
   * chunk holding the highest row reached plus the prefetch, raised while a
   * Rocket is burning by the burst's own fixed distance.
   *
   * **A refusal is a 404**, the same answer as "past the summit", and that is
   * deliberate: a client that could tell the two apart could binary-search
   * for the summit, which is the leak this route was closing in the first
   * place.
   *
   * An absent tape is treated as an empty one rather than as a special case.
   * An empty tape puts the player on row 0, which entitles them to exactly
   * the chunks `open` already handed over - so an old client still starts a
   * run and still cannot walk the column.
   */
  chunk(runId: string, index: number, tape?: string): Promise<ChunkKeys | null> {
    const at = this.now();
    const column = this.runs.columnForRun(runId);
    if (column === null) return Promise.resolve(null);

    let steer: Int8Array = new Int8Array(0);
    let fire: Int8Array = new Int8Array(0);
    let factionId = 0;
    // The climb is the run's, not the request's (amendment 5). A tape naming
    // another climb describes some other run, so it proves nothing about this
    // one and is refused like any other over-reach.
    const mode = this.runs.modeOfRun(runId) ?? Mode.CLASSIC;
    if (tape !== undefined && tape !== "") {
      try {
        const decoded = decodeTapeBytes(tape);
        if (!SUBMITTABLE_TAPE_VERSIONS.includes(decoded.tape.v)) return Promise.resolve(null);
        if ((decoded.tape.modeId ?? Mode.CLASSIC) !== mode) {
          this.replays.refuse(runId);
          return Promise.resolve(null);
        }
        steer = decoded.tape.steer;
        fire = decoded.tape.fire;
        factionId = decoded.tape.factionId;
      } catch {
        // A tape that will not decode proves nothing about where the player
        // is, so it buys nothing: refused like any other over-reach.
        this.replays.refuse(runId);
        return Promise.resolve(null);
      }
    }

    const bound = this.replays.bound(runId, column, steer, fire, factionId, at, mode);
    if (index > bound.allowed) {
      this.replays.refuse(runId);
      return Promise.resolve(null);
    }

    return this.runs.chunk(runId, index, at);
  }

  async submit(input: SubmitInput): Promise<SubmitRunResponse> {
    const at = this.now();
    const day = dayAt(at);

    // Rate limiting runs before decoding, so a flood of rubbish costs nothing.
    const attempts = this.store.attemptStats(day, input.ip);
    if (attempts.count >= MAX_SUBMISSIONS_PER_DAY) return refuse("RATE_LIMITED");
    if (at - attempts.lastAt < MIN_SUBMISSION_GAP_MS) return refuse("RATE_LIMITED");
    this.store.recordAttempt(day, input.ip, at);

    const opened = await this.runs.forReplay(input.runId);
    if (opened === null) return refuse("UNKNOWN_RUN");
    if (opened.submittedAt !== null || this.store.runForOpenRun(opened.runId) !== null) {
      return refuse("RUN_ALREADY_SUBMITTED");
    }

    let decoded;
    try {
      decoded = decodeTapeBytes(input.tape);
    } catch (error) {
      // The run stays open: a decode failure is a client bug, and taking the
      // player's climb away for it would be a second bug on top of the first.
      return refuse(error instanceof TapeError ? error.rejection : "BAD_ENCODING");
    }
    const { tape, bytes } = decoded;
    // v2 is still taken (amendment 5): a client built before the climbs
    // existed sends it, and it can only have climbed the classic climb.
    if (!SUBMITTABLE_TAPE_VERSIONS.includes(tape.v)) return refuse("UNSUPPORTED_VERSION");
    // And the climb on the tape has to be the one the run was opened for. The
    // run stays open, as for a decode failure: this is a client bug, not a
    // climb to take away.
    const mode = tape.modeId ?? Mode.CLASSIC;
    if (mode !== opened.mode) return refuse("MODE_MISMATCH");

    const tapeHash = createHash("sha256").update(bytes).digest("hex");
    if (this.store.findByTapeHash(day, tapeHash)) return refuse("DUPLICATE_TAPE");

    // The replay. Everything above this line is bookkeeping.
    const column = this.runs.columnOf(opened);
    const result = runTape(column.source, tape.steer, tape.fire, tape.factionId, mode);
    const { signals, flags } = analyse(column.source, tape.steer, tape.fire, tape.factionId, mode);
    const paced = pace({
      chunkFrames: result.chunkFrames,
      keyRequests: opened.keyRequests,
      openedAt: opened.openedAt,
      rocketFrames: result.rocketFrames,
    });

    // What the chunk route saw while the run was open. Recorded, not enforced:
    // a rewritten prefix is a strong signal and a terrible gate, because the
    // one thing it cannot distinguish is a client that crashed and resumed.
    const routeFlags = this.replays.rewrote(opened.runId) ? ["TAPE_REWRITE"] : [];
    const refusals = this.replays.refusals(opened.runId);
    this.replays.forget(opened.runId);

    this.runs.markSubmitted(opened.runId, at);

    const mismatch = result.metres !== tape.claimedMetres || result.frames !== tape.claimedFrames;
    const allFlags = [...flags, ...paced.flags, ...routeFlags];
    /**
     * The verdict (amendment 8.6), computed from the flags this replay
     * produced, for a climb that needs a wallet and for no other.
     *
     * It is computed **before** the mismatch is dealt with, so that a
     * rejected run is judged too: the admin page shows rejected Yeti runs,
     * and a `SCORE_MISMATCH` beside two strong signals is exactly the pair the
     * owner wants to see together.
     */
    const judged = needsWallet(mode) ? verdictOf(allFlags) : null;
    const seedHash = sha256Hex(opened.masterSeed);
    const id = randomUUID();

    const verified: VerifiedRun = {
      runId: id,
      tapeHash,
      seedHash,
      metres: result.metres,
      frames: result.frames,
      rulesVersion: RULES_VERSION,
      verifiedAt: at,
    };

    const record: SubmittedRun = {
      id,
      day,
      nickname: input.nickname.trim().slice(0, 16),
      metres: result.metres,
      frames: result.frames,
      tape: input.tape,
      tapeHash,
      traceHash: result.traceHash,
      claimedMetres: tape.claimedMetres,
      claimedFrames: tape.claimedFrames,
      clientBuild: tape.clientBuild,
      flags: allFlags,
      signals: {
        ...(signals as unknown as Record<string, number>),
        ...paced.signals,
        chunksRefused: refusals,
      },
      rulesVersion: RULES_VERSION,
      summited: result.summited,
      struck: result.struck,
      thorny: result.outcome === "thorny",
      burned: result.outcome === "burned",
      // Which board the run belongs on (amendment 5). Not in the signed
      // record: the record's tapeHash already commits to the tape, and the
      // climb is a byte of the tape.
      mode,
      ip: input.ip,
      createdAt: at,
      rejection: mismatch ? "SCORE_MISMATCH" : null,
      openRunId: opened.runId,
      playerToken: opened.playerToken,
      seedHash,
      // Only an accepted run is signed: a signature over a record the verifier
      // does not stand behind would be worth exactly nothing, and worse than
      // nothing if anyone treated it as a claim.
      signature: mismatch ? "" : this.signer.sign(verified),
      // Not in the signed record, deliberately: the record commits to what the
      // run scored, and the costume is not part of that. Signing it would mean
      // a cosmetic field could invalidate a signature.
      characterId: input.characterId ?? "",
      // Straight off the replay, like the score: what the client claims it
      // shot is not interesting, and is not asked for.
      shotsFired: result.shots,
      defeated: result.defeats,
      // Phase 3C, off the replay like everything else here. Power-ups are the
      // first system whose whole point is player choice, so how often each one
      // is actually taken is the first question anyone will ask of it.
      pickedUp: result.taken,
      haloRescues: result.haloRescues,
      bubblePops: result.bubblePops,
      // Phase 3D, decision H. Off the replay like everything else here: what
      // the client thinks its Halo destroyed is not asked for.
      haloDefeats: result.haloDefeats,
      // Phase 3H, decision E. Every run this process stores is a play-test
      // run until the launch says otherwise.
      playtest: this.options.playtest ?? true,
      // Decision J. The one figure here that is the client's word rather than
      // the replay's, which is why it is kept apart from `signals` and why
      // nothing reads it back: it is a measurement of the network, to set
      // ROWS_PER_CHUNK and PREFETCH_CHUNKS from one day.
      latency: input.latency === undefined ? {} : { ...input.latency },
      /**
       * The wallet (amendment 8.2.1), from the **opened run** rather than
       * from this submission. The address was fixed when the climb began and
       * nothing on the wire can move it, which is what makes a board keyed on
       * it worth having.
       */
      walletAddress: opened.walletAddress,
      // The bot verdict (amendment 8.6), in shadow mode: stored, shown on the
      // admin page, and read by nothing else in Y1. Only a climb that needs a
      // wallet is judged, because only those lead to a badge - and a verdict
      // on a Cosmic Jump run would be a number nothing could ever act on.
      verdict: judged === null ? "" : judged.verdict,
      verdictScore: judged === null ? 0 : judged.score,
      // Nobody has decided anything about a run that was stored a moment ago
      // (amendment 8 §8.8.11). The owner's decision is a second column beside
      // the verdict and never overwrites it.
      decision: "",
      decidedAt: 0,
    };
    this.store.insertRun(record);

    if (mismatch) {
      // In a correct build this count is zero. A non-zero count is either a
      // determinism bug or a tampering attempt, and both matter.
      console.error(
        "cosmic-jump: SCORE_MISMATCH",
        JSON.stringify({
          runId: record.id,
          openRunId: opened.runId,
          clientBuild: tape.clientBuild,
          claimed: { metres: tape.claimedMetres, frames: tape.claimedFrames },
          replayed: { metres: result.metres, frames: result.frames },
          traceHash: result.traceHash,
          starved: result.starved,
        }),
      );
      return {
        accepted: false,
        metres: result.metres,
        frames: result.frames,
        summited: result.summited,
        struck: result.struck,
        rank: null,
        rejection: "SCORE_MISMATCH",
        flags: allFlags,
        // The row exists even though the run does not count, so feedback
        // about it has somewhere to go (Phase 3H, decision F) - and a
        // mismatch is exactly the run the owner wants to hear about.
        runId: id,
      };
    }

    return {
      accepted: true,
      metres: result.metres,
      frames: result.frames,
      summited: result.summited,
      struck: result.struck,
      rank: this.store.rankOf(day, RULES_VERSION, mode, record.metres, record.frames, record.createdAt),
      flags: allFlags,
      // What the stored run is called, so the client can attach feedback to
      // it and so a player could ask for its signed record (amendment 4.8.2).
      runId: id,
    };
  }

  /**
   * One climb's daily board (amendment 5). The climbs are not one contest -
   * a metre with fire behind it is not a metre without - so each has its own
   * board, and the classic climb's is the board it always was.
   */
  dailyBoard(day: string, playerToken: string, mode: number = Mode.CLASSIC): DailyBoardResponse | null {
    if (!isDay(day) || !isMode(mode)) return null;

    const entries = this.store
      .leaderboard(day, RULES_VERSION, mode, LEADERBOARD_LIMIT)
      .map((record, index) => toEntry(record, index + 1));

    const mine = this.store.bestForPlayer(day, RULES_VERSION, mode, playerToken);
    const best = mine
      ? toEntry(
          mine,
          this.store.rankOf(day, RULES_VERSION, mode, mine.metres, mine.frames, mine.createdAt),
        )
      : null;

    return { day, ...dayBounds(day), entries, best };
  }

  /**
   * Points per daily percentile, summed over the month (amendment 4.1.11).
   *
   *   points = ceil(100 x (N - rank + 1) / N)
   *
   * where N is the number of distinct players with a verified run that day and
   * rank is that player's daily rank. First place scores 100 whatever N is;
   * last place scores at least 1. Every day of the month counts, with no cap,
   * which is the whole point: playing every day beats one lucky climb.
   */
  monthlyBoard(
    month: string,
    playerToken: string,
    mode: number = Mode.CLASSIC,
  ): MonthlyBoardResponse | null {
    if (!isMonth(month) || !isMode(mode)) return null;

    const byDay = new Map<string, SubmittedRun[]>();
    for (const run of this.store.acceptedInMonth(month, RULES_VERSION, mode)) {
      const list = byDay.get(run.day);
      if (list) list.push(run);
      else byDay.set(run.day, [run]);
    }

    const tallies = new Map<string, MonthlyTally>();
    for (const runsOfDay of byDay.values()) {
      const bestOf = new Map<string, SubmittedRun>();
      for (const run of runsOfDay) {
        const held = bestOf.get(run.playerToken);
        if (held === undefined || byScore(run, held) < 0) bestOf.set(run.playerToken, run);
      }
      const ranked = [...bestOf.values()].sort(byScore);
      const n = ranked.length;
      ranked.forEach((run, index) => {
        const points = Math.ceil((100 * (n - (index + 1) + 1)) / n);
        const tally = tallies.get(run.playerToken);
        if (tally === undefined) {
          tallies.set(run.playerToken, {
            playerToken: run.playerToken,
            nickname: run.nickname,
            points,
            days: 1,
            best: run,
          });
          return;
        }
        tally.points += points;
        tally.days += 1;
        if (byScore(run, tally.best) < 0) {
          tally.best = run;
          tally.nickname = run.nickname;
        }
      });
    }

    // Ties on monthly points break on the higher single best daily run, then
    // on frames - the same order the daily board uses, one level up.
    const ordered = [...tallies.values()].sort(
      (a, b) => b.points - a.points || byScore(a.best, b.best),
    );

    const entries: MonthlyBoardEntry[] = ordered
      .slice(0, LEADERBOARD_LIMIT)
      .map((tally, index) => ({
        rank: index + 1,
        nickname: tally.nickname,
        points: tally.points,
        days: tally.days,
        bestMetres: tally.best.metres,
        bestFrames: tally.best.frames,
      }));

    const mineIndex = ordered.findIndex((tally) => tally.playerToken === playerToken);
    const mine = ordered[mineIndex];
    const best: MonthlyBoardEntry | null =
      playerToken === "" || mine === undefined
        ? null
        : {
            rank: mineIndex + 1,
            nickname: mine.nickname,
            points: mine.points,
            days: mine.days,
            bestMetres: mine.best.metres,
            bestFrames: mine.best.frames,
          };

    return { month, entries, best };
  }

  /* --------------------------------- the Yeti boards (amendment 8.2.2) */

  /**
   * One of Yeti Jump's three height boards: one entry per wallet, that
   * wallet's best verified run in the window.
   *
   * **Three windows, one shape.** Today, This month and All time differ only
   * in which rows are considered, so they are one method with a window rather
   * than three that could drift. All time is the one a visitor sees first,
   * because it is the one that is never empty.
   *
   * **It is not the points board.** Amendment 4.1.11's monthly board sums
   * points per daily percentile, which rewards playing every day - the right
   * shape for a contest among friends and the wrong one for a page that
   * answers "how high has anyone got". Cosmic Jump's points board is
   * untouched; this is climb 10's alone (amendment 8.2.2).
   *
   * `address` is the caller's own wallet, if their session names one, and only
   * decides which row comes back as `best`. A caller with none gets the board
   * and no row of their own, which is what a visitor with no wallet sees.
   */
  async yetiBoard(
    window: YetiBoardWindow,
    at: number,
    address = "",
    limit = YETI_BOARD_LIMIT,
  ): Promise<YetiBoardResponse> {
    const day = dayAt(at);
    const key = window === "day" ? day : window === "month" ? monthOf(day) : "";
    const scope =
      window === "day" ? { day } : window === "month" ? { month: monthOf(day) } : {};
    const ranked = this.store.bestPerWallet(Mode.YETI, RULES_VERSION, scope, this.onTheBoard());

    const shown = ranked.slice(0, limit);
    const mineIndex = address === ""
      ? -1
      : ranked.findIndex((run) => run.walletAddress === address);
    const mine = mineIndex < 0 ? null : (ranked[mineIndex] as SubmittedRun);

    // One lookup for every address that will be rendered, including the
    // caller's own row when it is below the cut.
    const wanted = [...new Set([...shown, ...(mine === null ? [] : [mine])].map((run) => run.walletAddress))];
    const names = await this.names.namesFor(wanted);
    const named = (run: SubmittedRun, rank: number): YetiBoardEntry => {
      const name = names.get(run.walletAddress) ?? {
        name: shortAddress(run.walletAddress),
        named: false,
      };
      return {
        rank,
        address: run.walletAddress,
        name: name.name,
        named: name.named,
        metres: run.metres,
        frames: run.frames,
        summited: run.summited,
        runId: run.id,
        at: run.createdAt,
      };
    };

    return {
      window,
      key,
      entries: shown.map((run, index) => named(run, index + 1)),
      best: mine === null ? null : named(mine, mineIndex + 1),
    };
  }

  /* --------------------------- recent highlights (the panels brief, 3) */

  /**
   * The newest verified climbs of one climb, for the feed under the side
   * panel's leaderboard.
   *
   * **The smallest read-only route the feed could be built on**, which is the
   * condition the brief sets for adding one at all. It answers a question no
   * existing route answers: a board is sorted by height and capped, so a climb
   * that happened five minutes ago and did not reach the top is not on any of
   * them. Nothing here writes, nothing here is a verdict, and no score depends
   * on it.
   *
   * **Named the way this climb's own board names a climber**, which is the
   * only thing in here that differs per climb: a nickname in Cosmic Jump, and
   * the wallet's SuiNS name or its shortened address in Yeti Jump (amendment
   * 8.3). The page is handed names and never decides between them.
   *
   * **No rank.** Where a climb stands is the board's business and the page
   * already has the board it draws this beside; a rank sent from here could
   * disagree with the rank printed an inch above it.
   *
   * The board switch applies, exactly as it applies to the boards: with it on,
   * a run this server would keep off a board is kept out of here too.
   */
  async highlights(
    mode: number,
    limit = HIGHLIGHTS_LIMIT,
  ): Promise<HighlightsResponse | null> {
    if (!isMode(mode)) return null;

    const keep = this.onTheBoard();
    // A few more than are wanted, because the switch may take some out.
    const recent = this.store
      .recentAccepted(mode, RULES_VERSION, limit * 4)
      .filter((run) => keep === undefined || keep(run))
      .slice(0, limit);

    /**
     * A wallet's climb is shown under the wallet's name, and a player token's
     * under the nickname they typed. Which one a climb has is decided by the
     * climb it is in and not by what happens to be on the row, so that a
     * Cosmic Jump run by somebody who has also linked a wallet is still shown
     * the way Cosmic Jump shows names.
     */
    const byWallet = mode === Mode.YETI;
    const names = byWallet
      ? await this.names.namesFor([...new Set(recent.map((run) => run.walletAddress))])
      : new Map<string, { name: string; named: boolean }>();

    return {
      mode,
      entries: recent.map((run) => {
        const wallet = byWallet
          ? (names.get(run.walletAddress) ?? {
              name: shortAddress(run.walletAddress),
              named: false,
            })
          : { name: run.nickname, named: false };
        return {
          name: wallet.name,
          named: wallet.named,
          metres: run.metres,
          frames: run.frames,
          summited: run.summited,
          at: run.createdAt,
          runId: run.id,
        };
      }),
    };
  }

  /**
   * A wallet's verified Yeti run count and whether it has summited
   * (amendment 8.2.3). Derived from the runs on every read, never counted
   * into a column: a wrong counter is a wrong badge.
   */
  yetiWalletStats(address: string): { runs: number; summited: boolean } {
    return this.store.walletRunStats(address, Mode.YETI);
  }

  /* ------------------------------ the public profile (amendment 8.5) */

  /**
   * One wallet's public profile: its name, its best climbs, how many it has
   * had verified, and its trophy cabinet.
   *
   * **Public and read-only.** No session, no invite code and nothing of the
   * reader's: a judge following a name off the board must land somewhere that
   * needs nothing of them. There is no route on this page that writes.
   *
   * **A wallet that has never played gets a profile**, with no runs and a
   * locked cabinet. A 404 would be wrong - the address is real, the wallet
   * simply has not climbed.
   *
   * **This is where the secret badge is decided** (§8.7.1). The cabinet comes
   * from `Badges`, which is in the verifier and nowhere else, and for a wallet
   * that has not summited the Summit slot is not in the list at all. An absent
   * key says nothing; a null one says there is something.
   *
   * What it deliberately leaves out: no IP, no player token, no nickname, no
   * feedback, no latency, no signals, **no verdict**, and no rejected runs.
   */
  async yetiProfile(
    address: string,
    viewer = "",
    options: { fresh?: boolean } = {},
  ): Promise<YetiProfileResponse> {
    /**
     * Whether the reader **is** this wallet, which decides two things: whether
     * the Summit slot is in the cabinet for a wallet that has not minted (the
     * owner's answer to open question 10), and whether any slot is offered a
     * Mint button. Everything else on a profile is the same for everybody, and
     * no session is needed for any of it.
     */
    const own = viewer !== "" && viewer === address;
    const facts = await this.cabinetFacts(address, own, options.fresh === true);
    const keep = this.onTheBoard();
    const top = this.store
      .topRunsForWallet(address, Mode.YETI, YETI_PROFILE_RUNS + 20)
      .filter((run) => keep === undefined || keep(run))
      .slice(0, YETI_PROFILE_RUNS);
    const names = await this.names.namesFor([address]);
    const name = names.get(address) ?? { name: shortAddress(address), named: false };
    const reveal = this.badges.reveal(facts);

    return {
      address,
      name: name.name,
      named: name.named,
      runs: facts.runs,
      summited: facts.summited,
      top: top.map((run) => ({
        metres: run.metres,
        frames: run.frames,
        at: run.createdAt,
        summited: run.summited,
        characterId: run.characterId,
        runId: run.id,
      })),
      trophies: this.badges.cabinet(facts),
      ...(reveal === undefined ? {} : { reveal }),
    };
  }

  /**
   * Everything the cabinet is drawn from, for one wallet (amendment 8 §8.8.10
   * and §8.8.11).
   *
   * **The counts are the badge-counting ones**, not every accepted run. From
   * Y2 "verified" tightens to "verified and clean, or cleared by the owner"
   * (§8.2.5), so a run waiting in review counts towards no badge - and the
   * progress bar has to agree with the gate, or a player sees ten of ten and
   * a button that will not light.
   *
   * **It never says why.** A count that is lower than the player expected is
   * all they see; no verdict, no signal and no number reaches them (§8.6.1).
   */
  private async cabinetFacts(
    address: string,
    own: boolean,
    fresh: boolean,
  ): Promise<CabinetFacts> {
    const standing = this.store.walletStanding(address, Mode.YETI);
    const minted = await this.mintedBadges(address, fresh);
    return {
      runs: standing.runs,
      summited: standing.summited,
      own,
      minted,
      revealed: await this.summitRevealed(),
      // A Mint button is offered only to the wallet itself, only for a badge
      // it has earned and not minted, and only when this server would really
      // sign the note. Asking the gate rather than guessing means the button
      // and the route cannot disagree.
      mintable: own && this.wouldSign(standing, "climber", minted),
      mintableSummit: own && this.wouldSign(standing, "summit", minted),
    };
  }

  /**
   * Whether the Summit badge may be described (§8.9.8). Reads the chain at
   * most every five minutes, and never again once it has said yes.
   */
  async summitRevealed(): Promise<boolean> {
    const reveal = this.options.reveal ?? null;
    if (reveal === null) return false;
    return await reveal.check().catch(() => reveal.revealed());
  }

  /** What a wallet owns on-chain, or null when this server could not tell. */
  private async mintedBadges(address: string, fresh: boolean): Promise<Mints | null> {
    if (!this.minting) return null;
    const reader = this.mints as MintReader & {
      mintsFor(address: string, fresh?: boolean): Promise<Mints | null>;
    };
    return await reader.mintsFor(address, fresh).catch(() => null);
  }

  /* ------------------------------ the mint gate (amendment 8 §8.6.7) */

  /**
   * Whether this server would sign an eligibility note, right now.
   *
   * §8.6.7's rule, in full, and **it is checked at the moment of signing,
   * never earlier**: a note signed in advance and stored would be a note that
   * outlived the facts it was about.
   *
   * - **Yeti Climber**: at least ten accepted Yeti runs standing at clean or
   *   cleared;
   * - **the other badge**: at least one accepted summit run standing at clean
   *   or cleared;
   * - **neither**, for a wallet with three or more runs standing at bot.
   *
   * A badge already minted is not signable either, because the contract would
   * refuse it and a button that leads to a refusal is a worse button than none.
   */
  private wouldSign(
    standing: { runs: number; summited: boolean; blocked: boolean },
    slot: "climber" | "summit",
    minted: Mints | null,
  ): boolean {
    if (!this.minting) return false;
    if (standing.blocked) return false;
    if (minted !== null && minted[slot]) return false;
    return slot === "climber" ? standing.runs >= CLIMBER_RUNS : standing.summited;
  }

  /**
   * Signs an eligibility note for one wallet and one badge, or refuses.
   *
   * **A refusal says one thing**: the climb is still being verified. It is
   * the same answer whether the wallet is one run short, has a run in review
   * or is blocked, because a player who knows a threshold can climb just
   * under it and a cheat told what gave them away is a cheat who fixes it
   * (§8.6.1).
   *
   * Nothing is stored. A note is a statement about a moment, and the only
   * record that a mint happened is the mint.
   */
  async yetiMintNote(address: string, slot: "climber" | "summit"): Promise<YetiMintNoteResponse> {
    const chain = this.options.badgeChain ?? null;
    const signer = this.options.eligibility ?? null;
    if (chain === null || signer === null) return { ok: false, reason: "PENDING" };

    const standing = this.store.walletStanding(address, Mode.YETI);
    const minted = await this.mintedBadges(address, true);
    if (!this.wouldSign(standing, slot, minted)) return { ok: false, reason: "PENDING" };

    const expiresAt = this.now() + NOTE_TTL_MS;
    const signature = signer.sign({
      registryId: chain.registryId,
      slot,
      address,
      expiresAt,
    });
    return {
      ok: true,
      call: mintCall(chain, slot, signature, expiresAt),
      expiresAt,
      network: chain.network,
    };
  }

  /**
   * The board switch, as a predicate, or `undefined` when it is off
   * (amendment 8 §8.8.11).
   *
   * **It is off**, and `undefined` rather than a predicate that always says
   * yes is deliberate: it means a board with the switch off runs exactly the
   * query it ran yesterday, with no per-wallet lookup and nothing to go
   * wrong. `test/visibility.test.ts` asserts both halves.
   *
   * With it on, a wallet's block is looked up once per wallet rather than
   * once per row, because the answer is the same for every row a wallet has.
   */
  private onTheBoard(): ((run: SubmittedRun) => boolean) | undefined {
    if (!this.visibility.hidingUnverified) return undefined;
    const blocked = new Map<string, boolean>();
    return (run) => {
      let isBlocked = blocked.get(run.walletAddress);
      if (isBlocked === undefined) {
        isBlocked = this.store.walletStanding(run.walletAddress, Mode.YETI).blocked;
        blocked.set(run.walletAddress, isBlocked);
      }
      return this.visibility.shows(run, isBlocked);
    };
  }

  /** Whether this wallet is blocked, for the admin page (§8.8.11). */
  yetiWalletBlocked(address: string): boolean {
    return this.store.walletStanding(address, Mode.YETI).blocked;
  }

  /** Whether the board switch is on, so the admin page can say which it is. */
  get hidingUnverified(): boolean {
    return this.visibility.hidingUnverified;
  }

  /**
   * Records the owner's decision about one run (§8.8.12).
   *
   * The verdict is untouched; the decision is stored beside it with the time.
   * Returns false for a run that is not there, which is a stale link.
   */
  decideYetiRun(runId: string, decision: Decision): boolean {
    return this.store.decideRun(runId, decision, this.now());
  }

  /**
   * The owner's unblock, or its undoing (the owner's answer to question 3).
   *
   * An unblock records **a time**, not a flag: only runs standing at bot and
   * created after it count towards the three, so it forgives what is behind
   * it and leaves the rule standing in front of it.
   */
  unblockYetiWallet(address: string, unblock: boolean): void {
    if (unblock) this.store.unblockWallet(address, this.now());
    else this.store.reblockWallet(address);
  }

  /** One badge's picture, by the opaque address the cabinet handed out. */
  badgeArt(token: string): { type: string; body: Buffer | string } | null {
    return this.badges.art(token);
  }

  /* ------------------------- the admin replay viewer (amendment 8.6.5) */

  /**
   * Yeti runs for the admin page, newest first (amendment 8.6.4).
   *
   * Rejected runs included: a `SCORE_MISMATCH` beside two strong signals is
   * exactly the pair the owner wants to see together, and this is the only
   * list that shows one.
   */
  yetiRuns(limit: number, filter: { address?: string } = {}): SubmittedRun[] {
    return this.store.runsOfClimb(Mode.YETI, limit, filter);
  }

  /**
   * Everything the replay viewer needs to play one stored run back
   * (amendment 8.6.5), or null for a run that cannot be replayed.
   *
   * **The whole column at once**, rather than chunk by chunk. The bounded
   * chunk route exists so that a *player* cannot see column they have not
   * climbed (amendment 4.1.6); the owner is behind the admin code, watching a
   * run that is already over, and a viewer that had to earn each chunk could
   * not scrub backwards or seek. Nothing here is reachable without the code.
   *
   * `moments` is recomputed rather than stored: the signals in the row are
   * aggregates, and a timeline needs the frames (§8.6.5). It comes from the
   * same `analyse` the verdict came from, over the same tape and the same
   * column, so what the owner sees marked is what the verifier measured.
   */
  async watchable(runId: string): Promise<{
    run: SubmittedRun;
    chunks: ChunkKeys[];
    moments: SignalMoment[];
    factionId: number;
    mode: number;
  } | null> {
    const run = this.store.runById(runId);
    if (run === null) return null;
    const opened = await this.runs.forReplay(run.openRunId);
    if (opened === null) return null;

    let decoded;
    try {
      decoded = decodeTapeBytes(run.tape);
    } catch {
      // A stored tape that will not decode is a bug worth seeing on the page
      // rather than a crash: the list says the run cannot be replayed.
      return null;
    }
    const { tape } = decoded;
    const mode = tape.modeId ?? Mode.CLASSIC;

    const column = this.runs.columnOf(opened);
    const chunks: ChunkKeys[] = [];
    for (let index = 0; ; index += 1) {
      const chunk = column.describe(index);
      if (chunk === null) break;
      chunks.push(chunk);
    }

    const { moments } = analyse(column.source, tape.steer, tape.fire, tape.factionId, mode);
    return { run, chunks, moments, factionId: tape.factionId, mode };
  }

  tapeFor(runId: string): SubmittedRun | null {
    return this.store.runById(runId);
  }

  /**
   * The climb a run belongs to, or null for an id that is neither an open run
   * nor a stored one (amendment 6, decision E).
   *
   * Open runs first, then the stored ones, because the two have separate ids
   * and separate tables: a chunk request and a submission name an open run, a
   * replay and a piece of feedback name a stored one. One lookup rather than
   * two exported methods, because every caller is asking the same question -
   * "which climb is this request about" - and the invite gate is the only
   * caller there is.
   *
   * Null means "cannot tell", and the gate reads that as "ask for the code".
   */
  climbOf(runId: string): number | null {
    const open = this.runs.modeOfRun(runId);
    if (open !== null) return open;
    return this.store.runById(runId)?.mode ?? null;
  }

  /** The signed record of an accepted run (amendment 4.8.1), or null. */
  recordFor(runId: string): { record: VerifiedRun; signature: string } | null {
    const stored = this.store.runById(runId);
    if (stored === null || stored.rejection !== null || stored.signature === "") return null;
    return {
      record: {
        runId: stored.id,
        tapeHash: stored.tapeHash,
        seedHash: stored.seedHash,
        metres: stored.metres,
        frames: stored.frames,
        rulesVersion: stored.rulesVersion,
        verifiedAt: stored.createdAt,
      },
      signature: stored.signature,
    };
  }
}
