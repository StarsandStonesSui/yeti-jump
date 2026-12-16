/**
 * The Move tests' signature vectors cannot drift (amendment 8 §8.8.16).
 *
 * `packages/badges/tests/vectors.move` holds Ed25519 signatures over the
 * eligibility note, because a Move test can verify a signature and cannot make
 * one. That file is **generated** by `pnpm badges:vectors` from the server's
 * own `EligibilitySigner`, and a generated file that nobody checks is a file
 * that silently stops matching the code it was generated from.
 *
 * So this rebuilds every vector here and asserts the committed file is
 * byte-for-byte what the script would write now. A change to the note's label,
 * its byte layout, its kind numbers or the signer itself therefore fails a
 * test rather than failing a mint on a chain.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  ALICE,
  BOB,
  LIVE_UNTIL_MS,
  TEST_DOMAIN,
  buildVectors,
  noteLength,
  renderVectors,
} from "../src/vectors.js";
import { EligibilitySigner, canonicalNote } from "@cosmic-jump/verifier/eligibility";

const VECTORS = fileURLToPath(new URL("../../../packages/badges/tests/vectors.move", import.meta.url));

/** The file as the generator writes it, with line endings normalised. */
const normalise = (text: string): string => text.replace(/\r\n/g, "\n");

describe("the Move tests' signature vectors", () => {
  it("are exactly what the generator would write now", () => {
    const onDisk = normalise(readFileSync(VECTORS, "utf8"));
    const fresh = renderVectors(buildVectors());
    // If this fails, run `pnpm badges:vectors` and look at the diff: either
    // the note changed on purpose, in which case the contract has to change
    // with it, or something changed that should not have.
    expect(onDisk).toBe(fresh);
  });

  it("are signatures the signer's own public key verifies", async () => {
    const { createPublicKey, verify } = await import("node:crypto");
    const vectors = buildVectors();
    // Rebuilding key A from its seed the way the generator does, and checking
    // one signature end to end, so this test fails if `EligibilitySigner`
    // starts producing something `node:crypto` cannot verify.
    const signer = new EligibilitySigner(new Uint8Array(32).fill(0x11));
    expect(signer.publicKeyHex).toBe(vectors.keyA);

    const note = canonicalNote({
      registryId: TEST_DOMAIN,
      slot: "climber",
      address: ALICE,
      expiresAt: LIVE_UNTIL_MS,
    });
    const signature = vectors.signatures.find((entry) => entry.name === "climber_for_alice");
    expect(signature).toBeDefined();
    const key = createPublicKey({
      key: Buffer.concat([
        Buffer.from("302a300506032b6570032100", "hex"),
        Buffer.from(signer.publicKeyHex, "hex"),
      ]),
      format: "der",
      type: "spki",
    });
    expect(verify(null, note, key, Buffer.from(signature?.hex ?? "", "hex"))).toBe(true);
  });

  it("are over a note of the length the Move side asserts", () => {
    // `badges_tests::a_note_is_ninety_eight_bytes` is the other half of this.
    expect(noteLength()).toBe(98);
  });

  it("use two wallets the Move tests can write as address literals", () => {
    expect(ALICE).toBe("0xa11ce");
    expect(BOB).toBe("0xb0b");
  });
});
