/**
 * The Mainnet dry runs (Y3 milestone 2, §8.9.3): **simulation only**.
 *
 *   pnpm badges:dryrun
 *
 * Builds the transactions the signing page will ask the owner to sign, with
 * the same builders, and simulates each on Mainnet with **the owner's address
 * as sender and the owner's own coins as gas**. It holds no key, signs
 * nothing and sends nothing: `simulateTransaction` is a read.
 *
 * Steps 1, 2 and 4 are simulated as they are. Steps 3 and 5 cannot be: the
 * certify needs the storage nodes' certificate, which exists only after an
 * upload, and the set-up names objects the publish has not created yet. Their
 * cost is the Testnet rehearsal's, with its computation scaled to Mainnet's
 * gas price (storage is priced the same on both networks).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SuiGrpcClient } from "@mysten/sui/grpc";
import { walrus } from "@mysten/walrus";
import { ROOT } from "../src/keys.js";
import type { LaunchRecord } from "./record.js";
import { buildContract, CHAIN_ID, loadPictures, OWNER_MAINNET, pictureMetadata, REVIEWED_BUILD_DIGEST, WALRUS } from "./settings.js";
import { type DryRun, simulator } from "./simulate.js";
import { publishTransaction, registerTransaction, SLOTS } from "./transactions.js";

const WAL_TYPE = "0x356a26eb9e012a68958082340d4c4116e7f55615cf27affcff209cf0ae544f59::wal::WAL";
const settings = WALRUS.mainnet;

const client = new SuiGrpcClient({ network: "mainnet", baseUrl: "https://fullnode.mainnet.sui.io:443" }).$extend(
  walrus({ uploadRelay: { host: settings.uploadRelay, sendTip: { max: settings.maxTipMist } } }),
);
const { prepare } = simulator(client, () => OWNER_MAINNET);

const sui = (mist: bigint): string => (Number(mist) / 1e9).toFixed(6);
const say = (line = ""): void => console.log(line);

const chain = await client.core.getChainIdentifier();
const said = typeof chain === "string" ? chain : (chain as { chainIdentifier: string }).chainIdentifier;
if (said !== CHAIN_ID.mainnet) throw new Error(`This node is not Sui Mainnet (${said}).`);
const system = await client.walrus.systemState();
if (Number(system.committee.n_shards) !== settings.numShards) throw new Error("Walrus Mainnet's shard count changed.");
const { referenceGasPrice } = await client.getReferenceGasPrice();

const { built, buildDigest } = buildContract("mainnet");
if (buildDigest !== REVIEWED_BUILD_DIGEST) throw new Error(`The build is not the reviewed one: ${buildDigest}`);

const metadata = await pictureMetadata("mainnet", loadPictures(), settings.numShards, {});
const fromBase64 = (text: string) => new Uint8Array(Buffer.from(text, "base64"));

interface Line {
  step: string;
  dry: DryRun | null;
  sui: bigint;
  wal: bigint;
  note: string;
}
const lines: Line[] = [];
const balanceOf = (dry: DryRun, type: string): bigint =>
  -dry.balances.filter((change) => change.coinType.endsWith(type)).reduce((sum, change) => sum + change.amount, 0n);

for (const [index, slot] of SLOTS.entries()) {
  const meta = metadata[slot];
  const tx = registerTransaction(
    client.walrus,
    OWNER_MAINNET,
    {
      blobId: meta.blobId,
      rootHash: fromBase64(meta.rootHash),
      nonce: fromBase64(meta.nonce),
      blobDigest: fromBase64(meta.blobDigest),
      size: meta.size,
    },
    settings.epochs,
  );
  const { dry } = await prepare(tx);
  lines.push({
    step: `${index + 1}. Store the ${slot} picture (${settings.epochs} epochs)`,
    dry,
    sui: balanceOf(dry, "::sui::SUI"),
    wal: balanceOf(dry, "::wal::WAL"),
    note: "simulated on Mainnet",
  });
}

const { dry: publish } = await prepare(publishTransaction(OWNER_MAINNET, built.modules, built.dependencies));

/** Steps 3 and 5, from the rehearsal: computation scaled to Mainnet's price. */
const rehearsal = JSON.parse(readFileSync(join(ROOT, "tools/badges/rehearsal-testnet.json"), "utf8")) as LaunchRecord;
const TESTNET_GAS_PRICE = 1000n;
const scaled = (name: "certify" | "setup"): bigint => {
  const cost = rehearsal.steps[name].cost;
  if (cost === undefined) throw new Error(`The rehearsal has no ${name} cost.`);
  const computation = (BigInt(cost.computation) * BigInt(referenceGasPrice)) / TESTNET_GAS_PRICE;
  return computation + BigInt(cost.storage) - BigInt(cost.rebate);
};
lines.push({ step: "3. Certify both pictures", dry: null, sui: scaled("certify"), wal: 0n, note: "from the Testnet rehearsal" });
lines.push({ step: "4. Publish the contract", dry: publish, sui: balanceOf(publish, "::sui::SUI"), wal: 0n, note: "simulated on Mainnet" });
lines.push({ step: "5. Accept the key; create both Displays", dry: null, sui: scaled("setup"), wal: 0n, note: "from the Testnet rehearsal" });

const [suiBalance, walBalance] = await Promise.all([
  client.core.getBalance({ owner: OWNER_MAINNET, coinType: "0x2::sui::SUI" }),
  client.core.getBalance({ owner: OWNER_MAINNET, coinType: WAL_TYPE }),
]);

say("");
say(`  Mainnet dry runs, sender ${OWNER_MAINNET}`);
say(`  Reference gas price ${referenceGasPrice} MIST; build ${buildDigest.slice(0, 16)}… (the reviewed one)`);
say("");
for (const line of lines) {
  const status = line.dry === null ? "estimate" : line.dry.ok ? "passed" : `FAILED: ${line.dry.error ?? ""}`;
  say(`  ${line.step.padEnd(44)} ${sui(line.sui).padStart(10)} SUI ${sui(line.wal).padStart(10)} WAL   ${status} (${line.note})`);
  if (line.dry !== null) {
    for (const object of line.dry.created) say(`      creates ${object.type.split("::").slice(-2).join("::")} -> ${object.owner === OWNER_MAINNET ? "the owner" : object.owner}`);
  }
}
const totalSui = lines.reduce((sum, line) => sum + line.sui, 0n);
const totalWal = lines.reduce((sum, line) => sum + line.wal, 0n);
say("");
say(`  ${"Total".padEnd(44)} ${sui(totalSui).padStart(10)} SUI ${sui(totalWal).padStart(10)} WAL`);
say(`  ${"The owner holds".padEnd(44)} ${sui(BigInt(suiBalance.balance.balance)).padStart(10)} SUI ${sui(BigInt(walBalance.balance.balance)).padStart(10)} WAL`);
say("");

const out = join(ROOT, "Claude outputs", "y3-mainnet-dryrun.json");
writeFileSync(
  out,
  `${JSON.stringify(
    {
      at: new Date().toISOString(),
      sender: OWNER_MAINNET,
      referenceGasPrice: String(referenceGasPrice),
      buildDigest,
      lines: lines.map((line) => ({
        step: line.step,
        ok: line.dry?.ok ?? null,
        error: line.dry?.error ?? null,
        note: line.note,
        sui: line.sui.toString(),
        wal: line.wal.toString(),
        gas: line.dry === null ? null : Object.fromEntries(Object.entries(line.dry.cost).map(([k, v]) => [k, v.toString()])),
        creates: line.dry?.created.map((object) => ({ type: object.type, owner: object.owner })) ?? null,
      })),
      totalSui: totalSui.toString(),
      totalWal: totalWal.toString(),
    },
    null,
    2,
  )}\n`,
);
say(`  Written to ${out}`);
