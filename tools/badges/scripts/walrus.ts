/**
 * Puts the two badge pictures on Walrus Testnet, and renews them later
 * (amendment 8 §8.8.8).
 *
 *   pnpm badges:walrus          store both, for the longest Testnet allows
 *   pnpm badges:walrus check    say where they are and when they expire
 *   pnpm badges:walrus extend   buy them more time, without re-uploading
 *
 * **This is the one ongoing obligation Walrus adds.** A Testnet epoch is a day
 * and the ceiling is 53 of them, so the pictures last about 53 days and
 * somebody has to run `extend` before they run out. `check` says when that is.
 * If nobody does, §8.8.8 is the comfort: the badges themselves are untouched,
 * and because a Walrus blob id comes from the bytes, re-running `store` on the
 * same file restores the same id and the same URL.
 */
import { mist, run } from "../src/deploy.js";
import { keypairFrom } from "../src/keys.js";
import {
  type Stored,
  blobUrl,
  epochStartsAt,
  exchangeSuiForWal,
  frost,
  maxEpochs,
  store,
  walBalance,
  walrusClient,
  walrusEpoch,
} from "../src/walrus.js";
import { Transaction } from "@mysten/sui/transactions";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * Where the two blob ids are written down, so that `check`, `extend`, the
 * publish and the build brief all read one place.
 */
const RECORD = fileURLToPath(new URL("../testnet-blobs.json", import.meta.url));

/** Buy WAL when the publisher holds less than this. */
const WANT_WAL = 100_000_000n;
/** How much Testnet SUI to put through the exchange when it does. */
const SPEND_MIST = 200_000_000;

const command = process.argv[2] ?? "store";
const client = walrusClient();
const publisher = keypairFrom("publisher");

const brisbane = (at: number): string =>
  new Intl.DateTimeFormat("en-AU", {
    timeZone: "Australia/Brisbane",
    dateStyle: "full",
  }).format(new Date(at));

const readRecord = (): { epochs: number; storedAt: string; blobs: Stored[] } | null => {
  try {
    return JSON.parse(readFileSync(RECORD, "utf8")) as {
      epochs: number;
      storedAt: string;
      blobs: Stored[];
    };
  } catch {
    return null;
  }
};

const whenEpochEnds = async (endEpoch: number): Promise<string> => {
  const now = await walrusEpoch(client);
  const at = epochStartsAt(now, endEpoch + 1);
  const days = Math.round((at - Date.now()) / (24 * 60 * 60 * 1000));
  return `end of Walrus epoch ${endEpoch}, about ${brisbane(at)} (${days} days away)`;
};

/* --------------------------------------------------------------- store */

const doStore = async (): Promise<void> => {
  const epochs = await maxEpochs(client);
  const now = await walrusEpoch(client);
  console.log(`Walrus Testnet is in epoch ${now.epoch}; an epoch is ${now.epochDurationMs / 3_600_000} hours.`);
  console.log(`The longest anything can be stored for is ${epochs} epochs.`);

  let wal = await walBalance(client, publisher.address);
  console.log(`publisher holds ${frost(wal)}`);
  if (wal < WANT_WAL) {
    console.log(`exchanging ${mist(BigInt(SPEND_MIST))} of Testnet SUI for Testnet WAL…`);
    const swap = await exchangeSuiForWal(client, publisher.keypair, SPEND_MIST);
    console.log(swap.success ? `  done, ${swap.digest}` : `  FAILED: ${swap.error ?? ""}`);
    if (!swap.success) throw new Error("no WAL, so nothing was stored");
    await new Promise((resolve) => setTimeout(resolve, 4000));
    wal = await walBalance(client, publisher.address);
    console.log(`  publisher now holds ${frost(wal)}`);
  }

  const before = wal;
  const blobs: Stored[] = [];
  for (const slot of ["climber", "summit"] as const) {
    console.log(`storing the ${slot} badge for ${epochs} epochs…`);
    const stored = await store(client, publisher.keypair, slot, epochs);
    blobs.push(stored);
    console.log(`  ${stored.file}, ${stored.bytes} bytes`);
    console.log(`  blob id     ${stored.blobId}`);
    console.log(`  blob object ${stored.blobObjectId}`);
    console.log(`  stored to   ${await whenEpochEnds(stored.endEpoch)}`);
    console.log(`  url         ${stored.url}`);
  }
  const after = await walBalance(client, publisher.address);
  console.log("");
  console.log(`WAL spent on both: ${frost(before - after)}`);

  writeFileSync(
    RECORD,
    `${JSON.stringify({ epochs, storedAt: new Date().toISOString(), blobs }, null, 2)}\n`,
    "utf8",
  );
  console.log(`written to tools/badges/testnet-blobs.json`);
};

/* --------------------------------------------------------------- check */

const doCheck = async (): Promise<void> => {
  const record = readRecord();
  if (record === null) {
    console.log("Nothing stored yet. Run `pnpm badges:walrus`.");
    return;
  }
  const now = await walrusEpoch(client);
  console.log(`Walrus Testnet is in epoch ${now.epoch}.`);
  for (const blob of record.blobs) {
    console.log("");
    console.log(`${blob.slot}: ${blob.file}`);
    console.log(`  blob id ${blob.blobId}`);
    console.log(`  lasts until ${await whenEpochEnds(blob.endEpoch)}`);
    console.log(`  ${blob.url}`);
    const response = await fetch(blobUrl(blob.blobId), { method: "HEAD" }).catch(() => null);
    console.log(
      response === null
        ? "  the aggregator could not be reached"
        : `  the public aggregator answers ${response.status}`,
    );
  }
};

/* -------------------------------------------------------------- extend */

const doExtend = async (): Promise<void> => {
  const record = readRecord();
  if (record === null) throw new Error("nothing stored yet, so there is nothing to extend");
  const epochs = await maxEpochs(client);
  const now = await walrusEpoch(client);
  for (const blob of record.blobs) {
    // Only as far as the ceiling allows from here.
    const room = now.epoch + epochs - blob.endEpoch;
    if (room <= 0) {
      console.log(`${blob.slot}: already stored as far ahead as Walrus will sell. Nothing to do.`);
      continue;
    }
    console.log(`${blob.slot}: buying ${room} more epochs…`);
    const tx = new Transaction();
    await client.walrus.extendBlobTransaction({
      blobObjectId: blob.blobObjectId,
      epochs: room,
      transaction: tx,
    });
    const result = await run(client, tx, publisher.keypair);
    console.log(result.success ? `  done, ${result.digest}` : `  FAILED: ${result.error ?? ""}`);
  }
  console.log("Run `pnpm badges:walrus check` to see the new dates.");
};

if (command === "store") await doStore();
else if (command === "check") await doCheck();
else if (command === "extend") await doExtend();
else {
  console.log(`cosmic-jump: no such command "${command}". Try store, check or extend.`);
  process.exitCode = 1;
}
