/**
 * The launch's transactions, built in one place.
 *
 * The signing page builds them for the owner's wallet, and `dryrun.ts` builds
 * the very same ones to simulate on Mainnet with the owner's address as
 * sender. **One builder for both** is the point: a dry run of a transaction
 * the page does not send would prove nothing.
 *
 * Nothing here signs or sends anything.
 */
import { Transaction } from "@mysten/sui/transactions";
import type { WalrusClient } from "@mysten/walrus";
import type { Slot } from "./record.js";

export const SLOTS: readonly Slot[] = ["climber", "summit"];
export const MODULES: Record<Slot, { module: string; type: string; label: string }> = {
  climber: { module: "yeti_climber", type: "YetiClimber", label: "Yeti Climber" },
  summit: { module: "summit_yeti", type: "SummitYeti", label: "Summit Yeti" },
};
export const DISPLAY_REGISTRY = "0xd";

export interface PictureMetadata {
  blobId: string;
  rootHash: Uint8Array;
  nonce: Uint8Array;
  blobDigest: Uint8Array;
  size: number;
}

/**
 * Steps 1 and 2: one picture's storage, and the upload relay's tip.
 *
 * **One picture per transaction.** The relay reads the tip's proof from the
 * transaction's first input, so a second tip in the same transaction is
 * refused at upload ("the provided nonce hash in the ptb is invalid"). The
 * Testnet rehearsal found it.
 */
export const registerTransaction = (
  walrus: WalrusClient,
  owner: string,
  picture: PictureMetadata,
  epochs: number,
): Transaction => {
  const tx = new Transaction();
  tx.setSender(owner);
  tx.add(walrus.sendUploadRelayTip({ size: picture.size, blobDigest: picture.blobDigest, nonce: picture.nonce }));
  tx.transferObjects(
    [
      walrus.registerBlob({
        size: picture.size,
        epochs,
        blobId: picture.blobId,
        rootHash: picture.rootHash,
        deletable: false,
      }),
    ],
    owner,
  );
  return tx;
};

/** Step 3: both pictures certified, once the relay holds them. */
export const certifyTransaction = (
  walrus: WalrusClient,
  owner: string,
  blobs: { blobId: string; blobObjectId: string; certificate: unknown }[],
): Transaction => {
  const tx = new Transaction();
  tx.setSender(owner);
  for (const blob of blobs) {
    tx.add(
      walrus.certifyBlob({
        certificate: blob.certificate as never,
        blobId: blob.blobId,
        blobObjectId: blob.blobObjectId,
        deletable: false,
      }),
    );
  }
  return tx;
};

/**
 * Step 4: the publish. The `UpgradeCap` goes to the owner and nothing is
 * called on it, which leaves Sui's default, compatible, policy (§8.9.1).
 */
export const publishTransaction = (owner: string, modules: string[], dependencies: string[]): Transaction => {
  const tx = new Transaction();
  tx.setSender(owner);
  const [upgradeCap] = tx.publish({ modules, dependencies });
  if (upgradeCap === undefined) throw new Error("The publish returned no upgrade capability.");
  tx.transferObjects([upgradeCap], owner);
  return tx;
};

const hexBytes = (hex: string): number[] => Array.from(hex.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16));

/** Step 5: the eligibility key accepted, and both Displays created. */
export const setupTransaction = (input: {
  owner: string;
  packageId: string;
  registryId: string;
  adminCapId: string;
  publisherObjectId: string;
  eligibilityPublicKey: string;
  images: Record<Slot, string>;
  projectUrl: string;
}): Transaction => {
  const tx = new Transaction();
  tx.setSender(input.owner);
  tx.moveCall({
    target: `${input.packageId}::registry::add_key`,
    arguments: [
      tx.object(input.registryId),
      tx.object(input.adminCapId),
      tx.pure.vector("u8", hexBytes(input.eligibilityPublicKey)),
    ],
  });
  const caps = SLOTS.map((slot) => {
    const [cap] = tx.moveCall({
      target: `${input.packageId}::${MODULES[slot].module}::create_display`,
      arguments: [
        tx.object(DISPLAY_REGISTRY),
        tx.object(input.publisherObjectId),
        tx.pure.string(input.images[slot]),
        tx.pure.string(input.projectUrl),
      ],
    });
    if (cap === undefined) throw new Error("create_display returned no capability.");
    return cap;
  });
  tx.transferObjects(caps, input.owner);
  return tx;
};

export { hexBytes };
