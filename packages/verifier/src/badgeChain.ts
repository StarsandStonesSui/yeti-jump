/**
 * Where the badge contract is, and what to call on it (amendment 8 §8.8.10).
 *
 * **This file names the Summit badge's module, function and type, and that is
 * allowed here**: it is in the verifier, like `badges.ts`, and the verifier is
 * not served to anybody. What must never carry these names is the client's
 * source or its build, and `packages/verifier/test/profile.test.ts` fails the
 * build if any of them turns up there.
 *
 * **The client is handed a transaction, not a contract** (§8.8.10). It never
 * learns a package id, a module name, a function name or an argument order:
 * the note route answers with a call described in data and the page replays
 * it. So there is no branch in the bundle for which badge is being minted, and
 * nothing in it differs between them.
 *
 * The Testnet ids below are the ones milestone 3 published, recorded in
 * `docs/phase4-build-brief.md` and in `tools/badges/testnet.json`. They are
 * defaults rather than required settings, because they are public values that
 * change once per network and a deployment that had to set four environment
 * variables correctly is a deployment that will one day set three.
 */
import { BADGE_DEPLOYMENTS, type BadgeDeployment, CLOCK_ID } from "@cosmic-jump/shared";
import { setting } from "./config.js";

/** One badge type, as the chain names it. */
export interface BadgeSlotChain {
  readonly module: string;
  readonly mint: string;
  readonly type: string;
}

export interface BadgeChain {
  /** `testnet`. Y3 moves it, and nothing else about this file changes. */
  readonly network: string;
  readonly rpcUrl: string;
  readonly packageId: string;
  /**
   * The shared `BadgeRegistry`.
   *
   * It is also **the eligibility note's domain separator**: the contract holds
   * its own id and rebuilds the signed message with it, so a note signed here
   * is good against exactly one package on exactly one network (§8.8.6).
   */
  readonly registryId: string;
  /** The shared `Clock`, which the contract checks a note's expiry against. */
  readonly clockId: string;
  readonly slots: { readonly climber: BadgeSlotChain; readonly summit: BadgeSlotChain };
}

/** The two mint functions. Server-side only: see `@cosmic-jump/shared`'s badges. */
const BADGE_MINTS = {
  climber: { module: "yeti_climber", mint: "mint_yeti_climber", type: "YetiClimber" },
  summit: { module: "summit_yeti", mint: "mint_summit_yeti", type: "SummitYeti" },
} as const;

/** What milestone 3 published on Sui Testnet, 27 November 2026. */
export const TESTNET_BADGES: BadgeChain = {
  network: "testnet",
  rpcUrl: "https://fullnode.testnet.sui.io:443",
  // The ids live in `@cosmic-jump/shared` so the page can check every mint
  // call against the same ones (Y3, the wallet-safety review's finding 3).
  packageId: (BADGE_DEPLOYMENTS.testnet as BadgeDeployment).packageId,
  registryId: (BADGE_DEPLOYMENTS.testnet as BadgeDeployment).registryId,
  clockId: CLOCK_ID,
  slots: BADGE_MINTS,
};

/**
 * What the owner published on Sui Mainnet (amendment 8 §8.9.2).
 *
 * **Null until the owner has signed the launch**, in Y3's milestone 3. The ids
 * are copied in from `tools/badges/mainnet.json` then, and checked on the
 * chain. Until they are here a server set to `mainnet` offers no mint and
 * reads no cabinet - it never falls back to the Testnet contract.
 */
export const MAINNET_BADGES: BadgeChain | null =
  BADGE_DEPLOYMENTS.mainnet === null
    ? null
    : {
        network: "mainnet",
        rpcUrl: "https://fullnode.mainnet.sui.io:443",
        packageId: BADGE_DEPLOYMENTS.mainnet.packageId,
        registryId: BADGE_DEPLOYMENTS.mainnet.registryId,
        clockId: CLOCK_ID,
        slots: BADGE_MINTS,
      };

/** The public node for a network, over gRPC. Never JSON-RPC (CLAUDE.md). */
export const publicNode = (network: string): string => `https://fullnode.${network}.sui.io:443`;

/**
 * The deployment this process talks to.
 *
 * Every part is overridable, so that Y3 is a setting rather than a release and
 * so that a test can point at nothing. `COSMIC_JUMP_BADGE_PACKAGE=off` turns
 * the badge routes off altogether, which is what a development run and the
 * browser suite's fake want: no cabinet read, no note signed, no Mint button.
 */
export const badgeChainFrom = (
  env: NodeJS.ProcessEnv,
  /** `COSMIC_JUMP_YETI_NETWORK` (§8.9.5). Testnet unless somebody said otherwise. */
  yetiNetwork: "testnet" | "mainnet" = "testnet",
  /** Injected by tests; the real one is `MAINNET_BADGES`. */
  mainnet: BadgeChain | null = MAINNET_BADGES,
): BadgeChain | null => {
  /**
   * **On Mainnet, only the recorded contract** (Y3). The package, registry and
   * network overrides below exist for a local chain in the tests; on Mainnet
   * a stray one left in the host's settings could point real wallets at
   * another contract, so they are not read. Only `off` is.
   */
  if (yetiNetwork === "mainnet") {
    if ((setting(env, "BADGE_PACKAGE") ?? "").trim() === "off" || mainnet === null) return null;
    const rpcUrl = (setting(env, "YETI_RPC_URL") ?? mainnet.rpcUrl).trim();
    return { ...mainnet, network: "mainnet", rpcUrl };
  }
  const deployed = TESTNET_BADGES;
  const packageId = (setting(env, "BADGE_PACKAGE") ?? deployed?.packageId ?? "").trim();
  if (packageId === "" || packageId === "off") return null;
  const registryId = (setting(env, "BADGE_REGISTRY") ?? deployed?.registryId ?? "").trim();
  if (registryId === "") return null;
  // BADGE_NETWORK is kept for the tests that point at a local chain.
  const network = (setting(env, "BADGE_NETWORK") ?? yetiNetwork).trim();
  return {
    network,
    rpcUrl: (
      setting(env, "BADGE_RPC_URL") ??
      setting(env, "YETI_RPC_URL") ??
      deployed?.rpcUrl ??
      publicNode(network)
    ).trim(),
    packageId,
    registryId,
    clockId: TESTNET_BADGES.clockId,
    slots: TESTNET_BADGES.slots,
  };
};

/**
 * One argument of the mint call, as the client is told about it.
 *
 * Four kinds and no more, because the client is a renderer here too: it turns
 * this list into one `moveCall` and knows nothing about what the arguments
 * mean.
 */
export type CallArgument =
  | { kind: "object"; value: string }
  | { kind: "vector_u8"; value: string }
  | { kind: "u64"; value: string };

export interface MintCall {
  /** `0x…::module::function`. */
  target: string;
  arguments: CallArgument[];
}

/**
 * The whole transaction, described in data (§8.8.10).
 *
 * The argument order is the Move function's: the registry, the signature, the
 * expiry, the clock. It is written here once rather than in the client,
 * because a client that knew the order would be a client that had to be
 * changed when the contract was.
 */
export const mintCall = (
  chain: BadgeChain,
  slot: "climber" | "summit",
  signature: string,
  expiresAt: number,
): MintCall => ({
  target: `${chain.packageId}::${chain.slots[slot].module}::${chain.slots[slot].mint}`,
  arguments: [
    { kind: "object", value: chain.registryId },
    { kind: "vector_u8", value: signature },
    { kind: "u64", value: String(expiresAt) },
    { kind: "object", value: chain.clockId },
  ],
});
