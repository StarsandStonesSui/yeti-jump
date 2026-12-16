/**
 * Minting a badge, from the page's side (amendment 8 §8.8.10 and §8.8.13).
 *
 * **This file knows nothing about the contract.** No package id, no module
 * name, no function name, no argument order and no Walrus address: it asks the
 * server whether this wallet may mint, is handed a call described in data, and
 * replays it. So there is **no branch here for which badge is being minted**,
 * nothing in the built bundle differs between the two, and the secret badge is
 * not named anywhere a player can download (§8.7.1). A test fails the build if
 * it ever is.
 *
 * **Nothing here can break the climb or the page.** Every path is wrapped, and
 * the worst outcome is a line of text under a button.
 *
 * **dApp Kit is loaded only when somebody presses Mint**, exactly as the
 * Connect button loads it only when somebody presses Connect: it is a large
 * dependency and a visitor reading a profile should not download a wallet
 * stack.
 */
import {
  BADGE_DEPLOYMENTS,
  CLOCK_ID,
  type BadgeNetwork,
  type YetiMintArgument,
  type YetiMintCall,
} from "@cosmic-jump/shared";
import type { Api } from "../api.js";
import { networkName, nodeFor, type SuiNetwork, yetiNetwork } from "../network.js";

/**
 * The network the badges live on: the one the server wrote into this page
 * (amendment 8 §8.9.5). Testnet when the page says nothing.
 */
const NETWORK: SuiNetwork = yetiNetwork();

/** Where a player gets Testnet SUI when they have none (§8.8.13). Testnet only. */
export const FAUCET_URL = "https://faucet.sui.io/";

/** Whether the no-gas line can point at a faucet. Mainnet has none. */
export const HAS_FAUCET = NETWORK === "testnet";

/**
 * What the player is told, in plain words and never a verdict.
 *
 * Every one of these is a sentence the page owns, because none of them names
 * a badge: they are about the wallet, the network and the transaction. The
 * words that describe a badge come from the server (§8.7.1).
 */
export const MINT_MESSAGES = {
  working: "Check your wallet…",
  wrongNetwork: `Your wallet is on the wrong network. Switch it to Sui ${networkName(NETWORK)} to mint this badge.`,
  noGas:
    NETWORK === "mainnet"
      ? "This mint needs a little SUI for the network fee, about 0.004 SUI."
      : "This mint needs a little Testnet SUI for the network fee. The faucet gives it away free.",
  cancelled: "That was cancelled. Nothing was minted, and the badge is still yours to mint.",
  failed: "The mint did not go through. Nothing was charged. Try again in a moment.",
  already: "This badge is already in your wallet.",
  pending: "This climb is still being verified. The Mint button appears here once it is.",
  offline: "The server could not be reached. Nothing was minted.",
  noWallet: "No Sui wallet found in this browser.",
  wrongAccount:
    "That wallet account is not the one you signed in with. Switch your wallet to the signed-in account and try again.",
  whichWallet:
    "More than one wallet is installed in this browser. Sign out, then sign in again with the wallet you want to mint with.",
  refused: "This mint did not look right, so your wallet was not asked to sign it. Nothing was minted.",
  done: "Minted. It is in your wallet now.",
} as const;

export type MintOutcome = keyof typeof MINT_MESSAGES;

/** The parts of dApp Kit this module uses, named so nothing here is `any`. */
interface UiWallet {
  name: string;
}
interface Account {
  address: string;
  chains?: readonly string[];
}
interface DAppKit {
  connectWallet(args: { wallet: UiWallet }): Promise<unknown>;
  signAndExecuteTransaction(args: { transaction: unknown; chain?: string }): Promise<{
    $kind?: string;
    Transaction?: { digest: string; status?: { success: boolean; error?: string | null } };
    FailedTransaction?: { digest: string; status?: { success: boolean; error?: string | null } };
  }>;
  stores: {
    $wallets: { get(): readonly UiWallet[] };
    $connection: { get(): { account: Account | null; isConnected: boolean } };
  };
}

let kit: DAppKit | null = null;

/**
 * The name the browser suite hangs a fake wallet on.
 *
 * **It is read in a production build too**, exactly as `main.ts`'s
 * `__cosmicJump` debug handle is, and for the same reason: the acceptance
 * criterion is that the suite passes **against the artefact that will be
 * published**, and a browser in a test suite has no wallet extension. A seam
 * that only existed on the dev server would leave the production build's mint
 * flow untested, which is the one that matters. (It was tried that way first,
 * and the production run failed all eleven tests.)
 *
 * **It discloses nothing and grants nothing.** Anybody who can set a global
 * on this page can already run any script on it; the wallet still signs, the
 * contract still checks the note against a key this page has never seen, and
 * no badge is named here. The worst somebody can do by setting it is lie to
 * themselves about their own screen.
 */
const FAKE_WALLET = "__cosmicJumpWallet";
const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

const loadKit = async (): Promise<DAppKit | null> => {
  if (kit !== null) return kit;
  const fake = (window as unknown as Record<string, DAppKit | undefined>)[FAKE_WALLET];
  // **Only on this machine** (Y3, the wallet-safety review's finding 10). The
  // seam stays in the production build, because decision AJ's production
  // suite drives the real bundle through it, but on any real host it is
  // ignored: nothing a page or an extension puts on `window` can stand in
  // for the player's wallet at cosmicjump.xyz.
  if (fake !== undefined && LOOPBACK.has(location.hostname)) {
    kit = fake;
    return kit;
  }
  try {
    const [{ createDAppKit }, { SuiGrpcClient }] = await Promise.all([
      import("@mysten/dapp-kit-core"),
      import("@mysten/sui/grpc"),
    ]);
    kit = createDAppKit({
      networks: [NETWORK],
      defaultNetwork: NETWORK,
      createClient: (network: string) => new SuiGrpcClient({ network, baseUrl: nodeFor(NETWORK) }),
    }) as unknown as DAppKit;
    return kit;
  } catch {
    return null;
  }
};

/**
 * One argument of the server's call, turned into a transaction input.
 *
 * Four kinds and no more. The typed helpers are the current API - `tx.pure.u64`
 * and friends, never `tx.pure("n")`.
 */
const addArgument = (
  tx: { object(id: string): unknown; pure: { u64(n: bigint): unknown; vector(type: string, value: number[]): unknown } },
  argument: YetiMintArgument,
): unknown => {
  if (argument.kind === "object") return tx.object(argument.value);
  if (argument.kind === "u64") return tx.pure.u64(BigInt(argument.value));
  const bytes = (argument.value.match(/../g) ?? []).map((pair) => Number.parseInt(pair, 16));
  return tx.pure.vector("u8", bytes);
};

/**
 * Builds the transaction the server described, and asks the wallet to sign and
 * execute it.
 *
 * It is one `moveCall` with the arguments the server listed, in the order the
 * server listed them.
 */
const execute = async (kit: DAppKit, call: YetiMintCall, network: SuiNetwork): Promise<MintOutcome> => {
  const { Transaction } = await import("@mysten/sui/transactions");
  const tx = new Transaction();
  const built = tx as unknown as Parameters<typeof addArgument>[0];
  tx.moveCall({
    target: call.target,
    arguments: call.arguments.map((argument) => addArgument(built, argument)) as never[],
  });
  // The chain named, never left to whichever network the wallet is on.
  const result = await kit.signAndExecuteTransaction({ transaction: tx, chain: `sui:${network}` });
  if (result.FailedTransaction !== undefined) {
    return whyItFailed(result.FailedTransaction.status?.error ?? "");
  }
  return "done";
};

/**
 * What a rejected transaction means, in the player's words.
 *
 * The contract's own messages are readable - it uses Move's `#[error]`
 * constants - so "already minted" is recognisable without matching an abort
 * code, which would be a number this file had to keep in step with the Move
 * source.
 */
const whyItFailed = (error: string): MintOutcome => {
  const said = error.toLowerCase();
  if (said.includes("already minted")) return "already";
  if (said.includes("insufficientgas") || said.includes("insufficient gas")) return "noGas";
  return "failed";
};

/** What a thrown error from the wallet means. */
const whyItThrew = (reason: unknown): MintOutcome => {
  const said = String(
    (reason as { message?: unknown } | null)?.message ?? reason ?? "",
  ).toLowerCase();
  if (said.includes("reject") || said.includes("cancel") || said.includes("denied")) {
    return "cancelled";
  }
  if (said.includes("chainnotsupported") || said.includes("chain") || said.includes("network")) {
    return "wrongNetwork";
  }
  if (said.includes("gas") || said.includes("balance") || said.includes("insufficient")) {
    return "noGas";
  }
  return "failed";
};

export interface MintResult {
  outcome: MintOutcome;
  message: string;
}

/**
 * Mints one badge, start to finish.
 *
 * The order matters and is the safe one: ask the server **first**, so a wallet
 * that does not qualify is never asked to open a pop-up it will only have to
 * cancel; then connect; then check the network, because a wallet on Mainnet
 * would otherwise be asked to sign something it cannot.
 */
/** Where the page remembers which wallet the player signed in with. */
export const SIGNED_IN_WALLET_KEY = "cosmic-jump:yeti-wallet";

const HEX_ID = /^0x[0-9a-f]{64}$/;
const NAME = /^[a-z][a-z0-9_]{0,63}$/;

/** `0x6` and `0x000…006` are one object. */
const sameId = (a: string, b: string): boolean => {
  const long = (id: string): string => `0x${id.toLowerCase().replace(/^0x/, "").padStart(64, "0")}`;
  return long(a) === long(b);
};

/**
 * Whether a mint call the server handed over is exactly a badge mint (Y3, the
 * wallet-safety review's finding 3).
 *
 * **The page never forwards a transaction blind.** It must be one call, to
 * this network's badge package, with the registry, a 64-byte signature, an expiry no more than a
 * quarter of an hour away, and the clock. Nothing else is in the transaction
 * - no coin is passed, so it cannot move any - and anything else is refused
 * before the wallet sees it.
 */
export const checkMintCall = (
  call: YetiMintCall,
  slot: string,
  network: BadgeNetwork,
  now: number,
): boolean => {
  const deployed = BADGE_DEPLOYMENTS[network];
  if (deployed === null) return false;
  if (slot !== "climber" && slot !== "summit") return false;
  const [target, module, fn, ...rest] = call.target.split("::");
  if (rest.length > 0 || target === undefined || !HEX_ID.test(target.toLowerCase())) return false;
  if (!sameId(target, deployed.packageId)) return false;
  if (module === undefined || fn === undefined || !NAME.test(module) || !NAME.test(fn)) return false;
  // The first badge's names are public, so they are checked exactly. The
  // other's are not in this file, so for it the package and the arguments'
  // shape are the check - and nothing else in the package takes this shape.
  if (slot === "climber" && (module !== "yeti_climber" || fn !== "mint_yeti_climber")) return false;
  const args = call.arguments;
  if (args.length !== 4) return false;
  const [registry, signature, expiry, clock] = args as [
    YetiMintArgument,
    YetiMintArgument,
    YetiMintArgument,
    YetiMintArgument,
  ];
  if (registry.kind !== "object" || !sameId(registry.value, deployed.registryId)) return false;
  if (signature.kind !== "vector_u8" || !/^[0-9a-f]{128}$/i.test(signature.value)) return false;
  if (expiry.kind !== "u64" || !/^\d{1,16}$/.test(expiry.value)) return false;
  const expires = Number(expiry.value);
  if (expires < now - 60_000 || expires > now + 15 * 60_000) return false;
  if (clock.kind !== "object" || !sameId(clock.value, CLOCK_ID)) return false;
  return true;
};

const sameAddress = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/**
 * Mints one badge for the signed-in wallet.
 *
 * `signedIn` is the address the player signed in with, which is the only
 * wallet the page will ever ask to mint (Y3, finding 3): a wallet extension
 * switched to another account is caught here, not by the contract after the
 * fee is paid.
 */
export const mintBadge = async (api: Api, slot: string, signedIn: string): Promise<MintResult> => {
  const say = (outcome: MintOutcome): MintResult => ({
    outcome,
    message: MINT_MESSAGES[outcome],
  });
  try {
    const note = await api.yetiMintNote(slot);
    if (note === null) return say("offline");
    if (!note.ok) return say("pending");
    if (note.network !== NETWORK || !checkMintCall(note.call, slot, NETWORK, Date.now())) {
      return say("refused");
    }

    const loaded = await loadKit();
    if (loaded === null) return say("noWallet");

    const connection = loaded.stores.$connection.get();
    if (!connection.isConnected || connection.account === null) {
      /**
       * **The wallet the player signed in with**, by name (Y3, finding 3).
       * The first wallet in the list was used before; with two installed
       * that could be one the player never chose.
       */
      const wallets = loaded.stores.$wallets.get();
      if (wallets.length === 0) return say("noWallet");
      const remembered = localStorage.getItem(SIGNED_IN_WALLET_KEY) ?? "";
      const chosen =
        wallets.find((wallet) => wallet.name === remembered) ??
        (wallets.length === 1 ? wallets[0] : undefined);
      if (chosen === undefined) return say("whichWallet");
      await loaded.connectWallet({ wallet: chosen });
    }

    /**
     * The network, before anything is signed (§8.8.13).
     *
     * A wallet's account lists the chains it can sign for. A wallet on
     * Mainnet would otherwise be handed a Testnet transaction and refuse it
     * with a message nobody can act on; this one names the network to switch
     * to, because "wrong network" is not an instruction.
     */
    const account = loaded.stores.$connection.get().account;
    if (account === null || account === undefined || !sameAddress(account.address, signedIn)) {
      return say("wrongAccount");
    }
    const chains = account?.chains ?? [];
    if (chains.length > 0 && !chains.includes(`sui:${note.network}`)) {
      return say("wrongNetwork");
    }

    return say(await execute(loaded, note.call, NETWORK));
  } catch (reason) {
    return say(whyItThrew(reason));
  }
};
