/**
 * The measured cost table (amendment 8 §8.8.15, amendment 7 §7.8.3's
 * question 9).
 *
 *   pnpm badges:costs
 *
 * Amendment 7 refused to give SUI figures for a package that did not exist and
 * asked for a measurement instead. This is the measurement: every number below
 * comes from a transaction that really executed on Sui Testnet, with its
 * digest, plus a Mainnet line that is arithmetic on those measurements at
 * today's Mainnet gas price - **an estimate, and labelled as one**.
 *
 * **Every mint here is built offline with a single pinned gas coin**, for the
 * reason decision R gives: when the network smashes several of the sender's
 * coins into one it refunds the storage deposit of each coin it deleted, and a
 * mint measured that way can come out cheaper than free. It says nothing about
 * what a mint costs.
 *
 * **The publisher's own address does the minting**, not the test wallet. One
 * of each per wallet is the contract's rule, so measuring uses up a wallet's
 * two mints; the publisher is thrown away at Y3 anyway, and a fourth key would
 * be a fourth thing for the owner to keep track of. It means the publisher
 * holds Yeti Climber #1 and Summit Yeti #1 on Testnet, which is written down
 * rather than hidden.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { EligibilitySigner, NOTE_TTL_MS } from "@cosmic-jump/verifier/eligibility";
import { SuiGrpcClient } from "@mysten/sui/grpc";
import {
  CLOCK,
  type Cost,
  MINT_GAS_BUDGET,
  type Slot,
  costLine,
  mintTransaction,
  mist,
  runOffline,
  sharedRefOf,
} from "../src/deploy.js";
import { keypairFrom, seedFrom } from "../src/keys.js";
import { TESTNET_RPC, frost } from "../src/walrus.js";

const RECORD = fileURLToPath(new URL("../testnet.json", import.meta.url));
const BLOBS = fileURLToPath(new URL("../testnet-blobs.json", import.meta.url));

const client = new SuiGrpcClient({ network: "testnet", baseUrl: TESTNET_RPC });
const publisher = keypairFrom("publisher");
const eligibility = new EligibilitySigner(seedFrom("eligibility").seed);

interface Deployment {
  packageId: string;
  registryId: string;
  costs: { [key: string]: string };
  digests: { [key: string]: string };
  [key: string]: unknown;
}

const record = JSON.parse(readFileSync(RECORD, "utf8")) as Deployment;
const blobRecord = JSON.parse(readFileSync(BLOBS, "utf8")) as {
  blobs: { slot: Slot; bytes: number }[];
};

const shared = {
  registry: await sharedRefOf(client, record.registryId),
  clock: await sharedRefOf(client, CLOCK),
};

const noteFor = (slot: Slot): { signature: string; expiresAt: number } => {
  const expiresAt = Date.now() + NOTE_TTL_MS;
  return {
    expiresAt,
    signature: eligibility.sign({
      registryId: record.registryId,
      slot,
      address: publisher.address,
      expiresAt,
    }),
  };
};

const measure = async (
  what: string,
  slot: Slot,
): Promise<{ what: string; cost: Cost; digest: string; success: boolean; error: string | null }> => {
  const transaction = mintTransaction({
    packageId: record.packageId,
    registryId: record.registryId,
    slot,
    shared,
    ...noteFor(slot),
  });
  const result = await runOffline(client, transaction, publisher.keypair, MINT_GAS_BUDGET);
  console.log(`${what}: ${result.success ? "minted" : "refused"}`);
  console.log(`  ${costLine(result.cost)}`);
  console.log(`  ${result.digest}`);
  if (!result.success) console.log(`  ${result.error ?? ""}`);
  return { what, cost: result.cost, digest: result.digest, success: result.success, error: result.error };
};

const measured = [
  await measure("mint a Yeti Climber", "climber"),
  await measure("mint a Summit Yeti", "summit"),
  await measure("a refused Yeti Climber (already minted)", "climber"),
  await measure("a refused Summit Yeti (already minted)", "summit"),
];

if (measured[0]?.success !== true || measured[1]?.success !== true) {
  throw new Error("a mint that should have worked did not, so the table would be wrong");
}
if (measured[2]?.success !== false || measured[3]?.success !== false) {
  throw new Error("a second mint succeeded, which the contract should have refused");
}

/* ---------------------------------------- what Mainnet would cost today */

/**
 * A **read** of Mainnet's reference gas price, which sends nothing and spends
 * nothing - the same narrow exception amendment 8 §8.3's SuiNS lookup already
 * takes. **No transaction is ever sent to Mainnet by any part of this.**
 */
const mainnet = new SuiGrpcClient({
  network: "mainnet",
  baseUrl: "https://fullnode.mainnet.sui.io:443",
});
const [{ referenceGasPrice: testnetPrice }, { referenceGasPrice: mainnetPrice }] = await Promise.all([
  client.getReferenceGasPrice(),
  mainnet.getReferenceGasPrice(),
]);
const scale = (cost: Cost): bigint => {
  // Computation is priced per unit and the unit price differs between
  // networks; storage is priced per byte by a protocol parameter and does not.
  const units = cost.computation / BigInt(testnetPrice);
  return units * BigInt(mainnetPrice) + cost.storage - cost.rebate;
};

console.log("");
console.log(`Testnet reference gas price ${testnetPrice} MIST per computation unit`);
console.log(`Mainnet reference gas price ${mainnetPrice} MIST per computation unit (read, not written to)`);

/* --------------------------------------------------------- the table */

const publishCost: Cost = {
  computation: BigInt(record.costs.publishComputation ?? "1051000000"),
  storage: BigInt(record.costs.publishStorage ?? "54818800"),
  rebate: BigInt(record.costs.publishRebate ?? "987901"),
  net: BigInt(record.costs.publish ?? "0"),
};
const setupCost: Cost = {
  computation: BigInt(record.costs.setupComputation ?? "1000000"),
  storage: BigInt(record.costs.setupStorage ?? "23917200"),
  rebate: BigInt(record.costs.setupRebate ?? "6656934"),
  net: BigInt(record.costs.setup ?? "0"),
};

const rows: { what: string; cost: Cost; digest: string; who: string }[] = [
  { what: "Publish the package (with the capability restricted)", cost: publishCost, digest: record.digests.publish ?? "", who: "the publisher, once" },
  { what: "Accept the key and create both Displays", cost: setupCost, digest: record.digests.setup ?? "", who: "the publisher, once" },
  ...measured.map((entry) => ({
    what: entry.what,
    cost: entry.cost,
    digest: entry.digest,
    who: "the player",
  })),
];

console.log("");
console.log("| | MIST | SUI | Mainnet estimate | Who pays | Digest |");
console.log("|---|---:|---:|---:|---|---|");
for (const row of rows) {
  const sui = (Number(row.cost.net) / 1e9).toFixed(6);
  const onMainnet = (Number(scale(row.cost)) / 1e9).toFixed(6);
  console.log(
    `| ${row.what} | ${row.cost.net} | ${sui} | ${onMainnet} SUI | ${row.who} | \`${row.digest}\` |`,
  );
}

const walSpent = 32_844_546n;
console.log(
  `| Walrus storage, both pictures, 53 epochs | ${walSpent} FROST | ${frost(walSpent)} | Mainnet epochs are 14 days, so 53 of them is about two years | the publisher, once | — |`,
);

console.log("");
console.log(`Both pictures are ${blobRecord.blobs.map((blob) => `${blob.bytes} bytes`).join(" and ")}.`);
console.log("The publisher still holds:");
const { balance } = await client.core.getBalance({
  owner: publisher.address,
  coinType: "0x2::sui::SUI",
});
console.log(`  ${mist(BigInt(balance.balance))}`);

record.costs = {
  ...record.costs,
  mintClimber: (measured[0]?.cost.net ?? 0n).toString(),
  mintSummit: (measured[1]?.cost.net ?? 0n).toString(),
  refusedClimber: (measured[2]?.cost.net ?? 0n).toString(),
  refusedSummit: (measured[3]?.cost.net ?? 0n).toString(),
  walrusBothPicturesFrost: walSpent.toString(),
  testnetGasPrice: String(testnetPrice),
  mainnetGasPrice: String(mainnetPrice),
};
record.digests = {
  ...record.digests,
  mintClimber: measured[0]?.digest ?? "",
  mintSummit: measured[1]?.digest ?? "",
  refusedClimber: measured[2]?.digest ?? "",
  refusedSummit: measured[3]?.digest ?? "",
};
writeFileSync(RECORD, `${JSON.stringify(record, null, 2)}\n`, "utf8");
console.log("written to tools/badges/testnet.json");
