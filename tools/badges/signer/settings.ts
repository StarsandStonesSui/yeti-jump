/**
 * What the signing page and the Mainnet dry run agree on: the owner, each
 * network's chain identifier and Walrus settings, the reviewed build, and how
 * the pictures' Walrus metadata is worked out. Node only.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SuiGrpcClient } from "@mysten/sui/grpc";
import { walrus } from "@mysten/walrus";
import { buildPackage, PACKAGE_PATH } from "../src/deploy.js";
import { ART_DIR, ART_FILES } from "../src/walrus.js";
import { type LaunchRecord, type Network, type Slot, SLOT_NAMES } from "./record.js";

/** The owner's address, from milestone 1 (Y3). The page refuses any other. */
export const OWNER_MAINNET = "0x8c8161446b9894aed7a40e7bcee14ce2878f311c1a7e32c7bca83074798d6df5";

/** Each network's chain identifier, which the page checks the node reports. */
export const CHAIN_ID: Record<Network, string> = {
  mainnet: "4btiuiMPvEENsttpZC7CZ53DruC3MAgfznDbASZ7DR6S",
  testnet: "69WiPg3DAQiwdxfncX6wYQ2siKwAe6L9BZthQea3JNMD",
};

export const WALRUS: Record<Network, LaunchRecord["walrus"]> = {
  mainnet: {
    // The most Walrus Mainnet allows ahead (§8.9.4): 53 epochs of 14 days.
    epochs: 53,
    numShards: 1000,
    aggregator: "https://aggregator.walrus-mainnet.walrus.space",
    uploadRelay: "https://upload-relay.mainnet.walrus.space",
    // 40 MIST per KiB of encoded size, about 2.6 million MIST a picture. Ten
    // million is the most the page will let the relay ask for.
    maxTipMist: 10_000_000,
  },
  testnet: {
    // A rehearsal: three one-day epochs, so it spends little of the faucet WAL.
    epochs: 3,
    numShards: 1000,
    aggregator: "https://aggregator.walrus-testnet.walrus.space",
    uploadRelay: "https://upload-relay.testnet.walrus.space",
    maxTipMist: 10_000_000,
  },
};

/**
 * The digest the review read (Y3, milestone 2). **A changed byte locks the
 * publish step** (§8.9.3, check 4): the page compares the two and refuses.
 */
export const REVIEWED_BUILD_DIGEST = "a916aec05587e09eac19673f53953e59790a1eb46630d4cb9e14df1fc2a7036b";

/** The package, and the digest `sui move build` gives it for this network. */
export const buildContract = (network: Network) => {
  const built = buildPackage();
  const out = execFileSync(
    "sui",
    ["move", "build", "--path", PACKAGE_PATH, "-e", network, "--dump-bytecode-as-base64"],
    { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  const parsed = JSON.parse(out.slice(out.indexOf("{"))) as { digest: number[]; modules: string[] };
  if (JSON.stringify(parsed.modules) !== JSON.stringify(built.modules)) {
    throw new Error("The package built differently for this network. Stop, and look at Move.lock.");
  }
  return { built, buildDigest: Buffer.from(parsed.digest).toString("hex") };
};

export const loadPictures = (): Record<Slot, Buffer> =>
  Object.fromEntries(SLOT_NAMES.map((slot) => [slot, readFileSync(join(ART_DIR, ART_FILES[slot]))])) as Record<
    Slot,
    Buffer
  >;

export interface Metadata {
  blobId: string;
  /** Base64, as the page is handed them. */
  rootHash: string;
  nonce: string;
  blobDigest: string;
  size: number;
  encodingType: string;
}

/**
 * Each picture's Walrus metadata: its blob id, root hash and digest. **Pure
 * computation**, with the shard count given, so nothing is asked of the
 * network. The nonce is fixed once and kept in the record, because the upload
 * relay's tip is paid against it; with none kept, a fresh one is made.
 */
export const pictureMetadata = async (
  network: Network,
  pictures: Record<Slot, Buffer>,
  numShards: number,
  nonces: Partial<Record<Slot, string | undefined>>,
): Promise<Record<Slot, Metadata>> => {
  const client = new SuiGrpcClient({ network, baseUrl: `https://fullnode.${network}.sui.io:443` }).$extend(walrus());
  const entries = await Promise.all(
    SLOT_NAMES.map(async (slot) => {
      const kept = nonces[slot];
      const computed = await client.walrus.computeBlobMetadata({
        bytes: new Uint8Array(pictures[slot]),
        numShards,
        ...(kept === undefined ? {} : { nonce: new Uint8Array(Buffer.from(kept, "base64")) }),
      });
      const blobDigest = await computed.blobDigest();
      return [
        slot,
        {
          blobId: computed.blobId,
          rootHash: Buffer.from(computed.rootHash).toString("base64"),
          nonce: Buffer.from(computed.nonce).toString("base64"),
          blobDigest: Buffer.from(blobDigest).toString("base64"),
          size: pictures[slot].length,
          encodingType: String(computed.metadata.encodingType),
        },
      ] as const;
    }),
  );
  return Object.fromEntries(entries) as Record<Slot, Metadata>;
};
