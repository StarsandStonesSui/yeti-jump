/**
 * Publishes the badge package to **Sui Testnet** (Y2 milestone 3).
 *
 *   pnpm badges:publish --dry-run    say what it would cost, send nothing
 *   pnpm badges:publish              do it
 *
 * **Testnet only** (Y2 ground rule 4). The network is written into this file
 * and is not a parameter: Mainnet is Y3's, from the owner's own wallet, and a
 * flag that could point this at Mainnet is a flag somebody could mistype.
 *
 * Two transactions, which is forced and is also the safe order (§8.8.5):
 *
 * 1. **publish**, with `only_additive_upgrades` applied to the `UpgradeCap` in
 *    the same transaction, so there is never a moment at which an unrestricted
 *    capability exists (amendment 7 §7.7.1);
 * 2. **the key and the Displays**, because a programmable transaction cannot
 *    use objects its own `init` created. Until that second transaction lands
 *    the registry accepts **no keys**, so it refuses every mint - there is no
 *    window in which the contract would take a note nobody meant it to.
 *
 * Everything it creates is written to `tools/badges/testnet.json`, which the
 * verifier's `badgeChain.ts` and the build brief both read.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { EligibilitySigner } from "@cosmic-jump/verifier/eligibility";
import { SuiGrpcClient } from "@mysten/sui/grpc";
import {
  type Slot,
  buildPackage,
  costLine,
  mist,
  publishTransaction,
  readPublished,
  run,
  setupTransaction,
  simulate,
} from "../src/deploy.js";
import { keypairFrom, seedFrom } from "../src/keys.js";
import { TESTNET_RPC } from "../src/walrus.js";

const RECORD = fileURLToPath(new URL("../testnet.json", import.meta.url));
const BLOBS = fileURLToPath(new URL("../testnet-blobs.json", import.meta.url));

const dryRun = process.argv.includes("--dry-run");
const client = new SuiGrpcClient({ network: "testnet", baseUrl: TESTNET_RPC });
const publisher = keypairFrom("publisher");
const eligibility = new EligibilitySigner(seedFrom("eligibility").seed);

const blobs = JSON.parse(readFileSync(BLOBS, "utf8")) as {
  blobs: { slot: Slot; blobId: string; url: string; endEpoch: number }[];
};
const images = Object.fromEntries(blobs.blobs.map((blob) => [blob.slot, blob.url])) as Record<
  Slot,
  string
>;
if (images.climber === undefined || images.summit === undefined) {
  throw new Error("both badge pictures have to be on Walrus first: pnpm badges:walrus");
}

console.log(`publisher ${publisher.address}`);
const { balance } = await client.core.getBalance({
  owner: publisher.address,
  coinType: "0x2::sui::SUI",
});
console.log(`  holds ${mist(BigInt(balance.balance))}`);
console.log(`eligibility public key ${eligibility.publicKeyHex}`);
console.log(`climber picture ${images.climber}`);
console.log(`summit picture  ${images.summit}`);
console.log("");

console.log("building…");
const built = buildPackage();
console.log(`  ${built.modules.length} modules, ${built.dependencies.length} dependencies`);

// A generous ceiling: `simulate` caps it at the biggest coin the publisher
// holds, and an unused budget is not spent.
const dry = await simulate(
  client,
  publishTransaction(built, publisher.address),
  publisher.address,
  5_000_000_000,
);
console.log(`dry run: ${dry.success ? "ok" : `FAILED ${dry.error ?? ""}`}${dry.gasMocked ? " (gas was mocked, so this is not what it would cost)" : ""}`);
console.log(`  ${costLine(dry.cost)}`);
if (!dry.success) throw new Error("the publish would fail, so nothing was sent");
if (dryRun) {
  console.log("");
  console.log("--dry-run: nothing was sent. Run it again without the flag to publish.");
  process.exit(0);
}

console.log("");
console.log("publishing to Testnet…");
const result = await run(client, publishTransaction(built, publisher.address), publisher.keypair);
if (!result.success) throw new Error(`the publish failed: ${result.error ?? ""}`);
const published = readPublished(result);
console.log(`  digest      ${published.digest}`);
console.log(`  package     ${published.packageId}`);
console.log(`  registry    ${published.registryId}`);
console.log(`  admin cap   ${published.adminCapId}`);
console.log(`  publisher   ${published.publisherId}`);
console.log(`  upgrade cap ${published.upgradeCapId}  (restricted to additive upgrades)`);
console.log(`  ${costLine(published.cost)}`);

console.log("");
console.log("accepting the eligibility key and creating both Displays…");
const setup = await run(
  client,
  setupTransaction({
    packageId: published.packageId,
    registryId: published.registryId,
    adminCapId: published.adminCapId,
    publisherId: published.publisherId,
    eligibilityPublicKey: eligibility.publicKeyHex,
    images,
    owner: publisher.address,
  }),
  publisher.keypair,
);
if (!setup.success) throw new Error(`the key and the Displays failed: ${setup.error ?? ""}`);
console.log(`  digest ${setup.digest}`);
console.log(`  ${costLine(setup.cost)}`);

const idOf = (needle: string): string =>
  setup.created.find((object) => object.type?.includes(needle))?.id ?? "";

const record = {
  network: "testnet",
  publishedAt: new Date().toISOString(),
  publisherAddress: publisher.address,
  eligibilityPublicKey: eligibility.publicKeyHex,
  packageId: published.packageId,
  registryId: published.registryId,
  adminCapId: published.adminCapId,
  publisherObjectId: published.publisherId,
  upgradeCapId: published.upgradeCapId,
  upgradePolicy: "additive",
  displays: {
    climber: idOf("Display<" + published.packageId + "::yeti_climber"),
    summit: idOf("Display<" + published.packageId + "::summit_yeti"),
  },
  displayCaps: {
    climber: idOf("DisplayCap<" + published.packageId + "::yeti_climber"),
    summit: idOf("DisplayCap<" + published.packageId + "::summit_yeti"),
  },
  images,
  digests: { publish: published.digest, setup: setup.digest },
  costs: {
    publishDryRun: dry.cost.net.toString(),
    publish: published.cost.net.toString(),
    publishComputation: published.cost.computation.toString(),
    publishStorage: published.cost.storage.toString(),
    publishRebate: published.cost.rebate.toString(),
    setup: setup.cost.net.toString(),
    setupComputation: setup.cost.computation.toString(),
    setupStorage: setup.cost.storage.toString(),
    setupRebate: setup.cost.rebate.toString(),
  },
};
writeFileSync(RECORD, `${JSON.stringify(record, null, 2)}\n`, "utf8");

console.log("");
for (const [slot, id] of Object.entries(record.displays)) console.log(`  Display ${slot}     ${id}`);
for (const [slot, id] of Object.entries(record.displayCaps)) console.log(`  DisplayCap ${slot}  ${id}`);
console.log("");
console.log("written to tools/badges/testnet.json");
