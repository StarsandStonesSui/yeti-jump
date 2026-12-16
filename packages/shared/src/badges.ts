/**
 * Where the Yeti badge contract lives, on each network (amendment 8 §8.8, §8.9).
 *
 * **One copy, read by the server and the browser alike** (Y3, the
 * wallet-safety review's finding 3). The server builds a mint call from it;
 * the page checks every call it is handed against it before a wallet is asked
 * to sign. A server that had been tampered with, or simply had a bug, could
 * otherwise hand the page any transaction at all, and the page would put it
 * in front of a wallet holding real money.
 */
export type BadgeNetwork = "testnet" | "mainnet";

export interface BadgeDeployment {
  readonly packageId: string;
  /** The shared `BadgeRegistry`, which is also the note's domain separator. */
  readonly registryId: string;
}

/**
 * **No module or function name is here.** This file is in the player's
 * download, and the second badge's names are not (§8.6.2; a test greps the
 * bundle for them). The page checks the package, the registry and the shape
 * of the arguments instead - and in this package the only functions that
 * take a registry, a signature, an expiry and the clock are the two mints.
 */

/** The shared `Clock`, which the contract checks a note's expiry against. */
export const CLOCK_ID = "0x6";

/**
 * What is published where.
 *
 * Mainnet was null until the owner signed the launch in Y3's milestone 3, and
 * a Mainnet server offers no mint while it is: neither side falls back to the
 * Testnet contract. Yeti Jump itself stays on Testnet until milestone 4's
 * switch (`COSMIC_JUMP_YETI_NETWORK`).
 */
export const BADGE_DEPLOYMENTS: Readonly<Record<BadgeNetwork, BadgeDeployment | null>> = {
  // Milestone 3 of Y2, 27 November 2026.
  testnet: {
    packageId: "0x9c250c8402bb4da260246891bb527ad4ab278a6fcc038fe8c42715e7f5d50280",
    registryId: "0xf841f79b4b303dc187464df3828197a45f65fb7e76a74adbe8c33362c84a02a0",
  },
  // Milestone 3 of Y3, 14 December 2026, signed by the owner
  // (`tools/badges/mainnet.json` has every transaction and object).
  mainnet: {
    packageId: "0xc1fddf77794813a09d7ad7fc4c0f80c13768dadee4804da7a6568538ffd4afaf",
    registryId: "0x52f94691194c99acf53bd3262e43231fbd6da534e21b64dc01521630ebfb784b",
  },
};
