import { createHash, createPublicKey, verify } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  RECORD_LABEL,
  RecordSigner,
  type VerifiedRun,
  canonicalRecord,
  sha256Hex,
  signingSeedFromSecret,
} from "../src/record.js";
import { SIGNING_SEED } from "./helpers.js";

const record: VerifiedRun = {
  runId: "6f1a2b3c-4d5e-4f60-8a9b-0c1d2e3f4a5b",
  tapeHash: "a".repeat(64),
  seedHash: "b".repeat(64),
  metres: 1234,
  frames: 56789,
  rulesVersion: 5,
  verifiedAt: 1_700_000_000_000,
};

/** The SPKI header Node puts in front of a raw Ed25519 public key. */
const SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

describe("the canonical record", () => {
  it("is exactly the layout of amendment 4.8.2", () => {
    const message = canonicalRecord(record);
    expect(RECORD_LABEL).toBe("sui-jump/verified/v2");
    expect(message.length).toBe(RECORD_LABEL.length + 16 + 32 + 32 + 8 + 8 + 4 + 8);

    let at = 0;
    expect(message.subarray(at, (at += RECORD_LABEL.length)).toString("ascii")).toBe(RECORD_LABEL);
    expect(message.subarray(at, (at += 16)).toString("hex")).toBe(record.runId.replace(/-/g, ""));
    expect(message.subarray(at, (at += 32)).toString("hex")).toBe(record.tapeHash);
    expect(message.subarray(at, (at += 32)).toString("hex")).toBe(record.seedHash);
    expect(message.readBigUInt64BE(at)).toBe(1234n);
    at += 8;
    expect(message.readBigUInt64BE(at)).toBe(56789n);
    at += 8;
    expect(message.readUInt32BE(at)).toBe(5);
    at += 4;
    expect(message.readBigUInt64BE(at)).toBe(1_700_000_000_000n);
  });

  it("changes when any field of the record changes", () => {
    const base = canonicalRecord(record).toString("hex");
    const changed: Partial<VerifiedRun>[] = [
      { metres: 1235 },
      { frames: 56790 },
      { rulesVersion: 6 },
      { verifiedAt: record.verifiedAt + 1 },
      { tapeHash: `${"a".repeat(63)}b` },
      { seedHash: `${"b".repeat(63)}c` },
      { runId: "6f1a2b3c-4d5e-4f60-8a9b-0c1d2e3f4a5c" },
    ];
    for (const patch of changed) {
      expect(canonicalRecord({ ...record, ...patch }).toString("hex"), JSON.stringify(patch)).not.toBe(
        base,
      );
    }
  });

  it("refuses anything that is not the shape it says it is", () => {
    expect(() => canonicalRecord({ ...record, runId: "not-a-uuid" })).toThrow(/uuid/);
    expect(() => canonicalRecord({ ...record, tapeHash: "short" })).toThrow(/tapeHash/);
    expect(() => canonicalRecord({ ...record, seedHash: "A".repeat(64) })).toThrow(/seedHash/);
  });
});

describe("signing", () => {
  const signer = new RecordSigner(SIGNING_SEED);

  it("produces a signature anyone with the public key can check", () => {
    const signature = signer.sign(record);
    expect(signature).toMatch(/^[0-9a-f]{128}$/);

    const publicKey = createPublicKey({
      key: Buffer.concat([SPKI_PREFIX, Buffer.from(signer.publicKeyHex, "hex")]),
      format: "der",
      type: "spki",
    });
    expect(verify(null, canonicalRecord(record), publicKey, Buffer.from(signature, "hex"))).toBe(
      true,
    );

    // And a record that was not the one signed does not check out.
    const tampered = canonicalRecord({ ...record, metres: record.metres + 1 });
    expect(verify(null, tampered, publicKey, Buffer.from(signature, "hex"))).toBe(false);
  });

  it("publishes a 32-byte public key and keeps the private one", () => {
    expect(signer.publicKeyHex).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(signer)).not.toContain(Buffer.from(SIGNING_SEED).toString("hex"));
  });

  it("is the same key every time from the same seed", () => {
    const again = new RecordSigner(SIGNING_SEED);
    expect(again.publicKeyHex).toBe(signer.publicKeyHex);
    expect(again.sign(record)).toBe(signer.sign(record));

    const other = new RecordSigner(new Uint8Array(32).fill(9));
    expect(other.publicKeyHex).not.toBe(signer.publicKeyHex);
  });

  it("refuses a seed that is not 32 bytes", () => {
    expect(() => new RecordSigner(new Uint8Array(16))).toThrow(/32 bytes/);
  });

  it("derives a stable signing seed from the server secret", () => {
    const a = signingSeedFromSecret("secret");
    expect(a.length).toBe(32);
    expect(Buffer.from(a).toString("hex")).toBe(
      Buffer.from(signingSeedFromSecret("secret")).toString("hex"),
    );
    expect(Buffer.from(signingSeedFromSecret("other")).toString("hex")).not.toBe(
      Buffer.from(a).toString("hex"),
    );
  });

  /**
   * The signing label, pinned the way `RECORD_LABEL` and `CHUNK_LABEL` already
   * are. It is an identifier fixed at launch, and the one of the three that no
   * constant names - it is written inline in `signingSeedFromSecret` - so it
   * was the one a tidy-up or a rename could have changed without anything
   * failing until records stopped verifying in production.
   *
   * The formula is written out here by hand, independently of the
   * implementation, so this fails if the label drifts rather than agreeing
   * with itself.
   */
  it("derives the signing seed from the label fixed at launch", () => {
    const expected = createHash("sha256").update("sui-jump/signing/v1secret").digest("hex");
    expect(Buffer.from(signingSeedFromSecret("secret")).toString("hex")).toBe(expected);
  });
});

describe("the seed commitment", () => {
  it("is the sha256 of the master seed, so a published seed can be checked", () => {
    const seed = new Uint8Array(32).fill(3);
    expect(sha256Hex(seed)).toMatch(/^[0-9a-f]{64}$/);
    expect(sha256Hex(seed)).not.toBe(sha256Hex(new Uint8Array(32).fill(4)));
  });
});
