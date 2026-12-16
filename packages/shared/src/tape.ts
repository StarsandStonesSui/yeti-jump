/**
 * The input tape (spec section 4). The tape is the only thing the client sends,
 * and it carries no score the server is willing to believe.
 *
 * Binary layout, then base64url:
 *
 * Version 3 (amendment 5) is version 2 with **one byte added**, the climb:
 *
 *   0      magic 'S'
 *   1      magic 'T'
 *   2      version = 3
 *   3      flags (reserved, must be 0)
 *   4..35  reserved, 32 bytes, all zero
 *   36..   varint claimedMetres
 *          varint claimedFrames
 *          u8 factionId
 *          u8 modeId                       <- new in v3: 0 classic, 1 Cinder
 *          u8 clientBuild length, then that many ASCII bytes
 *          varint steerRunCount, then that many (u8 direction, varint run) pairs
 *          varint fireRunCount,  then that many (u8 state,     varint run) pairs
 *
 * The climb is in the tape for the reason the faction is: it changes the
 * simulation (the Cinder climb has the Rising Flame), so a tape that did not
 * say which climb it was could not be replayed by anyone else. A v2 tape
 * decodes as the classic climb, which is what every v2 tape was.
 *
 * Version 2 (amendment 4.7.2), still decoded and no longer written:
 *
 *   0      magic 'S'
 *   1      magic 'T'
 *   2      version = 2
 *   3      flags (reserved, must be 0)
 *   4..35  reserved, 32 bytes, all zero    <- was the round seed
 *   36..   varint claimedMetres
 *          varint claimedFrames
 *          u8 factionId
 *          u8 clientBuild length, then that many ASCII bytes
 *          varint steerRunCount, then that many (u8 direction, varint run) pairs
 *          varint fireRunCount,  then that many (u8 state,     varint run) pairs
 *
 * Version 1, still decoded and never written:
 *
 *   0      magic 'S'
 *   1      magic 'T'
 *
 * The magic bytes are 'S','T' and stay that way. They identify the tape format,
 * not the product: the name changed to Cosmic Jump, but every tape already stored
 * carries these two bytes and must keep decoding. Changing them would invalidate
 * the archive for a cosmetic reason. See DECISIONS.md, amendment 4.
 *   2      version = 1
 *   3      flags (reserved, must be 0)
 *   4..35  seed, 32 raw bytes
 *   36..   varint claimedMetres
 *          varint claimedFrames
 *          u8 clientBuild length, then that many ASCII bytes
 *          run-length pairs to the end: u8 direction code, varint run length
 *
 * The seed field became reserved rather than being removed, so the header's
 * fixed offsets are unchanged: a v1 reader meets the version byte and fails
 * cleanly instead of misreading a shorter header as a seed. A v1 tape is never
 * re-encoded as v2, because the column it was played on no longer exists - the
 * daily rounds it belonged to are retired.
 *
 * Both run-length tracks are length-prefixed in v2. v1 ran its single track to
 * the end of the buffer, which cannot work once there are two.
 *
 * Direction codes are 0 = left, 1 = neutral, 2 = right, so a tape byte is never
 * negative and the format survives a careless copy through a signed type.
 */
import { MAX_FRAMES } from "@cosmic-jump/core";
import { fromBase64Url, toBase64Url } from "./base64url.js";

/** What this codec writes. */
export const TAPE_VERSION = 3;
/** Every version it can read. */
export const SUPPORTED_TAPE_VERSIONS: readonly number[] = [1, 2, 3];
/**
 * The versions a run can be **submitted** in: v2, from a client built before
 * amendment 5, which can only have climbed the classic climb, and v3. v1 is
 * the retired daily-round format and is decoded only to be replayed.
 */
export const SUBMITTABLE_TAPE_VERSIONS: readonly number[] = [2, 3];
/** The classic climb (amendment 5), which a tape that names none was. */
export const DEFAULT_MODE = 0;
export const MAX_MODE = 255;
/** Phase 2 ships one faction; the id is in the tape because it picks the weapon. */
export const DEFAULT_FACTION = 0;
export const MAX_FACTION = 255;
export const MAX_TAPE_CHARS = 64 * 1024;
const MAGIC_S = 0x53;
const MAGIC_T = 0x54;
const SEED_BYTES = 32;

export type Rejection =
  | "BAD_ENCODING"
  /** No such run id, or one opened under different rules. */
  | "UNKNOWN_RUN"
  /** A run is one climb and one submission. The second is refused. */
  | "RUN_ALREADY_SUBMITTED"
  | "DUPLICATE_TAPE"
  | "SCORE_MISMATCH"
  | "TOO_LARGE"
  | "RATE_LIMITED"
  | "UNSUPPORTED_VERSION"
  /**
   * The tape names a different climb from the one the run was opened for
   * (amendment 5). A run is opened for one climb and its column, its boards
   * and its replay all assume it; a tape claiming another is refused.
   */
  | "MODE_MISMATCH"
  /**
   * The climb needs a signed-in wallet and the request carried none, or one
   * that has expired (amendment 8.1.3).
   *
   * Only `open` can answer it, and only for a climb in `WALLET_CLIMBS` —
   * which is Yeti Jump and nothing else. It is the one rejection a player is
   * asked to do something about, and what they are asked is to connect a
   * wallet before the climb starts rather than part-way through.
   */
  | "WALLET_REQUIRED";

export class TapeError extends Error {
  readonly rejection: Rejection;
  constructor(rejection: Rejection, message: string) {
    super(message);
    this.name = "TapeError";
    this.rejection = rejection;
  }
}

export interface Tape {
  /** 1 or 2. Only 2 is ever written. */
  v: number;
  /**
   * v1 only: the round seed it was played on. Empty on a v2 tape, where the
   * column comes from server-issued chunk keys and the client never sees a seed.
   */
  seed: string;
  steer: Int8Array;
  /**
   * Whether fire was held, frame by frame. Always all-zero in Phase 2, and
   * absent from a v1 tape, where it decodes as zeros of the steer track's
   * length so that callers need not branch on version.
   */
  fire: Int8Array;
  /** Picks the weapon, so it is in the tape. Cosmetic character choice is not. */
  factionId: number;
  /**
   * The climb (amendment 5, tape v3). Optional when encoding, where it means
   * the classic climb; always present on a decoded tape, where a v1 or v2
   * tape reads as 0.
   */
  modeId?: number;
  claimedMetres: number;
  claimedFrames: number;
  /** git short SHA injected at build time. */
  clientBuild: string;
}

class Writer {
  private bytes: number[] = [];
  u8(value: number): void {
    this.bytes.push(value & 0xff);
  }
  varint(value: number): void {
    if (!Number.isInteger(value) || value < 0) throw new TapeError("BAD_ENCODING", "varint must be a non-negative integer");
    let v = value;
    while (v >= 0x80) {
      this.bytes.push((v & 0x7f) | 0x80);
      v = Math.floor(v / 128);
    }
    this.bytes.push(v);
  }
  ascii(text: string): void {
    if (text.length > 255) throw new TapeError("BAD_ENCODING", "string too long");
    this.u8(text.length);
    for (let i = 0; i < text.length; i += 1) {
      const code = text.charCodeAt(i);
      if (code > 127) throw new TapeError("BAD_ENCODING", "string must be ASCII");
      this.u8(code);
    }
  }
  finish(): Uint8Array {
    return Uint8Array.from(this.bytes);
  }
}

class Reader {
  private offset = 0;
  constructor(private readonly bytes: Uint8Array) {}
  get done(): boolean {
    return this.offset >= this.bytes.length;
  }
  u8(): number {
    if (this.offset >= this.bytes.length) throw new TapeError("BAD_ENCODING", "unexpected end of tape");
    const value = this.bytes[this.offset] as number;
    this.offset += 1;
    return value;
  }
  varint(): number {
    let value = 0;
    let shift = 1;
    for (let i = 0; i < 5; i += 1) {
      const byte = this.u8();
      value += (byte & 0x7f) * shift;
      if ((byte & 0x80) === 0) return value;
      shift *= 128;
    }
    throw new TapeError("BAD_ENCODING", "varint too long");
  }
  ascii(): string {
    const length = this.u8();
    let text = "";
    for (let i = 0; i < length; i += 1) text += String.fromCharCode(this.u8());
    return text;
  }
  raw(count: number): Uint8Array {
    if (this.offset + count > this.bytes.length) throw new TapeError("BAD_ENCODING", "unexpected end of tape");
    const slice = this.bytes.slice(this.offset, this.offset + count);
    this.offset += count;
    return slice;
  }
}

const HEX_DIGITS = "0123456789abcdef";

const bytesToSeed = (bytes: Uint8Array): string => {
  let hex = "";
  for (let i = 0; i < bytes.length; i += 1) {
    const byte = bytes[i] as number;
    hex += HEX_DIGITS[(byte >>> 4) & 0xf];
    hex += HEX_DIGITS[byte & 0xf];
  }
  return hex;
};

const DIRECTION_CODE = (direction: number): number => direction + 1;
const CODE_DIRECTION = (code: number): number => {
  if (code > 2) throw new TapeError("BAD_ENCODING", "steer value outside [-1, 1]");
  return code - 1;
};

/** The runs a track encodes to, so v2 can length-prefix them. */
const runsOf = (track: Int8Array, lowest: number, highest: number, what: string): [number, number][] => {
  const runs: [number, number][] = [];
  let index = 0;
  while (index < track.length) {
    const value = track[index] as number;
    if (value < lowest || value > highest) {
      throw new TapeError("BAD_ENCODING", `${what} value outside [${lowest}, ${highest}]`);
    }
    let run = 1;
    while (index + run < track.length && track[index + run] === value) run += 1;
    runs.push([value, run]);
    index += run;
  }
  return runs;
};

/** v1: a single steer track running to the end of the buffer. */
const readRunsToEnd = (reader: Reader): Int8Array => {
  const values: number[] = [];
  while (!reader.done) {
    const direction = CODE_DIRECTION(reader.u8());
    const run = reader.varint();
    if (run === 0) throw new TapeError("BAD_ENCODING", "zero-length run");
    if (values.length + run > MAX_FRAMES) throw new TapeError("TOO_LARGE", "tape exceeds MAX_FRAMES");
    for (let i = 0; i < run; i += 1) values.push(direction);
  }
  return Int8Array.from(values);
};

/** v2: a length-prefixed track. */
const readCountedRuns = (reader: Reader, offset: number, what: string): Int8Array => {
  const count = reader.varint();
  const values: number[] = [];
  for (let i = 0; i < count; i += 1) {
    const code = reader.u8();
    if (code > 2) throw new TapeError("BAD_ENCODING", `${what} value out of range`);
    const run = reader.varint();
    if (run === 0) throw new TapeError("BAD_ENCODING", "zero-length run");
    if (values.length + run > MAX_FRAMES) throw new TapeError("TOO_LARGE", "tape exceeds MAX_FRAMES");
    for (let k = 0; k < run; k += 1) values.push(code - offset);
  }
  return Int8Array.from(values);
};

export const encodeTape = (tape: Tape): string => {
  if (tape.v !== TAPE_VERSION) throw new TapeError("BAD_ENCODING", `this codec writes version ${TAPE_VERSION}, got ${tape.v}`);
  if (tape.steer.length > MAX_FRAMES) throw new TapeError("TOO_LARGE", "tape exceeds MAX_FRAMES");
  if (tape.fire.length !== tape.steer.length) {
    throw new TapeError("BAD_ENCODING", "the fire track must be the same length as the steer track");
  }
  if (!Number.isInteger(tape.factionId) || tape.factionId < 0 || tape.factionId > MAX_FACTION) {
    throw new TapeError("BAD_ENCODING", "factionId must be a byte");
  }
  const modeId = tape.modeId ?? DEFAULT_MODE;
  if (!Number.isInteger(modeId) || modeId < 0 || modeId > MAX_MODE) {
    throw new TapeError("BAD_ENCODING", "modeId must be a byte");
  }

  const steerRuns = runsOf(tape.steer, -1, 1, "steer");
  const fireRuns = runsOf(tape.fire, 0, 1, "fire");

  const writer = new Writer();
  writer.u8(MAGIC_S);
  writer.u8(MAGIC_T);
  writer.u8(TAPE_VERSION);
  writer.u8(0);
  // The seed field is reserved in v2 and written as zeros: the client is never
  // told a seed, so there is nothing to put here.
  for (let i = 0; i < SEED_BYTES; i += 1) writer.u8(0);
  writer.varint(tape.claimedMetres);
  writer.varint(tape.claimedFrames);
  writer.u8(tape.factionId);
  writer.u8(modeId);
  writer.ascii(tape.clientBuild);
  writer.varint(steerRuns.length);
  for (const [value, run] of steerRuns) {
    writer.u8(DIRECTION_CODE(value));
    writer.varint(run);
  }
  writer.varint(fireRuns.length);
  for (const [value, run] of fireRuns) {
    writer.u8(value);
    writer.varint(run);
  }

  const text = toBase64Url(writer.finish());
  if (text.length > MAX_TAPE_CHARS) throw new TapeError("TOO_LARGE", "encoded tape exceeds 64 KB");
  return text;
};

/** Decodes to both the tape and the raw bytes, which are what gets hashed for duplicate detection. */
export const decodeTapeBytes = (text: string): { tape: Tape; bytes: Uint8Array } => {
  if (text.length > MAX_TAPE_CHARS) throw new TapeError("TOO_LARGE", "encoded tape exceeds 64 KB");

  let bytes: Uint8Array;
  try {
    bytes = fromBase64Url(text);
  } catch (error) {
    throw new TapeError("BAD_ENCODING", error instanceof Error ? error.message : "bad base64url");
  }

  const reader = new Reader(bytes);
  if (reader.u8() !== MAGIC_S || reader.u8() !== MAGIC_T) throw new TapeError("BAD_ENCODING", "bad magic");
  const version = reader.u8();
  if (!SUPPORTED_TAPE_VERSIONS.includes(version)) {
    throw new TapeError("UNSUPPORTED_VERSION", `unsupported tape version ${version}`);
  }
  if (reader.u8() !== 0) throw new TapeError("BAD_ENCODING", "reserved flags must be zero");

  const seedBytes = reader.raw(SEED_BYTES);
  const claimedMetres = reader.varint();
  const claimedFrames = reader.varint();

  if (version === 1) {
    const clientBuild = reader.ascii();
    const steer = readRunsToEnd(reader);
    return {
      // The fire track decodes as zeros of the steer track's length, so a
      // caller replaying a v1 tape need not branch on version to read it.
      tape: {
        v: 1,
        seed: bytesToSeed(seedBytes),
        steer,
        fire: new Int8Array(steer.length),
        factionId: DEFAULT_FACTION,
        modeId: DEFAULT_MODE,
        claimedMetres,
        claimedFrames,
        clientBuild,
      },
      bytes,
    };
  }

  const factionId = reader.u8();
  // v3 adds the climb straight after the faction; a v2 tape was always the
  // classic climb, because no other climb existed to be recorded.
  const modeId = version >= 3 ? reader.u8() : DEFAULT_MODE;
  const clientBuild = reader.ascii();
  const steer = readCountedRuns(reader, 1, "steer");
  const fire = readCountedRuns(reader, 0, "fire");
  if (fire.length !== steer.length) {
    throw new TapeError("BAD_ENCODING", "the fire track must be the same length as the steer track");
  }

  return {
    tape: { v: version, seed: "", steer, fire, factionId, modeId, claimedMetres, claimedFrames, clientBuild },
    bytes,
  };
};

export const decodeTape = (text: string): Tape => decodeTapeBytes(text).tape;
