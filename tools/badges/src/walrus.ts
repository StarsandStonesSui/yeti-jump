/**
 * The badge art on Walrus Testnet (amendment 8 §8.8.8).
 *
 * **The owner's answer to open question 5, 25 November 2026:** the badge art
 * goes on Walrus rather than on this site, deliberately, as a first test of
 * Walrus for every later NFT. This module is that test.
 *
 * **Our own transaction, not the public publisher.** The public Walrus Testnet
 * publisher would store a blob for nothing, and it was not used, for two
 * reasons: milestone 3 wants the storage cost **measured** in WAL and SUI, and
 * a cost table taken from somebody else's transaction is not a measurement;
 * and a blob the public publisher paid for is a blob only the publisher can
 * extend, where ours can be renewed by us, from here, with a command.
 *
 * **Testnet only** (Y2 ground rule 4). The network is fixed in the code below
 * and nothing takes it as a parameter: Walrus Mainnet is Y3's, with the
 * owner's own wallet.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Signer } from "@mysten/sui/cryptography";
import { SuiGrpcClient } from "@mysten/sui/grpc";
import { Transaction } from "@mysten/sui/transactions";
import { walrus } from "@mysten/walrus";
import { type Slot, run } from "./deploy.js";
import { ROOT } from "./keys.js";

export const TESTNET_RPC = "https://fullnode.testnet.sui.io:443";

/** Where a blob is read from, by anyone, with no key and no account. */
export const AGGREGATOR = "https://aggregator.walrus-testnet.walrus.space";

/**
 * The relay that does the writing.
 *
 * Writing a blob straight to the storage nodes is about 2,200 requests from
 * this machine; the relay makes it a handful, for a tip of 105 MIST. Nothing
 * about the blob changes - the same bytes, the same id, the same owner.
 */
const UPLOAD_RELAY = "https://upload-relay.testnet.walrus.space";
const MAX_TIP_MIST = 100_000;

/** Testnet's WAL. */
export const WAL_TYPE =
  "0x8270feb7375eee355e64fdb69c50abb6b5f9393a722883c1cf45f8e26048810a::wal::WAL";

/**
 * The Testnet SUI-for-WAL exchange, which is how an address gets Testnet WAL.
 * The id is one of the four the Walrus SDK ships for Testnet.
 */
const EXCHANGE_PACKAGE = "0x82593828ed3fcb8c6a235eac9abd0adbe9c5f9bbffa9b1e7a45cdd884481ef9f";
const EXCHANGE_OBJECT = "0xf4d164ea2def5fe07dc573992a029e010dba09b1a8dcbc44c5c2e79567f39073";

/** The file each badge's picture is, inside the verifier. */
export const ART_DIR = join(ROOT, "packages/verifier/badges");
export const ART_FILES: Record<Slot, string> = {
  climber: "yeti-climber-badge.png",
  summit: "yeti-summit-badge.png",
};

/**
 * A Testnet client that can read and write Walrus blobs.
 *
 * The return type is inferred rather than written out: `$extend` produces a
 * client whose `walrus` property is the extension's own type, and naming that
 * type by hand loses it.
 */
export const walrusClient = () =>
  new SuiGrpcClient({ network: "testnet", baseUrl: TESTNET_RPC }).$extend(
    walrus({
      uploadRelay: { host: UPLOAD_RELAY, sendTip: { max: MAX_TIP_MIST } },
      storageNodeClientOptions: { timeout: 60_000 },
    }),
  );

/** FROST is to WAL what MIST is to SUI. */
export const frost = (value: bigint): string => {
  const wal = Number(value) / 1_000_000_000;
  return `${value.toString()} FROST (${wal.toFixed(9).replace(/0+$/, "").replace(/[.]$/, "")} WAL)`;
};

/** Whatever `walrusClient()` hands back, named so signatures can use it. */
export type WalrusCapable = ReturnType<typeof walrusClient>;

export const walBalance = async (client: SuiGrpcClient, owner: string): Promise<bigint> => {
  const { balance } = await client.core.getBalance({ owner, coinType: WAL_TYPE });
  return BigInt(balance.balance);
};

/**
 * Buys Testnet WAL with Testnet SUI, at the Testnet exchange.
 *
 * Both sides are faucet money on a test network, so nothing is bought in the
 * sense ground rule 4 forbids: no account is made, no money is spent, and
 * neither token exists anywhere real.
 */
export const exchangeSuiForWal = async (
  client: SuiGrpcClient,
  signer: Signer,
  mistToSpend: number,
): Promise<{ digest: string; success: boolean; error: string | null }> => {
  const tx = new Transaction();
  const payment = tx.coin({ balance: mistToSpend, useGasCoin: false });
  const [wal] = tx.moveCall({
    target: `${EXCHANGE_PACKAGE}::wal_exchange::exchange_all_for_wal`,
    arguments: [tx.object(EXCHANGE_OBJECT), payment],
  });
  if (wal === undefined) throw new Error("the exchange returned no WAL");
  tx.transferObjects([wal], signer.toSuiAddress());
  const result = await run(client, tx, signer);
  return { digest: result.digest, success: result.success, error: result.error };
};

export interface Stored {
  slot: Slot;
  file: string;
  bytes: number;
  blobId: string;
  /** The `Blob` object our address holds, which is what `extend` renews. */
  blobObjectId: string;
  /** The last epoch the blob is stored for. */
  endEpoch: number;
  url: string;
}

/** Where anybody reads a blob, with no key, no account and no WAL. */
export const blobUrl = (blobId: string): string => `${AGGREGATOR}/v1/blobs/${blobId}`;

/**
 * The longest a Testnet blob can be stored for.
 *
 * Walrus keeps "future accounting" a fixed number of epochs ahead and will not
 * sell storage past it. On Testnet an epoch is one day and the window is 53, so
 * this is both the ceiling and about 53 days. It is read rather than assumed,
 * because it is the number §8.8.8 promises the owner.
 */
export const maxEpochs = async (client: WalrusCapable): Promise<number> => {
  const state = await client.walrus.systemState();
  return Number(state.future_accounting.length);
};

/** The epoch Walrus is in now, and when it ends. */
export const walrusEpoch = async (
  client: WalrusCapable,
): Promise<{ epoch: number; epochDurationMs: number; firstEpochStartMs: number }> => {
  const staking = await client.walrus.stakingState();
  return {
    epoch: Number(staking.epoch),
    epochDurationMs: Number(staking.epoch_duration),
    firstEpochStartMs: Number(staking.first_epoch_start),
  };
};

/** When an epoch begins, in unix ms. */
export const epochStartsAt = (
  at: { epochDurationMs: number; firstEpochStartMs: number },
  epoch: number,
): number => at.firstEpochStartMs + epoch * at.epochDurationMs;

/**
 * Writes one badge's picture to Walrus, permanently, for `epochs` epochs.
 *
 * **Permanent, not deletable.** A deletable blob can be reclaimed, and a badge
 * whose picture somebody could delete is not a badge whose picture is safe.
 * The storage still expires; §8.8.8 says what happens then, and that
 * re-uploading the same file restores the same id and the same URL.
 */
export const store = async (
  client: WalrusCapable,
  signer: Signer,
  slot: Slot,
  epochs: number,
): Promise<Stored> => {
  const file = ART_FILES[slot];
  const bytes = readFileSync(join(ART_DIR, file));
  const result = await client.walrus.writeBlob({
    blob: new Uint8Array(bytes),
    deletable: false,
    epochs,
    signer,
  });
  const object = result.blobObject;
  return {
    slot,
    file,
    bytes: bytes.length,
    blobId: result.blobId,
    blobObjectId: object.id,
    endEpoch: Number(object.storage.end_epoch),
    url: blobUrl(result.blobId),
  };
};
