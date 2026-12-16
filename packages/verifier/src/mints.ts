/**
 * Which badges a wallet owns, read from the chain (amendment 8 §8.8.10).
 *
 * **The cabinet shows what the wallet OWNS, not what the server thinks it
 * should own.** That is the point of reading it: the server's opinion is about
 * eligibility, the chain's answer is about fact, and the two can differ - a
 * wallet that qualifies and has not minted, a wallet that minted from another
 * device a second ago.
 *
 * This module is the seam, built exactly like `names.ts`'s: the reader is
 * injected, every unit test gets one that touches no network, and the one
 * place that talks to a chain is one place.
 *
 * **It is a read.** No transaction is sent anywhere by any part of this, and
 * nothing here holds a key.
 */
import type { BadgeChain } from "./badgeChain.js";

/** What a wallet holds. */
export interface Mints {
  climber: boolean;
  summit: boolean;
}

export const NO_MINTS: Mints = { climber: false, summit: false };

export interface MintReader {
  /**
   * What this wallet owns, or **null for "this server could not tell"**.
   *
   * The difference matters and is the same one §8.3 makes about names: a
   * lookup that answered "none" is a fact worth caching, and a lookup that
   * failed is not. A caller handed null behaves as Y1 did rather than
   * inventing an answer, so a node being down never turns a minted badge into
   * an unminted one on somebody's profile.
   */
  mintsFor(address: string): Promise<Mints | null>;
}

/**
 * The reader that reads nothing: every wallet owns nothing.
 *
 * Used by every unit test, and by a server with no badge deployment
 * configured - a development run, and the browser suite's fake. Such a server
 * shows the cabinet Y1 showed, which is a working cabinet.
 */
export const noMints: MintReader = {
  mintsFor: () => Promise.resolve(NO_MINTS),
};

/** A reader that always fails, for the tests that need the null path. */
export const unreachableChain: MintReader = {
  mintsFor: () => Promise.resolve(null),
};

/**
 * How long a cached answer is trusted: five minutes.
 *
 * Short, because a player who has just minted wants to see it, and the mint
 * flow asks for a fresh read anyway (§8.8.10). Long enough that a profile
 * being opened by twenty people is not twenty chain calls.
 */
export const MINT_CACHE_MS = 5 * 60 * 1000;

/** The two methods this module needs from the store, named so a test can fake them. */
export interface MintCache {
  cachedMints(address: string): { climber: boolean; summit: boolean; fetchedAt: number } | null;
  cacheMints(address: string, mints: Mints, at: number): void;
}

/** One lookup against a chain, or a rejected promise when it could not be done. */
export type MintLookup = (address: string) => Promise<Mints>;

/**
 * A cache over a lookup.
 *
 * `fresh` skips the cache, and the route that uses it needs the wallet's own
 * session - so a stranger cannot make this server hammer a public node.
 */
export class CachedMints implements MintReader {
  constructor(
    private readonly cache: MintCache,
    private readonly lookup: MintLookup,
    private readonly now: () => number = Date.now,
  ) {}

  async mintsFor(address: string, fresh = false): Promise<Mints | null> {
    if (address === "") return NO_MINTS;
    const at = this.now();
    const held = this.cache.cachedMints(address);
    if (!fresh && held !== null && at - held.fetchedAt < MINT_CACHE_MS) {
      return { climber: held.climber, summit: held.summit };
    }
    try {
      const read = await this.lookup(address);
      this.cache.cacheMints(address, read, this.now());
      return read;
    } catch {
      // A failure writes nothing - not even over the stale row, which this
      // read has deliberately stopped trusting. A cached answer is better
      // than a wrong one, and null is better than both when there is none.
      return held === null ? null : { climber: held.climber, summit: held.summit };
    }
  }
}

/**
 * The real lookup: which of the two badge types this address owns, over gRPC.
 *
 * The client is built on the first lookup rather than at start-up and the SDK
 * is imported dynamically, exactly as `names.ts` and `wallet.ts` do it: a
 * server that never shows a cabinet never loads a chain client.
 *
 * `listOwnedObjects` filtered to one fully-qualified type, which is the
 * current API (`client.core.listOwnedObjects`, not the removed
 * `getOwnedObjects`). One call per type, both at once.
 */
export const chainMintLookup = (chain: BadgeChain): MintLookup => {
  let client: {
    core: {
      listOwnedObjects(input: {
        owner: string;
        type: string;
        limit?: number;
      }): Promise<{ objects: unknown[] }>;
    };
  } | null = null;
  return async (address) => {
    if (client === null) {
      const { SuiGrpcClient } = await import("@mysten/sui/grpc");
      client = new SuiGrpcClient({
        network: chain.network as "testnet" | "mainnet",
        baseUrl: chain.rpcUrl,
      }) as unknown as typeof client;
    }
    const held = client as NonNullable<typeof client>;
    const owns = async (type: string): Promise<boolean> => {
      const page = await held.core.listOwnedObjects({ owner: address, type, limit: 1 });
      return page.objects.length > 0;
    };
    const [climber, summit] = await Promise.all([
      owns(`${chain.packageId}::${chain.slots.climber.module}::${chain.slots.climber.type}`),
      owns(`${chain.packageId}::${chain.slots.summit.module}::${chain.slots.summit.type}`),
    ]);
    return { climber, summit };
  };
};

/** The reader a real server runs. */
export const chainMints = (cache: MintCache, chain: BadgeChain): CachedMints =>
  new CachedMints(cache, chainMintLookup(chain));
