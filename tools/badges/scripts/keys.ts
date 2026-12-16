/**
 * Y2's keys: makes any that are missing, and says what their public halves are
 * (amendment 8 §8.8.14, Y2 ground rule 5).
 *
 *   pnpm badges:keys
 *
 * **It prints no secret.** Each key's secret is written straight into its own
 * git-ignored file and never passes through anything that prints. What comes
 * out is the three public values the build brief records: two Sui addresses
 * and one Ed25519 public key.
 *
 * Running it twice is safe: a file that already exists is read, never
 * replaced. Replacing one would throw away a key the contract's key set, or a
 * Walrus blob, is already pointing at.
 */
import { EligibilitySigner } from "@cosmic-jump/verifier/eligibility";
import { KEY_FILES, keypairFrom, seedFrom } from "../src/keys.js";

/**
 * `--mainnet` (Y3, §8.9.6): the Mainnet eligibility key, and nothing else.
 * Written straight to its git-ignored file; only the public half is printed.
 */
if (process.argv.includes("--mainnet")) {
  const mainnet = seedFrom("eligibilityMainnet");
  console.log(
    mainnet.created
      ? `cosmic-jump: made ${KEY_FILES.eligibilityMainnet}. It is git-ignored and docker-ignored.`
      : `cosmic-jump: ${KEY_FILES.eligibilityMainnet} was already there, and was not touched.`,
  );
  console.log("");
  console.log("The Mainnet eligibility key. Its public half goes into the Mainnet contract's");
  console.log("accepted-key set at step 4 of the signing page. Its secret never leaves this");
  console.log("file and the Fly secret COSMIC_JUMP_BADGE_SIGNING_KEY_MAINNET.");
  console.log(`  public key  ${new EligibilitySigner(mainnet.seed).publicKeyHex}`);
  process.exit(0);
}

const made: string[] = [];

const eligibility = seedFrom("eligibility");
if (eligibility.created) made.push(KEY_FILES.eligibility);
const publisher = keypairFrom("publisher");
if (publisher.created) made.push(KEY_FILES.publisher);
const test = keypairFrom("test");
if (test.created) made.push(KEY_FILES.test);

console.log(
  made.length === 0
    ? "cosmic-jump: all three key files were already there, and none was touched."
    : `cosmic-jump: made ${made.join(", ")}. Every one is git-ignored.`,
);
console.log("");
console.log("The eligibility-signing key, which signs the note saying a wallet may mint.");
console.log("This public key goes in the contract's accepted-key set, and on Fly.io as");
console.log("COSMIC_JUMP_BADGE_SIGNING_KEY's public half. The owner replaces this at Y3.");
console.log(`  public key  ${new EligibilitySigner(eligibility.seed).publicKeyHex}`);
console.log("");
console.log("The Testnet publisher key, which publishes the package and holds the");
console.log("UpgradeCap, the Publisher, the AdminCap, both DisplayCaps and both Walrus");
console.log("Blob objects. Testnet only. Thrown away at Y3.");
console.log(`  address     ${publisher.address}`);
console.log("");
console.log("A Testnet test wallet of this session's own, which proves the two mints.");
console.log("Nobody's but mine, and of no use to anybody after Y2.");
console.log(`  address     ${test.address}`);
console.log("");
console.log("Fund the two addresses from the Testnet faucet before publishing:");
console.log("  sui client faucet --address <address>");
