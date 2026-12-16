/**
 * The eligibility note (amendment 8 §8.6.7 and §8.8.6).
 *
 * A Move contract cannot know how smooth somebody's thumb was, so the bot
 * verdict cannot be enforced on-chain. It is enforced at the one place the
 * server speaks to the chain: **a short note, signed here, saying that one
 * wallet may mint one badge, now.** The contract checks that signature against
 * a set of accepted public keys before it mints anything.
 *
 * **This is a second signing key, not the record-signing key**, and that is
 * the owner's answer to amendment 8's open question 4. `record.ts`'s label
 * `sui-jump/signing/v1` is one of the six identifiers fixed at launch and its
 * message format is fixed; reusing it would mean either two message formats
 * under one key - the shape a signature gets replayed from one purpose into
 * another - or a change to something that must not change.
 *
 * **Nothing here is derived from the server secret**, unlike the record
 * signing key. The eligibility secret is its own setting, and a server without
 * it cannot sign a note at all, which is the honest behaviour: no mint is
 * offered rather than one being offered and failing.
 *
 * **Nothing is stored.** A note is a statement about a moment. The server does
 * not keep notes, does not keep a "pending mint" and does not remember that it
 * signed one; the only record that a mint happened is the mint.
 */
import { type KeyObject, createPrivateKey, createPublicKey, sign } from "node:crypto";

/**
 * The note's domain separator. ASCII, no terminator, 25 bytes.
 *
 * **The same bytes are in `packages/badges/sources/registry.move`**, where the
 * contract rebuilds the message, and a test on each side pins the value. A
 * single character's difference would be a note the contract refuses, for ever
 * and with no useful error.
 *
 * It is **not** one of the six identifiers fixed at launch: nothing is stored
 * against it, so a `v2` is available if the layout ever has to change - a new
 * label is a new accepted key in the contract's set and an old one retired.
 */
export const NOTE_LABEL = "cosmic-jump/yeti-badge/v1";

/**
 * The badge each slot is, as the contract's one byte.
 *
 * The slot names are the cabinet's (`badges.ts`), so that one word travels
 * from the trophy cabinet to the note route to the contract without a
 * translation table in between.
 */
export const BADGE_KIND: Readonly<Record<string, number>> = { climber: 1, summit: 2 };

/**
 * How long a note is good for: five minutes (§8.8.6).
 *
 * The eligibility check runs at the moment of signing, so a long-lived note is
 * a note that outlived the facts it was about. Five minutes is the smallest
 * number that survives a real player on a phone - unlock the wallet, read the
 * prompt, approve - and below it honest mints start failing for a reason the
 * player cannot see, which is worse. The client asks for a fresh note rather
 * than retrying a stale one, so this can move.
 */
export const NOTE_TTL_MS = 5 * 60 * 1000;

/** A Sui address or object id as its 32 raw bytes. */
const addressBytes = (value: string, what: string): Buffer => {
  const stripped = value.trim().toLowerCase().replace(/^0x/, "");
  if (!/^[0-9a-f]{1,64}$/.test(stripped)) throw new Error(`${what} is not a Sui address: ${value}`);
  return Buffer.from(stripped.padStart(64, "0"), "hex");
};

const u64be = (value: number): Buffer => {
  const out = Buffer.alloc(8);
  out.writeBigUInt64BE(BigInt(Math.trunc(value)));
  return out;
};

export interface Note {
  /**
   * The `BadgeRegistry`'s object id, which the contract holds as its `domain`
   * and rebuilds the message with.
   *
   * **This is the domain separator**, and it is why a note cannot cross
   * deployments: the same key will sign for Mainnet at Y3, and a note with
   * nothing deployment-specific in it would be a note the Mainnet package also
   * accepted - so a Testnet note, signed for a test eligibility, could mint a
   * real badge. Each publish creates exactly one registry, so a note is good
   * against exactly one package on exactly one network.
   *
   * The package's own named address was tried first and does not work:
   * publishing does not rewrite an address constant in a function body, so
   * `@cosmic_jump_badges` is still `0x0` inside the published package. The
   * local-network run found it; see decision L in `../../../DECISIONS.md`.
   */
  registryId: string;
  /** `climber` or `summit`, as `badges.ts` names the cabinet's slots. */
  slot: string;
  /** The wallet that may mint. The contract checks it against `ctx.sender()`. */
  address: string;
  /** Unix ms. The contract checks it against the on-chain `Clock`. */
  expiresAt: number;
}

/**
 * The note's bytes. Fixed width, fixed order, no delimiters needed - the same
 * shape `record.ts` uses, because two encoders disagreeing about a separator
 * would be two different messages over one signature.
 *
 *   label(25) || registryId(32) || kind(1) || address(32) || u64be expiresAt(8)
 *
 * 98 bytes. `registry::note` in the Move package builds exactly this.
 */
export const canonicalNote = (note: Note): Buffer => {
  const kind = BADGE_KIND[note.slot];
  if (kind === undefined) throw new Error(`there is no badge slot called ${note.slot}`);
  if (!Number.isInteger(note.expiresAt) || note.expiresAt < 0) {
    throw new Error(`a note's expiry is a whole number of milliseconds, got ${note.expiresAt}`);
  }
  return Buffer.concat([
    Buffer.from(NOTE_LABEL, "ascii"),
    addressBytes(note.registryId, "the badge registry id"),
    Buffer.from([kind]),
    addressBytes(note.address, "the minting wallet"),
    u64be(note.expiresAt),
  ]);
};

/** DER wrapper for a raw Ed25519 seed, as `record.ts` does it. */
const PKCS8_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");
/** An Ed25519 SPKI is a 12-byte header and then the 32-byte key. */
const SPKI_PREFIX_LENGTH = 12;

/**
 * Signs eligibility notes, and nothing else.
 *
 * Ed25519, raw 64-byte signatures over the raw message, which is what
 * `sui::ed25519::ed25519_verify` takes and what `node:crypto` produces. The
 * public half is the 32 raw bytes the contract's key set holds.
 */
export class EligibilitySigner {
  private readonly privateKey: KeyObject;
  /** 32 bytes, lowercase hex. The only half of this key ever written down. */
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

  /** The signature over one note's bytes. 64 bytes, lowercase hex. */
  sign(note: Note): string {
    return sign(null, canonicalNote(note), this.privateKey).toString("hex");
  }
}
