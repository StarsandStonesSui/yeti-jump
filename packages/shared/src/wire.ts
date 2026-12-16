/**
 * Wire schemas for the verifier service (spec section 6, amendment 4.1.6).
 *
 * The daily round is gone. A run is opened, played against keys the server
 * issues chunk by chunk, and submitted against its own run id.
 */
import type { Rejection } from "./tape.js";

export { DAY_PATTERN, MONTH_PATTERN } from "./calendar.js";

/**
 * One chunk's stream keys (amendment 4.1.6). `bands` and `terminal` are the
 * only things on this wire that could disclose the shape of the column, and
 * both are deliberately late: a band arrives when its first row does, and the
 * summit arrives only inside the chunk that contains it.
 */
export interface ChunkKeys {
  index: number;
  /** One 16-byte key per stream, lowercase hex, indexed by stream id. */
  keys: string[];
  /** Parameters and identity for every band this chunk's rows fall in. */
  bands: BandOnTheWire[];
  /** Present only on the chunk that contains the summit row. */
  terminal?: { rowIndex: number; y: number };
}

export interface BandOnTheWire {
  index: number;
  params: {
    cumulative: [number, number, number, number];
    springPerMille: number;
    spacing: number;
    jitter: number;
    movePeriod: number;
    moveRange: number;
    /** How many eligible rows carry an enemy, per thousand (Phase 3A). */
    enemyPerMille: number;
    /** Cumulative over [Pug, Squid, Robot, Pug with Helmet], ending at 100. */
    enemyCumulative: [number, number, number, number];
    powerupPerMille: number;
    /**
     * Cumulative over [Spring Shoes, Bubble, Halo, Ray Gun, Rocket, Crossbow,
     * Tiny Witch], ending at 100 (Phase 3C, seven entries since 3E).
     */
    powerupCumulative: [number, number, number, number, number, number, number];
    /**
     * The share of this band rungs that deflect, and the shares of its
     * half-steps that are thorny and solid, as whole percentages (amendment
     * 4.4, Phase 3D). Server-side like every other rate, and delivered with
     * the band rather than held in a table the client could read.
     */
    angledPerCent: number;
    thornyPerCent: number;
    solidPerCent: number;
  };
  /** What the band looks like. Arrives with the band, never ahead of it. */
  identity: {
    name: string;
    base: string;
    accent: string;
    accentAlt?: string;
    platformSet: string | null;
    /** What falls or drifts in this band. One band's row, not a table. */
    weather: { kind: string | null; count: number };
    /**
     * Where this band's scene manifest lives under `/scene`, without the
     * `.json`. Opaque, so the folder cannot be walked to count the bands
     * (amendment 4.2.2). The client never computes it.
     */
    scene: string;
  };
}

export interface OpenRunRequest {
  /**
   * The caller's anonymous player token, if it has one. Absent on a first run,
   * and the server issues one. Not an account: see amendment 4.1.11.
   */
  playerToken?: string;
  /**
   * The climb (amendment 5): 0 the classic climb, 1 the Cinder Dominion
   * climb. Absent means 0, which is what a client built before it opens.
   */
  mode?: number;
}

export interface OpenRunResponse {
  runId: string;
  rulesVersion: number;
  /** Echoed back, or newly issued when the caller presented none. */
  playerToken: string;
  /** The climb the run was opened for, echoed back (amendment 5). */
  mode: number;
  /** Chunks 0 to PREFETCH_CHUNKS-1. */
  chunks: ChunkKeys[];
}

/**
 * What the climb cost in network terms (amendment 4.1.8, kept on in
 * production by Phase 3H decision J).
 *
 * `ROWS_PER_CHUNK` and `PREFETCH_CHUNKS` are starting points, and the right
 * values are a measurement that can only be taken on real networks - a
 * friend's phone on mobile data, not a loopback request on a developer's
 * desk. So it travels with the submission and is stored with the run. It is
 * **not** a score and nothing is ranked on it: a client that lies about its
 * own latency has told a lie about its own latency.
 */
export interface RunLatency {
  /** Chunk requests made, including ones that never arrived. */
  requests: number;
  medianMs: number;
  worstMs: number;
  /** Frames the climb spent waiting for column. The number that matters. */
  framesWaited: number;
  /** 404s an honest client should never see. Zero in a correct build. */
  refusals: number;
}

export interface SubmitRunRequest {
  tape: string;
  nickname: string;
  /** The network log of the climb (decision J). Absent from an older client. */
  latency?: RunLatency;
  /**
   * The costume the run was climbed in (amendment 4.7.2, v1.2). It is
   * **outside the tape**, because it is cosmetic and the tape is the thing the
   * simulation reads: a run replays identically whatever this says, and a
   * client that lies about it has only changed what a viewer sees.
   *
   * It is here so a replay can wear it. Until v1.2 a replay inverted the
   * faction-to-character map, which only worked while each faction had one
   * character; all 36 combinations end that. Absent on an older client, and
   * such a run falls back to the faction mapping.
   */
  characterId?: string;
}

/** `[a-z0-9_]`, as the asset pipeline names a character's folder. */
export const CHARACTER_ID_PATTERN = "^[a-z0-9][a-z0-9_]{0,31}$";

export const isCharacterId = (value: string): boolean =>
  new RegExp(CHARACTER_ID_PATTERN).test(value);

export interface SubmitRunResponse {
  accepted: boolean;
  /** Authoritative, computed by replay. Never taken from the tape. */
  metres: number;
  frames: number;
  summited: boolean;
  /** Ended by an enemy. The board does not rank on it; the result screen says it. */
  struck: boolean;
  rank: number | null;
  rejection?: Rejection;
  /** Plausibility flags, informational only. */
  flags: string[];
  /**
   * What the stored run is called (Phase 3H). Absent when the submission
   * never reached a row - a rate limit, an unknown run, a tape that would
   * not decode - and absent from an older server.
   *
   * It is here so the result screen can attach feedback to the climb that
   * was just played (decision F), and so a player could ask for that run's
   * signed record (amendment 4.8.2).
   */
  runId?: string;
}

export interface LeaderboardEntry {
  rank: number;
  nickname: string;
  metres: number;
  /** Frames break ties at every altitude, and are shown as a time. */
  frames: number;
  summited: boolean;
  runId: string;
  at: number;
}

export interface DailyBoardResponse {
  /** `YYYY-MM-DD`, in Brisbane. */
  day: string;
  opensAt: number;
  closesAt: number;
  entries: LeaderboardEntry[];
  /** The caller's best run that day, at its true rank, or null. */
  best: LeaderboardEntry | null;
}

/** Points per daily percentile, summed over the month (amendment 4.1.11). */
export interface MonthlyBoardEntry {
  rank: number;
  nickname: string;
  points: number;
  /** How many days contributed. No cap: playing every day is the point. */
  days: number;
  /** The month's single highest run, which is also the first tiebreak. */
  bestMetres: number;
  bestFrames: number;
}

export interface MonthlyBoardResponse {
  /** `YYYY-MM`. */
  month: string;
  entries: MonthlyBoardEntry[];
  best: MonthlyBoardEntry | null;
}

/* ------------------------------- recent highlights (the panels brief, 3) */

/**
 * One recent verified climb, for the feed under the side panel's leaderboard.
 *
 * **The smallest thing that could answer "has anyone played lately".** A board
 * answers "who is best", which is a different question and a different order:
 * a board is sorted by height and capped, so a climb that happened five
 * minutes ago and did not make the top is not on it at all.
 *
 * **It carries no rank.** Where a climb stands is the board's business, and
 * the page already has the board it is drawing this beside - it marks a
 * highlight by matching `runId` against the rows it is showing. A rank sent
 * from here could disagree with the rank printed an inch above it.
 *
 * **And no verdict, no signals, no flags** (§8.6): it is what somebody did,
 * not what the server thinks of it.
 */
export interface HighlightEntry {
  /**
   * Who climbed it, named the way this climb's own board names a climber: a
   * nickname in Cosmic Jump, and the wallet's SuiNS name or shortened address
   * in Yeti Jump (amendment 8.3). The page never decides which.
   */
  name: string;
  /** Whether `name` is a real SuiNS name, so the page can mark it as one. */
  named: boolean;
  metres: number;
  frames: number;
  /**
   * Whether it reached the top, for the same crown the boards already draw.
   *
   * **A glyph and never a word.** Amendment 4.2 rules out leaderboard text as
   * a place the ending may be announced, and this feed sits under a
   * leaderboard.
   */
  summited: boolean;
  /** Unix ms, so the page can say how long ago in the reader's own timezone. */
  at: number;
  /** The stored run, so a highlight can be watched back like a board row. */
  runId: string;
}

export interface HighlightsResponse {
  /** The climb these are from. The climbs are separate contests. */
  mode: number;
  /** Newest first. */
  entries: HighlightEntry[];
}

/** How many a highlights answer carries at most. */
export const HIGHLIGHTS_LIMIT = 5;

export const NICKNAME_PATTERN = "^[A-Za-z0-9 _-]{1,16}$";

/** A player token is 16 random bytes, hex. */
export const PLAYER_TOKEN_PATTERN = "^[0-9a-f]{32}$";

/* ------------------------------------------------- the play-test (Phase 3H) */

/**
 * The header every request carries the invite code in (decision D).
 *
 * A header rather than a cookie: the client stores the code itself, in
 * `localStorage`, so there is no session to keep, nothing to expire and
 * nothing that follows a link out of the game. A header rather than a query
 * parameter, because a query parameter is written into every server log and
 * into the browser's own history.
 */
export const INVITE_HEADER = "x-cosmic-jump-invite";

/**
 * The name this header had before the rename to Cosmic Jump. **The server
 * still accepts it; the client never sends it.**
 *
 * A client is a page already loaded in somebody's browser. A phone holding a
 * cached copy of the pre-rename client keeps sending the old name until it
 * fetches a new one, and a play-tester whose invite was silently refused would
 * be shown the code screen again for a code they had already given. Accepting
 * both costs one lookup and means no device is locked out by a deploy.
 */
export const LEGACY_INVITE_HEADER = "x-sui-jump-invite";

/** What the server answers when the code is missing or wrong. */
export interface InviteCheckResponse {
  /** False on a server with no code set: a dev run, or a unit test. */
  required: boolean;
  ok: boolean;
}

/**
 * How long a piece of feedback may be (decision F). Long enough for a real
 * thought about a run, short enough that the page stays readable and a
 * request stays small.
 */
export const FEEDBACK_MAX_CHARS = 500;

export interface FeedbackRequest {
  text: string;
}

/** What the server answers a crash report with. Nothing the game acts on. */
export interface CrashReportRequest {
  /** The error's message. Truncated by the client; capped by the schema. */
  message: string;
  /** The stack, if the browser gave one. */
  stack?: string;
  /** The run being climbed when it happened, if there was one. */
  runId?: string;
}

export const CRASH_MESSAGE_MAX_CHARS = 300;
export const CRASH_STACK_MAX_CHARS = 2000;

/* ------------------------------------------------- wallets (amendment 7.1) */

/**
 * A Sui address on the wire: `0x` and 64 lower-case hex characters.
 *
 * Normalised to lower case before it is matched, because wallets differ on
 * how they print one and two spellings of the same address must never become
 * two linked wallets.
 */
export const SUI_ADDRESS_PATTERN = "^0x[0-9a-f]{64}$";

/** A challenge nonce is 32 random bytes, hex (amendment 7.1.2). */
export const WALLET_NONCE_PATTERN = "^[0-9a-f]{64}$";

/**
 * A wallet signature, base64 as every Sui wallet returns it. The bound is
 * generous: an Ed25519 signature is short, but a zkLogin signature carries a
 * proof and is far larger (amendment 7.1.3).
 */
export const WALLET_SIGNATURE_MAX_CHARS = 8192;

/**
 * How long a challenge is good for (amendment 7.1.2).
 *
 * Long enough for a wallet pop-up and a player who has to find their
 * password; short enough that a signature read out of a log later is worth
 * nothing. The server is the only clock that counts.
 */
export const WALLET_CHALLENGE_TTL_MS = 5 * 60 * 1000;

/**
 * The challenge the player is asked to sign.
 *
 * **It is readable text, not an opaque blob.** A player who is taught to sign
 * whatever a page puts in front of them has been taught the habit that every
 * wallet-draining site relies on, so the message says which game is asking,
 * which address it is linking, and when it expires. The nonce is what makes
 * it single-use; the rest is what makes it honest.
 */
export interface WalletChallengeResponse {
  /**
   * The player this challenge belongs to: the one the client presented, or a
   * newly issued one when it had none.
   *
   * A player who has never climbed has no token yet (amendment 4.1.11 issues
   * it on the first `open`), and connecting a wallet before the first climb
   * is a perfectly ordinary thing to want to do. So this route issues one too,
   * with the same function, and the client stores it exactly as it stores the
   * one `open` returns.
   */
  playerToken: string;
  /** Hex, 32 bytes. Presented back with the signature. */
  nonce: string;
  /** The exact text the wallet is asked to sign, byte for byte. */
  message: string;
  /** Unix ms, after which the server will refuse it. */
  expiresAt: number;
}

export interface WalletLinkRequest {
  /** The address being claimed. */
  address: string;
  /** The signature over `message`, base64, as the wallet returned it. */
  signature: string;
  /** The nonce from the challenge this answers. */
  nonce: string;
}

/**
 * Why a link was refused. Each one is a separate answer because each one is a
 * different thing for the player to do about it.
 */
export type WalletRejection =
  /** No such challenge, or it was issued to a different player. */
  | "NO_CHALLENGE"
  /** It was used already. A challenge is good once (amendment 7.1.2). */
  | "CHALLENGE_USED"
  /** It is older than `WALLET_CHALLENGE_TTL_MS`. */
  | "CHALLENGE_EXPIRED"
  /** The signature is not valid, or is not this address's. */
  | "BAD_SIGNATURE"
  /** The address is already linked to a different player. */
  | "ADDRESS_TAKEN";

/** What a player's wallet link looks like. `address` is null when none. */
export interface WalletState {
  address: string | null;
  /** Unix ms, or null when there is no link. */
  linkedAt: number | null;
}

export type WalletLinkResponse = { ok: true; state: WalletState } | {
  ok: false;
  rejection: WalletRejection;
};

/* ------------------------------------- Yeti wallet sessions (amendment 8.1) */

/**
 * The header a Yeti session travels in (amendment 8.1.1).
 *
 * A header for the reasons the invite code already travels in one: a query
 * parameter is written into every server log and into the browser's own
 * history, and a cookie would be a session to keep, a consent story to tell
 * and something that follows a link out of the game.
 */
export const SESSION_HEADER = "x-cosmic-jump-session";

/** A session token is 32 random bytes, hex. */
export const WALLET_SESSION_TOKEN_PATTERN = "^[0-9a-f]{64}$";

/**
 * How long a session lasts without being used (amendment 8.1.1).
 *
 * Thirty days **from its last use**, not from sign-in: a fixed life logs out
 * the player who climbs every day, which is the player the game wants, where a
 * sliding window logs out only the device that stopped being used.
 */
export const WALLET_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * And a hard cap from the moment it was issued, however much it is used, so
 * that a session cannot live for ever on a device somebody lost.
 */
export const WALLET_SESSION_MAX_MS = 90 * 24 * 60 * 60 * 1000;

/** A live session: the address it signs in, and when it will go stale. */
export interface WalletSession {
  token: string;
  address: string;
  /** Unix ms. Slides forward on use, never past the 90-day cap. */
  expiresAt: number;
}

export type WalletSessionResponse =
  | { ok: true; session: WalletSession }
  | { ok: false; rejection: WalletRejection };

/**
 * What a session token resolves to, for a client asking "am I still signed
 * in". `address` is null for a token that never existed, has expired or has
 * been signed out - the three are deliberately one answer, because the client
 * does the same thing about all three.
 */
export interface WalletSessionState {
  address: string | null;
  expiresAt: number | null;
}

/* -------------------------------------- the Yeti boards (amendment 8.2.2) */

/**
 * Which window a Yeti board covers (amendment 8.2.2).
 *
 * Three height boards, one entry per wallet. `all` is first because it is the
 * one that is never empty, which matters on a page a visitor may open at nine
 * in the morning.
 */
export type YetiBoardWindow = "all" | "month" | "day";

export const YETI_BOARD_WINDOWS: readonly YetiBoardWindow[] = ["all", "month", "day"];

export const isYetiBoardWindow = (value: unknown): value is YetiBoardWindow =>
  typeof value === "string" && (YETI_BOARD_WINDOWS as readonly string[]).includes(value);

/**
 * One row of a Yeti board: one wallet, its best verified run in the window.
 *
 * **There is no nickname here.** A nickname is typed by the player and is not
 * theirs, and on a board keyed by wallet two wallets could claim one identity.
 * The name is the wallet's own - its SuiNS name, or its shortened address when
 * it has none (amendment 8.3).
 */
export interface YetiBoardEntry {
  rank: number;
  /** The full address, so a row can link to its profile. */
  address: string;
  /** The SuiNS name, or the shortened address. Display only. */
  name: string;
  /** Whether `name` is a real SuiNS name, so the page can mark it as one. */
  named: boolean;
  metres: number;
  frames: number;
  summited: boolean;
  /** The run behind the row, so it can be watched back. */
  runId: string;
  at: number;
}

export interface YetiBoardResponse {
  window: YetiBoardWindow;
  /** `YYYY-MM-DD` for a day, `YYYY-MM` for a month, empty for all time. */
  key: string;
  entries: YetiBoardEntry[];
  /** The caller's own row at its true rank, when a session names a wallet. */
  best: YetiBoardEntry | null;
}

/**
 * `0x1234…cdef`, which is how a wallet address is shown to a person
 * (amendment 8.3).
 *
 * In `shared` because both sides need exactly this string: the client shows it
 * under the Connect button, and the server puts it on a board row for a wallet
 * with no SuiNS name. Two implementations would be two spellings of one
 * address on one page.
 *
 * An address shorter than the two ends plus the ellipsis is returned whole,
 * because shortening it would make it longer.
 */
export const shortAddress = (address: string): string =>
  address.length <= 13 ? address : `${address.slice(0, 6)}…${address.slice(-4)}`;

/* --------------------------------- the public profile (amendment 8.5) */

/** One of a wallet's best Yeti climbs, as its profile lists it. */
export interface YetiProfileRun {
  metres: number;
  frames: number;
  /** Unix ms, so the page can print the date in the reader's own timezone. */
  at: number;
  summited: boolean;
  /** The costume it was climbed in, or "" for a run recorded before v1.2. */
  characterId: string;
  /** The stored run, so the climb can be watched back. */
  runId: string;
}

/**
 * One slot in a wallet's trophy cabinet (amendment 8.7).
 *
 * **The server decides what the cabinet contains, and the page draws what it
 * is sent.** Nothing here is a list the client holds: no badge's name, no
 * badge's picture and no count of how many badges exist is in the bundle, so
 * a slot a wallet has not earned is not merely hidden - the page was never
 * told about it.
 *
 * A locked slot is a slot the server chose to describe, which is the Yeti
 * Climber badge and, deliberately, nothing else (§8.7.3).
 */
export interface YetiTrophy {
  /** Which slot this is, for the page's own ordering. Never a secret. */
  slot: string;
  name: string;
  state: "locked" | "earned";
  /** Where its picture is. A path the server gives; never one a page builds. */
  art: string;
  /** One line: what this is, and how it is earned. */
  how: string;
  /** Progress towards a locked slot, where there is a number to show. */
  progress?: { have: number; need: number };
  /**
   * A line under the slot, where there is one to say.
   *
   * In Y1 it said minting opens soon. From Y2 it says what the state of this
   * badge is in plain words - earned and waiting, minted, or still being
   * verified - and it is **always the server's words**, because a line of copy
   * in the bundle would announce the secret badge to anybody who downloaded
   * the page (§8.7.1).
   */
  mintNote?: string;
  /**
   * Whether this wallet **owns** this badge on-chain (amendment 8 §8.8.10).
   *
   * Read from the chain, not from the server's opinion: the cabinet shows
   * what the wallet has, and a wallet that qualifies and has not minted is a
   * different thing from one that has. Absent means this server could not
   * tell, which is not the same as `false`.
   */
  minted?: boolean;
  /**
   * Whether the reader may press Mint on this slot **now**.
   *
   * True only for the wallet's own session, only for a badge it has earned
   * and not minted, and only when the server would sign the note. It never
   * explains a `false`: §8.6.1's rule is that a player is never told a
   * verdict, so the page says the climb is being verified and nothing more.
   */
  mintable?: boolean;
}

/**
 * A wallet's public profile (amendment 8.5). Public, read-only: no session, no
 * invite code, nothing of the reader's.
 *
 * **A wallet that has never played gets one of these**, with no runs and a
 * locked cabinet. A 404 would be wrong - the address is real, the wallet
 * simply has not climbed.
 *
 * What it deliberately does not carry: no IP address, no player token, no
 * nickname, no feedback, no latency, no signals, **no verdict** (§8.6) and no
 * rejected runs. A profile is what the wallet did, not what the server knows.
 */
export interface YetiProfileResponse {
  address: string;
  /** The SuiNS name, or the shortened address (amendment 8.3). */
  name: string;
  named: boolean;
  /** Verified Yeti runs, derived from the runs themselves (§8.2.3). */
  runs: number;
  summited: boolean;
  /** The wallet's best verified climbs, highest first. */
  top: YetiProfileRun[];
  /** The trophy cabinet, in the order the page should draw it. */
  trophies: YetiTrophy[];
  /**
   * The congratulations panel's whole contents, sent only to a wallet that
   * has earned something worth a panel (§8.7.4).
   *
   * **Every word of it comes from the server**, the trophy included, because
   * a line of copy sitting in the bundle would announce what it says to
   * anybody who downloaded the page. The profile page ignores this; the
   * summit screen is what shows it, and the panel in the markup is empty.
   */
  reveal?: { title: string; lines: string[]; trophy: YetiTrophy };
}

/* ------------------------------------ minting a badge (amendment 8.8.10) */

/**
 * One argument of the mint transaction, as the server describes it.
 *
 * **The client knows nothing about the contract.** It is handed a call and it
 * makes it: no package id, no module name, no function name and no argument
 * order is in the bundle, so nothing in the built client differs between the
 * two badges and the secret one is not named anywhere a player can download
 * (§8.7.1).
 */
export type YetiMintArgument =
  | { kind: "object"; value: string }
  | { kind: "vector_u8"; value: string }
  | { kind: "u64"; value: string };

export interface YetiMintCall {
  /** `0x…::module::function`, built by the server. */
  target: string;
  arguments: YetiMintArgument[];
}

/**
 * The answer to "may this wallet mint this badge, now?".
 *
 * **A refusal says one thing and never a reason.** `PENDING` is the whole
 * message whether the wallet is one run short, has a run in review, or is
 * blocked: a player who knows a threshold can climb just under it, and a
 * cheat told what gave them away is a cheat who fixes it (§8.6.1).
 */
export type YetiMintNoteResponse =
  | {
      ok: true;
      call: YetiMintCall;
      /** Unix ms. The note is short-lived on purpose (§8.8.6). */
      expiresAt: number;
      /** Which network the wallet has to be on, named so the page can say it. */
      network: string;
    }
  | { ok: false; reason: "PENDING" };
