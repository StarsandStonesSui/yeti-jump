/**
 * Names for wallets (amendment 8.3).
 *
 * A wallet address is not a name. `0x1234…cdef` on a leaderboard is a row
 * nobody can recognise, including the person who climbed it, so the Yeti board
 * shows each wallet's **default SuiNS name** where it has one and its
 * shortened address where it does not.
 *
 * This module is the seam. The resolver is injected wherever a board or a
 * profile is built, so that:
 *
 * - every unit test runs against a resolver that touches no network. A test
 *   whose board depended on a public endpoint would be a test that fails when
 *   somebody else's node is down;
 * - the one place that talks to a chain is one place;
 * - a name is **display only**. Nothing is keyed on it, nothing is looked up
 *   by it, and no eligibility, ranking or ownership is decided by it. Two
 *   wallets claiming similar names changes what a reader sees and nothing
 *   else, which is why a profile shows the full address as well.
 *
 * The real resolver, which reads Mainnet and caches, is milestone 3's.
 */

/** One wallet's display name, and whether it is a real name or a fallback. */
export interface WalletName {
  /** What to show: the SuiNS name, or the shortened address. */
  name: string;
  /** True only when `name` is a SuiNS name the address actually holds. */
  named: boolean;
}

export interface Names {
  /**
   * Names for a set of addresses, in one call.
   *
   * A set rather than one, because a board asks about twenty rows at once and
   * twenty separate lookups would be twenty round trips. Every address asked
   * about is in the answer: an address with no name, or one whose lookup
   * failed, comes back as its shortened self, because a board row must render
   * whatever the network did.
   */
  namesFor(addresses: readonly string[]): Promise<Map<string, WalletName>>;
}

import { shortAddress } from "@cosmic-jump/shared";

/**
 * The resolver that looks nothing up: every address is its shortened self.
 *
 * Used by every unit test, and by a server built without a chain to read -
 * which is a development run and a server whose SuiNS lookup is switched off.
 * A board of shortened addresses is a working board, which is the point: a
 * name is decoration and the game must not need one.
 */
export const addressesOnly: Names = {
  namesFor: (addresses) =>
    Promise.resolve(
      new Map(addresses.map((address) => [address, { name: shortAddress(address), named: false }])),
    ),
};

/* ------------------------------------ the real resolver (amendment 8.3) */

/**
 * How long a cached name is trusted: a day (amendment 8.3).
 *
 * A board is read far more often than a name changes, and an uncached board
 * would make one chain call per row per viewer - slow, and rude to a public
 * endpoint. A day is the owner's stated requirement ("a name change shows up
 * within a day") and it is also the honest number: a name change is rare and
 * nobody is harmed by seeing yesterday's.
 */
export const NAME_CACHE_MS = 24 * 60 * 60 * 1000;

/**
 * Where names are remembered between lookups.
 *
 * The `Store`'s two cache methods, named as an interface so that a test can
 * hand in a cache it can see into without a database, and so that this module
 * depends on the two calls it makes rather than on the whole store.
 */
export interface NameCache {
  cachedNames(addresses: readonly string[]): Map<string, { name: string; fetchedAt: number }>;
  cacheName(address: string, name: string, at: number): void;
}

/**
 * One reverse lookup, and the three answers it can give.
 *
 * - a name: that address's default SuiNS name;
 * - `null`: the lookup **answered**, and this address has no default name;
 * - a rejected promise: the lookup **failed** - no network, a node that is
 *   down, a transport error. The difference between the last two is the whole
 *   of why a failure writes nothing to the cache.
 */
export type NameLookup = (address: string) => Promise<string | null>;

/**
 * A name that is safe to put on a page.
 *
 * A SuiNS name is a domain name and the registry will not issue anything
 * outside this shape, but it arrives over the network from a system this
 * repository does not own, and it is rendered next to a link to a wallet's
 * profile. Anything that is not a plain name is treated as no name at all,
 * which costs that row its decoration and nothing else. (The page sets it as
 * text rather than as markup as well; this is the belt to that's braces.)
 */
const PLAIN_NAME = /^[a-z0-9][a-z0-9-]{0,62}(\.[a-z0-9][a-z0-9-]{0,62})*$/;

const usableName = (name: string | null): string => {
  if (name === null) return "";
  const trimmed = name.trim().toLowerCase();
  return trimmed !== "" && trimmed.length <= 255 && PLAIN_NAME.test(trimmed) ? trimmed : "";
};

/**
 * The resolver the server runs: each address's default SuiNS name, read from
 * Mainnet read-only and cached for a day (amendment 8.3).
 *
 * **Reading Mainnet while the game is on Testnet** is Y1's one chain call and
 * its one exception to ground rule 4, and it is narrow: an address is the
 * same on every network, the names people actually own are registered on
 * Mainnet, and a default name is a public record. Reading one sends nothing
 * and spends nothing. **No transaction is ever sent to any network by any
 * part of this.**
 *
 * **A failure is never cached, and never shows as "no name".** A lookup that
 * answered "this address has no name" is cached as an empty name, because
 * that is a fact. A lookup that failed falls back to the shortened address
 * for this one render and leaves the cache alone, so the name appears as soon
 * as the network comes back rather than a day later.
 */
export class SuiNames implements Names {
  constructor(
    private readonly cache: NameCache,
    private readonly lookup: NameLookup,
    private readonly now: () => number = Date.now,
  ) {}

  async namesFor(addresses: readonly string[]): Promise<Map<string, WalletName>> {
    const wanted = [...new Set(addresses.filter((address) => address !== ""))];
    const out = new Map<string, WalletName>();
    if (wanted.length === 0) return out;

    const at = this.now();
    const held = this.cache.cachedNames(wanted);
    const stale: string[] = [];
    for (const address of wanted) {
      const row = held.get(address);
      if (row !== undefined && at - row.fetchedAt < NAME_CACHE_MS) {
        out.set(address, named(address, row.name));
      } else {
        stale.push(address);
      }
    }
    if (stale.length === 0) return out;

    /**
     * The misses, together. A board has twenty rows at most and its names are
     * then good for a day, so twenty lookups at once is the cheapest thing
     * this does all day; `allSettled` because one address failing must not
     * cost the other nineteen their names.
     */
    const results = await Promise.allSettled(stale.map((address) => this.lookup(address)));
    const wrote = this.now();
    for (const [index, result] of results.entries()) {
      const address = stale[index] as string;
      if (result.status !== "fulfilled") {
        // A failure: the shortened address for this render, and nothing
        // written - not even the stale row's name, which this render has
        // deliberately stopped trusting.
        out.set(address, { name: shortAddress(address), named: false });
        continue;
      }
      const name = usableName(result.value);
      this.cache.cacheName(address, name, wrote);
      out.set(address, named(address, name));
    }
    return out;
  }
}

/** A cached or freshly read name, as a row will show it. */
const named = (address: string, name: string): WalletName =>
  name === ""
    ? { name: shortAddress(address), named: false }
    : { name, named: true };

/**
 * A lookup that reads Mainnet over gRPC, built once and reused.
 *
 * The client is created on the first lookup rather than at start-up, and the
 * SDK is imported dynamically, exactly as the signature check in `wallet.ts`
 * does it: a server that never shows a board never loads a chain client, and
 * a server whose SuiNS lookup is switched off never imports one at all.
 *
 * **Read-only, and never a transaction.** `defaultNameServiceName` is a read
 * of a public record, and nothing here holds a key.
 */
export const mainnetNameLookup = (
  baseUrl = "https://fullnode.mainnet.sui.io:443",
): NameLookup => {
  let client: { defaultNameServiceName(args: { address: string }): Promise<{ data: { name: string | null } }> } | null =
    null;
  return async (address) => {
    if (client === null) {
      const { SuiGrpcClient } = await import("@mysten/sui/grpc");
      // Mainnet, always, including while the game itself is on Testnet: the
      // Testnet registry is a different registry with different owners, so
      // reading it would show the wrong name or none for nearly everybody.
      client = new SuiGrpcClient({ network: "mainnet", baseUrl }) as unknown as typeof client;
    }
    const answer = await (
      client as NonNullable<typeof client>
    ).defaultNameServiceName({ address });
    return answer.data.name ?? null;
  };
};

/** The resolver a real server runs: the Mainnet lookup over the store's cache. */
export const suiNames = (cache: NameCache, options: { baseUrl?: string } = {}): Names =>
  new SuiNames(cache, mainnetNameLookup(options.baseUrl));
