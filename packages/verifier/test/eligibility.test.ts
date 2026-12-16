/**
 * The eligibility note (amendment 8 §8.6.7 and §8.8.6).
 *
 * The note is the only thing standing between the bot verdict and a mint that
 * cannot be undone, so its bytes are pinned here the way `record.test.ts` pins
 * the signed record's. The Move half of each pair is in
 * `packages/badges/tests/badges_tests.move`, and the signatures the Move tests
 * verify are generated from this module (`pnpm badges:vectors`), so the two
 * sides cannot disagree without a test failing.
 */
import { createPublicKey, verify } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  BADGE_KIND,
  EligibilitySigner,
  NOTE_LABEL,
  NOTE_TTL_MS,
  canonicalNote,
} from "../src/eligibility.js";
import { RECORD_LABEL, signingSeedFromSecret } from "../src/record.js";

const SEED = new Uint8Array(32).fill(0x11);
const ALICE = "0xa11ce";
const REGISTRY = "0xbadbadbadbadbadbadbadbadbadbadbadbadbadbadbadbadbadbadbadbadbad0";
const EXPIRES = 1_764_000_300_000;

const note = (over: Partial<Parameters<typeof canonicalNote>[0]> = {}): Buffer =>
  canonicalNote({ registryId: REGISTRY, slot: "climber", address: ALICE, expiresAt: EXPIRES, ...over });

/** An Ed25519 SPKI is this twelve-byte header and then the 32-byte key. */
const publicKeyOf = (hex: string): ReturnType<typeof createPublicKey> =>
  createPublicKey({
    key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), Buffer.from(hex, "hex")]),
    format: "der",
    type: "spki",
  });

describe("the note's label", () => {
  it("is the value the contract rebuilds the message with", () => {
    // One character's difference is a note the contract refuses for ever and
    // with no useful error. `registry.move` holds the same bytes and
    // `badges_tests::the_note_label_is_the_one_the_server_signs` pins them.
    expect(NOTE_LABEL).toBe("cosmic-jump/yeti-badge/v1");
    expect(Buffer.from(NOTE_LABEL, "ascii").length).toBe(25);
  });

  it("is not the record-signing label, which is frozen", () => {
    // The owner's answer to open question 4: a new, separate key with its own
    // label. Reusing `sui-jump/signing/v1` would mean two message formats
    // under one key, which is the shape a signature gets replayed from one
    // purpose into another.
    expect(NOTE_LABEL).not.toBe(RECORD_LABEL);
  });

  it("is not derived from the server secret, the way the record key is", () => {
    // A server with no eligibility secret must be unable to sign a note at
    // all, rather than quietly signing with something derivable.
    const derived = signingSeedFromSecret("whatever");
    expect(new EligibilitySigner(SEED).publicKeyHex).not.toBe(
      new EligibilitySigner(derived).publicKeyHex,
    );
  });
});

describe("the note's bytes", () => {
  it("are 98: 25 label, 32 registry, 1 kind, 32 address, 8 expiry", () => {
    expect(note().length).toBe(98);
  });

  it("are laid out in that order", () => {
    const bytes = note();
    expect(bytes.subarray(0, 25).toString("ascii")).toBe(NOTE_LABEL);
    expect(bytes.subarray(25, 57).toString("hex")).toBe(REGISTRY.slice(2));
    expect(bytes[57]).toBe(BADGE_KIND.climber);
    expect(bytes.subarray(58, 90).toString("hex")).toBe("a11ce".padStart(64, "0"));
    expect(bytes.readBigUInt64BE(90)).toBe(BigInt(EXPIRES));
  });

  it("gives each badge its own kind byte", () => {
    expect(BADGE_KIND.climber).toBe(1);
    expect(BADGE_KIND.summit).toBe(2);
    expect(note({ slot: "summit" })[57]).toBe(2);
  });

  it("differs for the two badges, so one note cannot mint the other", () => {
    expect(note().toString("hex")).not.toBe(note({ slot: "summit" }).toString("hex"));
  });

  it("differs for two wallets, so a note cannot be handed to somebody else", () => {
    expect(note().toString("hex")).not.toBe(note({ address: "0xb0b" }).toString("hex"));
  });

  /**
   * The reason the package address is in there at all: the same key signs for
   * Mainnet at Y3, and a note with nothing deployment-specific in it would be
   * a note the Mainnet package also accepted.
   */
  it("differs between two deployments of the same package", () => {
    const other = `0x${"1".repeat(64)}`;
    expect(note().toString("hex")).not.toBe(note({ registryId: other }).toString("hex"));
  });

  it("takes a short address and pads it the way Move does", () => {
    expect(note({ address: "0xA11CE" }).toString("hex")).toBe(note().toString("hex"));
    expect(note({ address: "a11ce" }).toString("hex")).toBe(note().toString("hex"));
  });

  it("refuses anything that is not an address", () => {
    expect(() => note({ address: "not-an-address" })).toThrow(/not a Sui address/);
    expect(() => note({ registryId: `0x${"f".repeat(65)}` })).toThrow(/not a Sui address/);
  });

  it("refuses a slot there is no badge for", () => {
    expect(() => note({ slot: "trophy" })).toThrow(/no badge slot/);
  });

  it("refuses an expiry that is not a whole number of milliseconds", () => {
    expect(() => note({ expiresAt: 1.5 })).toThrow(/whole number/);
    expect(() => note({ expiresAt: -1 })).toThrow(/whole number/);
  });
});

describe("the signer", () => {
  it("signs a note its own public key verifies", () => {
    const signer = new EligibilitySigner(SEED);
    const signature = signer.sign({
      registryId: REGISTRY,
      slot: "climber",
      address: ALICE,
      expiresAt: EXPIRES,
    });
    expect(signature).toMatch(/^[0-9a-f]{128}$/);
    expect(verify(null, note(), publicKeyOf(signer.publicKeyHex), Buffer.from(signature, "hex"))).toBe(
      true,
    );
  });

  it("publishes 32 raw bytes, which is what the contract's key set holds", () => {
    expect(new EligibilitySigner(SEED).publicKeyHex).toMatch(/^[0-9a-f]{64}$/);
  });

  it("is deterministic, so the same note signs the same way twice", () => {
    const first = new EligibilitySigner(SEED);
    const second = new EligibilitySigner(SEED);
    const input = { registryId: REGISTRY, slot: "summit", address: ALICE, expiresAt: EXPIRES };
    expect(first.sign(input)).toBe(second.sign(input));
  });

  it("does not verify a note for the other badge", () => {
    const signer = new EligibilitySigner(SEED);
    const signature = signer.sign({
      registryId: REGISTRY,
      slot: "climber",
      address: ALICE,
      expiresAt: EXPIRES,
    });
    expect(
      verify(
        null,
        note({ slot: "summit" }),
        publicKeyOf(signer.publicKeyHex),
        Buffer.from(signature, "hex"),
      ),
    ).toBe(false);
  });

  it("refuses a seed that is not 32 bytes", () => {
    expect(() => new EligibilitySigner(new Uint8Array(16))).toThrow(/32 bytes/);
  });
});

describe("how long a note lives", () => {
  it("is five minutes", () => {
    // Short, because the eligibility check ran at the moment of signing
    // (§8.6.7) - and not shorter, because a real player on a phone has to
    // unlock a wallet and read a prompt (§8.8.6, open question 11).
    expect(NOTE_TTL_MS).toBe(5 * 60 * 1000);
  });
});
