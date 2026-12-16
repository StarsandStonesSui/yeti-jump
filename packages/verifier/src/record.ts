/**
 * The signed record (amendment 4.8).
 *
 * For each accepted run the verifier produces a record suitable for posting
 * on-chain, signed with Ed25519 over a canonical encoding. The canonical form
 * is specified rather than left to a JSON serialiser, because two serialisers
 * disagreeing about key order or number formatting would produce two different
 * signatures over the same run.
 */
import { type KeyObject, createHash, createPrivateKey, createPublicKey, sign } from "node:crypto";

export interface VerifiedRun {
  runId: string;
  /** sha256 of the raw tape bytes, lowercase hex. */
  tapeHash: string;
  /** sha256 of the 32-byte master seed, lowercase hex. */
  seedHash: string;
  /** Authoritative, from the replay. Never the tape's claim. */
  metres: number;
  frames: number;
  rulesVersion: number;
  /** unix ms. */
  verifiedAt: number;
}

/**
 * v2 because `seedHash` changed the message. A verifier that signed the v1
 * layout and one that signs this produce different messages for the same run,
 * and the label is what stops a v1 signature being presented as a v2 one.
 *
 * **An identifier fixed at launch. Do not change these bytes.** The text is
 * historical - it is the name the game shipped under - and renaming the game
 * does not rename it. No player ever sees it: it is not copy, it is the first
 * field of every signed message.
 *
 * Change one character and every record already signed stops verifying,
 * because the message a verifier reconstructs no longer matches the one that
 * was signed. `test/record.test.ts` pins the value.
 */
export const RECORD_LABEL = "sui-jump/verified/v2";

export const sha256Hex = (bytes: Uint8Array): string =>
  createHash("sha256").update(Buffer.from(bytes)).digest("hex");

const u64be = (value: number): Buffer => {
  const out = Buffer.alloc(8);
  out.writeBigUInt64BE(BigInt(Math.trunc(value)));
  return out;
};

const hex32 = (value: string, what: string): Buffer => {
  if (!/^[0-9a-f]{64}$/.test(value)) throw new Error(`${what} must be 64 lowercase hex characters`);
  return Buffer.from(value, "hex");
};

/** A uuid as its 16 raw bytes. */
const uuidBytes = (runId: string): Buffer => {
  const stripped = runId.replace(/-/g, "");
  if (!/^[0-9a-f]{32}$/.test(stripped)) throw new Error(`runId is not a uuid: ${runId}`);
  return Buffer.from(stripped, "hex");
};

/**
 * Fixed width, fixed order, no delimiters needed:
 *
 *   label || runId(16) || tapeHash(32) || seedHash(32)
 *         || u64be metres || u64be frames || u32be rulesVersion || u64be verifiedAt
 */
export const canonicalRecord = (record: VerifiedRun): Buffer => {
  const rulesVersion = Buffer.alloc(4);
  rulesVersion.writeUInt32BE(record.rulesVersion);
  return Buffer.concat([
    Buffer.from(RECORD_LABEL, "ascii"),
    uuidBytes(record.runId),
    hex32(record.tapeHash, "tapeHash"),
    hex32(record.seedHash, "seedHash"),
    u64be(record.metres),
    u64be(record.frames),
    rulesVersion,
    u64be(record.verifiedAt),
  ]);
};

/** DER wrapper for a raw Ed25519 seed, so a 32-byte secret becomes a key. */
const PKCS8_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");
const SPKI_PREFIX_LENGTH = 12;

export class RecordSigner {
  private readonly privateKey: KeyObject;
  readonly publicKeyHex: string;

  constructor(seed: Uint8Array) {
    if (seed.length !== 32) throw new Error("an Ed25519 signing seed is 32 bytes");
    this.privateKey = createPrivateKey({
      key: Buffer.concat([PKCS8_PREFIX, Buffer.from(seed)]),
      format: "der",
      type: "pkcs8",
    });
    const spki = createPublicKey(this.privateKey).export({ format: "der", type: "spki" });
    this.publicKeyHex = Buffer.from(spki).subarray(SPKI_PREFIX_LENGTH).toString("hex");
  }

  /** Lowercase hex, 64 bytes. */
  sign(record: VerifiedRun): string {
    return sign(null, canonicalRecord(record), this.privateKey).toString("hex");
  }
}

/**
 * A stable signing seed from the server secret. The private key never leaves
 * the verifier, and deriving it rather than storing a second secret means one
 * thing to configure; a deployment that wants a separate key sets
 * COSMIC_JUMP_SIGNING_SEED instead.
 *
 * **The label below is an identifier fixed at launch. Do not change these
 * bytes.** The text is historical - it is the name the game shipped under -
 * and renaming the game does not rename it. No player ever sees it.
 *
 * It is the domain separator the record-signing key is derived from, so a new
 * label means a new key: every record already signed stops verifying against
 * the published public key, with the server's secret completely unchanged.
 * `test/record.test.ts` pins the value.
 */
export const signingSeedFromSecret = (secret: string): Uint8Array =>
  new Uint8Array(createHash("sha256").update(`sui-jump/signing/v1${secret}`).digest());
