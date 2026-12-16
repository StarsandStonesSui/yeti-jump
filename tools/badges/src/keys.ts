/**
 * Y2's keys, each in a git-ignored file of its own (amendment 8 §8.8.14,
 * Y2 ground rule 5).
 *
 * **Three jobs, three files, and the most dangerous mistake available is to
 * let them become fewer** (amendment 7 §7.7):
 *
 * | File | What it is for |
 * |---|---|
 * | `.yeti-badge-key` | The **eligibility-signing key**. Signs the short note saying a wallet may mint. Also a host secret on Fly.io. Never a Sui transaction |
 * | `.sui-publisher-key` | The **Testnet publisher key**. Publishes the package and holds the `UpgradeCap`, the `Publisher`, the `AdminCap`, both `DisplayCap`s and both Walrus `Blob` objects. Testnet only, thrown away at Y3 |
 * | `.yeti-test-key` | A **Testnet test wallet of this session's own**, which proves the mints. Nobody's but mine |
 *
 * The server's existing `.sui-server-key` is not touched by any of this: it
 * pays gas and nothing else (§7.7.3), and Y2 never asks it to sign anything.
 *
 * **No secret is ever printed, logged, committed or returned as a string.**
 * Each file holds 64 lowercase hex characters - 32 raw bytes - written with
 * owner-only permissions where the platform honours them, and the only thing
 * these functions hand back is a keypair object and a public address.
 *
 * **Nothing here belongs to the owner or to a player.** Y2 never asks anybody
 * for a recovery phrase or a private key, and never shows one.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Ed25519Keypair } from "@mysten/sui/keypairs/ed25519";

/** The repository root, so a key file is beside `.sui-server-key`. */
export const ROOT = fileURLToPath(new URL("../../../", import.meta.url));

export const KEY_FILES = {
  /** Signs eligibility notes. Not a Sui key: it never pays for anything. */
  eligibility: ".yeti-badge-key",
  /** Publishes the package on Testnet and holds everything it creates. */
  publisher: ".sui-publisher-key",
  /** This session's own test wallet, which mints the two proving badges. */
  test: ".yeti-test-key",
  /**
   * Y3 (§8.9.6): the Mainnet eligibility key, the only key Y3 makes. It signs
   * notes and nothing else; it owns nothing and pays for nothing.
   */
  eligibilityMainnet: ".yeti-badge-key-mainnet",
} as const;

const SEED_BYTES = 32;

/**
 * Reads a 32-byte seed, creating it from a CSPRNG if the file is not there.
 *
 * Creating rather than failing, because every one of these keys is meant to be
 * generated on the machine that uses it and never typed in by anybody. A file
 * that already exists is never overwritten: that would throw away a key the
 * contract's key set, or a Walrus blob, is already pointing at.
 */
export const seedFrom = (which: keyof typeof KEY_FILES): { seed: Uint8Array; created: boolean } => {
  const file = join(ROOT, KEY_FILES[which]);
  if (existsSync(file)) {
    const text = readFileSync(file, "utf8").trim();
    if (!/^[0-9a-f]{64}$/.test(text)) {
      throw new Error(
        `${KEY_FILES[which]} should be 64 lowercase hex characters. Move it aside and run ` +
          `pnpm badges:keys to make a new one - but only if nothing is pointing at the old one.`,
      );
    }
    return { seed: new Uint8Array(Buffer.from(text, "hex")), created: false };
  }
  mkdirSync(dirname(file), { recursive: true });
  const seed = new Uint8Array(randomBytes(SEED_BYTES));
  // Straight to the file, never through a variable anything prints.
  writeFileSync(file, Buffer.from(seed).toString("hex"), { encoding: "utf8", mode: 0o600 });
  try {
    chmodSync(file, 0o600);
  } catch {
    // Windows does not honour the mode. The file is still git-ignored, which
    // is the protection that matters here.
  }
  return { seed, created: true };
};

/** A Sui keypair from one of the files, and its address. */
export const keypairFrom = (
  which: "publisher" | "test",
): { keypair: Ed25519Keypair; address: string; created: boolean } => {
  const { seed, created } = seedFrom(which);
  const keypair = Ed25519Keypair.fromSecretKey(seed);
  return { keypair, address: keypair.getPublicKey().toSuiAddress(), created };
};
