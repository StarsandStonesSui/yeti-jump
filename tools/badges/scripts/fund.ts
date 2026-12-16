/**
 * Funds Y2's two Testnet addresses from the public faucet (Y2 ground rule 4).
 *
 *   pnpm badges:fund
 *
 * **Testnet SUI from the faucet, and nothing bought.** Ground rule 4 allows
 * exactly this and nothing more: no Mainnet, no account made anywhere, no
 * money spent. It asks once per address and only when the address is short,
 * because the faucet is a public good.
 *
 * **It also makes each address one `Coin` object.** Testnet's faucet now pays
 * into an address's **balance** rather than handing it a coin: the SUI is
 * there and `sui client balance` says "No coins found", which is confusing and
 * also matters, because a transaction built **offline** has to name a specific
 * coin as its gas payment (see `runOffline`, and why a refused mint needs it).
 * So one transaction per address draws a coin out of the address balance and
 * keeps it.
 */
import { SuiGrpcClient } from "@mysten/sui/grpc";
import { getFaucetHost, requestSuiFromFaucetV3 } from "@mysten/sui/faucet";
import { Transaction } from "@mysten/sui/transactions";
import { mist, run } from "../src/deploy.js";
import { keypairFrom } from "../src/keys.js";

const BASE_URL = "https://fullnode.testnet.sui.io:443";

/** Ask the faucet only below this. One faucet grant is 1 SUI. */
const ENOUGH = 900_000_000n;
/**
 * How much to hold as a `Coin` object rather than as an address balance.
 *
 * Generous, because a gas budget cannot exceed the coin that pays it and the
 * Testnet publish needs most of a SUI: a 0.3 SUI coin made the publish's dry
 * run fail with `InsufficientGas` while the address held plenty. Whatever is
 * not needed is not spent - the budget is a ceiling, not a price.
 */
const AS_A_COIN = 1_500_000_000n;
/** Leave this much in the address balance, so a top-up can always pay its own gas. */
const KEEP_IN_BALANCE = 50_000_000n;

const client = new SuiGrpcClient({ network: "testnet", baseUrl: BASE_URL });

const totals = async (
  owner: string,
): Promise<{ total: bigint; inCoins: bigint; coins: number }> => {
  const { balance } = await client.core.getBalance({ owner, coinType: "0x2::sui::SUI" });
  const coins = await client.core.listCoins({ owner, coinType: "0x2::sui::SUI", limit: 10 });
  return {
    total: BigInt(balance.balance),
    inCoins: BigInt(balance.coinBalance ?? 0),
    coins: coins.objects.length,
  };
};

const fund = async (which: "publisher" | "test"): Promise<void> => {
  const { keypair, address } = keypairFrom(which);
  let held = await totals(address);
  console.log(`${which} ${address}`);
  console.log(`  holds ${mist(held.total)}, ${held.coins} coin object(s)`);

  if (held.total < ENOUGH) {
    console.log("  asking the Testnet faucet…");
    const answer = await requestSuiFromFaucetV3({
      host: getFaucetHost("testnet"),
      recipient: address,
    });
    console.log(`  faucet: ${answer.status}`);
    // The faucet's deposit is indexed a moment after it lands.
    await new Promise((resolve) => setTimeout(resolve, 5000));
    held = await totals(address);
    console.log(`  now holds ${mist(held.total)}`);
  }

  /**
   * One coin, not several.
   *
   * A gas budget cannot be larger than the single coin paying it, so two coins
   * of half the money are worth half as much as one coin of all of it. The
   * Testnet publish needs most of a SUI in one place.
   */
  if (held.coins > 1) {
    console.log(`  merging ${held.coins} coins into one…`);
    const all = await client.core.listCoins({ owner: address, coinType: "0x2::sui::SUI", limit: 20 });
    const [first, ...rest] = all.objects;
    if (first !== undefined && rest.length > 0) {
      const tx = new Transaction();
      tx.mergeCoins(
        tx.objectRef({ objectId: first.objectId, version: first.version, digest: first.digest }),
        rest.map((coin) =>
          tx.objectRef({ objectId: coin.objectId, version: coin.version, digest: coin.digest }),
        ),
      );
      const merged = await run(client, tx, keypair);
      console.log(merged.success ? `  done, ${merged.digest}` : `  FAILED: ${merged.error ?? ""}`);
      held = await totals(address);
    }
  }

  const inBalance = held.total - held.inCoins;
  const wanted = held.total < AS_A_COIN ? held.total - KEEP_IN_BALANCE : AS_A_COIN;
  const short = wanted - held.inCoins;
  if (short > 0n && inBalance > short) {
    console.log(`  moving ${mist(short)} out of the address balance and into a coin…`);
    const tx = new Transaction();
    // `useGasCoin: false` takes it from the address balance rather than
    // splitting the gas coin, which may be the coin being topped up.
    tx.transferObjects([tx.coin({ balance: short, useGasCoin: false })], address);
    const result = await run(client, tx, keypair);
    console.log(
      result.success ? `  done, ${result.digest}` : `  FAILED: ${result.error ?? "no reason given"}`,
    );
    held = await totals(address);
    console.log(
      `  now ${held.coins} coin object(s) holding ${mist(held.inCoins)}, ${mist(held.total)} in all`,
    );
  }
};

await fund("publisher");
await fund("test");
