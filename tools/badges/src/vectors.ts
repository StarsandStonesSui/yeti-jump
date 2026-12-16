/**
 * The Move tests' signature vectors (amendment 8 §8.8.16).
 *
 *   pnpm badges:vectors
 *
 * **Why these exist.** The contract's central check is an Ed25519 signature
 * over the note's 98 bytes, and a Move test cannot sign anything: there is no
 * signing primitive in Move, only `ed25519_verify`. So the signatures the Move
 * tests present have to be made out here, by **the server's own signing code**
 * (`EligibilitySigner`, the same class the note route uses), and written into
 * a `#[test_only]` Move module of constants.
 *
 * **Why they can be constants at all.** The note's domain separator is the
 * registry's object id, and `registry::new_for_testing` takes that as a
 * parameter precisely so that a test can fix it (a test cannot choose a `UID`).
 * So every byte of a test note is known at the time this script runs.
 *
 * **How drift is caught.** `tools/badges/test/vectors.test.ts` rebuilds every
 * vector from the production signer and asserts that the committed Move file
 * is byte-for-byte what this script would write now. So a change to the label,
 * the layout or the signer fails a test rather than failing a mint.
 *
 * **Nothing here is a secret.** The two keys are derived from fixed, published
 * seeds that exist only to be put in a test file. They sign nothing real, they
 * are not in the contract's key set on any network, and the eligibility key
 * the server actually uses is generated separately and never printed.
 */
import { EligibilitySigner, canonicalNote } from "@cosmic-jump/verifier/eligibility";

/**
 * The accepted key in most tests, and a second one for the add-and-remove
 * tests. Fixed bytes, so that a regenerated vector file is identical.
 */
const SEED_A = new Uint8Array(32).fill(0x11);
const SEED_B = new Uint8Array(32).fill(0x22);

/**
 * The domain the Move tests' registry is built with.
 *
 * On a real chain the domain is the `BadgeRegistry`'s own object id, which a
 * test cannot choose - so `registry::new_for_testing` takes it as a parameter
 * and `badges_tests` passes this. Any fixed address would do; this one is
 * memorable and obviously not a real id.
 */
export const TEST_DOMAIN = "0xdefaced";

/** The two wallets the Move tests use, as their Move literals. */
export const ALICE = "0xa11ce";
export const BOB = "0xb0b";

/**
 * A fixed moment, well after the clock a test sets, so a note is live. The
 * Move tests set the test `Clock` to `NOW_MS` and the expiry is comfortably
 * past it.
 */
export const NOW_MS = 1_764_000_000_000; // 2025-11-24T15:20:00Z
export const LIVE_UNTIL_MS = NOW_MS + 5 * 60 * 1000;
/** One millisecond before `NOW_MS`, so the expiry check is the thing that fires. */
export const EXPIRED_AT_MS = NOW_MS - 1;

/**
 * Another deployment's registry id (Y3, the Move review's finding F3): a note
 * signed by an accepted key for this domain is the shape of a Testnet note
 * presented to the Mainnet registry, and must be refused.
 */
export const OTHER_DOMAIN = "0xfeed";

/**
 * A byte vector as a Move literal, eight bytes to a line so the file is
 * readable and a diff in it is legible.
 */
const byteVector = (name: string, hex: string): string => {
  const bytes = (hex.match(/../g) ?? []).map((pair) => `0x${pair}`);
  const rows: string[] = [];
  for (let at = 0; at < bytes.length; at += 8) {
    rows.push(`        ${bytes.slice(at, at + 8).join(", ")},`);
  }
  return [`public fun ${name}(): vector<u8> {`, "    vector[", ...rows, "    ]", "}"].join("\n");
};

interface Vector {
  readonly name: string;
  readonly doc: string;
  readonly hex: string;
}

export interface Vectors {
  readonly keyA: string;
  readonly keyB: string;
  readonly signatures: readonly Vector[];
}

export const buildVectors = (): Vectors => {
  const a = new EligibilitySigner(SEED_A);
  const b = new EligibilitySigner(SEED_B);
  const signatures: Vector[] = [
    {
      name: "climber_for_alice",
      doc: "A good Yeti Climber note for Alice, signed by key A.",
      hex: a.sign({ registryId: TEST_DOMAIN, slot: "climber", address: ALICE, expiresAt: LIVE_UNTIL_MS }),
    },
    {
      name: "summit_for_alice",
      doc: "A good Summit note for Alice, signed by key A.",
      hex: a.sign({ registryId: TEST_DOMAIN, slot: "summit", address: ALICE, expiresAt: LIVE_UNTIL_MS }),
    },
    {
      name: "climber_for_bob",
      doc: "A good Yeti Climber note for Bob, signed by key A.",
      hex: a.sign({ registryId: TEST_DOMAIN, slot: "climber", address: BOB, expiresAt: LIVE_UNTIL_MS }),
    },
    {
      name: "climber_for_alice_expired",
      doc: "A Yeti Climber note for Alice that expired a millisecond ago.",
      hex: a.sign({ registryId: TEST_DOMAIN, slot: "climber", address: ALICE, expiresAt: EXPIRED_AT_MS }),
    },
    {
      name: "climber_for_alice_other_deployment",
      doc: "A good Yeti Climber note for Alice, signed by key A, for another registry's id.",
      hex: a.sign({ registryId: OTHER_DOMAIN, slot: "climber", address: ALICE, expiresAt: LIVE_UNTIL_MS }),
    },
    {
      name: "summit_for_alice_other_deployment",
      doc: "The same, for the Summit mint.",
      hex: a.sign({ registryId: OTHER_DOMAIN, slot: "summit", address: ALICE, expiresAt: LIVE_UNTIL_MS }),
    },
    {
      name: "climber_for_alice_expiring_now",
      doc: "A Yeti Climber note for Alice expiring at exactly NOW_MS, which is still good.",
      hex: a.sign({ registryId: TEST_DOMAIN, slot: "climber", address: ALICE, expiresAt: NOW_MS }),
    },
    {
      name: "climber_for_alice_from_key_b",
      doc: "A good Yeti Climber note for Alice, signed by key B instead.",
      hex: b.sign({ registryId: TEST_DOMAIN, slot: "climber", address: ALICE, expiresAt: LIVE_UNTIL_MS }),
    },
  ];
  return { keyA: a.publicKeyHex, keyB: b.publicKeyHex, signatures };
};

/** What 98 bytes a note is, so the Move module's own comment can say it. */
export const noteLength = (): number =>
  canonicalNote({
    registryId: TEST_DOMAIN,
    slot: "climber",
    address: ALICE,
    expiresAt: LIVE_UNTIL_MS,
  }).length;

export const renderVectors = (vectors: Vectors): string => {
  const lines: string[] = [
    "/// Signature vectors for the Move tests. **Generated - do not edit.**",
    "///",
    "///     pnpm badges:vectors",
    "///",
    "/// Made by `tools/badges/src/vectors.ts` using the server's own",
    "/// `EligibilitySigner` - the same class the note route signs with - because a",
    "/// Move test cannot sign anything and the contract's central check is a",
    `/// signature over the note's ${noteLength()} bytes.`,
    "///",
    "/// They can be constants because the note's domain separator is the",
    "/// registry's object id, which `registry::new_for_testing` takes as a parameter",
    "/// so that a test can fix it.",
    "///",
    "/// `tools/badges/test/vectors.test.ts` rebuilds every one of these from the",
    "/// production signer and fails if this file is not what the script would write",
    "/// now, so a change to the label, the layout or the signer fails a test rather",
    "/// than failing a mint.",
    "///",
    "/// **Neither key is a secret.** Both come from fixed, published seeds that",
    "/// exist only to be in a test file; they sign nothing real and are in no",
    "/// contract's key set on any network.",
    "#[test_only]",
    "module cosmic_jump_badges::vectors;",
    "",
    "/// The key the tests accept.",
    byteVector("key_a", vectors.keyA),
    "",
    "/// A second key, for the add-one and remove-one tests.",
    byteVector("key_b", vectors.keyB),
    "",
    "/// Sixty-four bytes that are not a signature of anything.",
    "public fun rubbish_signature(): vector<u8> { vector::tabulate!(64, |_| 1u8) }",
  ];
  for (const vector of vectors.signatures) {
    lines.push("", `/// ${vector.doc}`, byteVector(vector.name, vector.hex));
  }
  lines.push("");
  return lines.join("\n");
};
