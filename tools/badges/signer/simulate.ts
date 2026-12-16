/**
 * Dry runs, the one way the page and `dryrun.ts` both make them.
 *
 * **With the sender's own coins as gas**: a simulation with no real gas coin
 * is run against a mocked one and reports the whole budget as computation
 * (decision W). The budget the wallet is then shown is what the dry run used
 * and a fifth more.
 */
import type { SuiGrpcClient } from "@mysten/sui/grpc";
import type { Transaction } from "@mysten/sui/transactions";

export interface DryRun {
  ok: boolean;
  error: string | null;
  cost: { computation: bigint; storage: bigint; rebate: bigint; net: bigint };
  balances: { coinType: string; amount: bigint }[];
  created: { id: string; type: string; owner: string }[];
}

const ownerOf = (owner: unknown): string => {
  const given = owner as { $kind?: string; AddressOwner?: string } | null;
  if (given?.$kind === "AddressOwner") return given.AddressOwner ?? "";
  if (given?.$kind === "Shared") return "shared";
  if (given?.$kind === "Immutable") return "immutable";
  if (given?.$kind === "ObjectOwner") return "inside another object";
  return given?.$kind ?? "the network";
};

export type Outcome = {
  digest: string;
  status: { success: boolean; error: unknown };
  effects: {
    gasUsed: { computationCost: string; storageCost: string; storageRebate: string };
    changedObjects: { objectId: string; idOperation: string; outputOwner: unknown; outputState?: string }[];
  } | null;
  objectTypes?: Record<string, string>;
  balanceChanges?: { coinType: string; address: string; amount: string }[];
};


export const simulator = (client: SuiGrpcClient, owner: () => string) => {
  const readOutcome = (outcome: Outcome): DryRun => {
  const gas = outcome.effects?.gasUsed;
  const computation = BigInt(gas?.computationCost ?? 0);
  const storage = BigInt(gas?.storageCost ?? 0);
  const rebate = BigInt(gas?.storageRebate ?? 0);
  const error = outcome.status.error as { message?: string } | string | null;
  return {
    ok: outcome.status.success,
    error: error === null || error === undefined ? null : typeof error === "string" ? error : (error.message ?? JSON.stringify(error)),
    cost: { computation, storage, rebate, net: computation + storage - rebate },
    balances: (outcome.balanceChanges ?? [])
      .filter((change) => change.address.toLowerCase() === owner().toLowerCase())
      .map((change) => ({ coinType: change.coinType, amount: BigInt(change.amount) })),
    created: (outcome.effects?.changedObjects ?? [])
      .filter((object) => object.idOperation === "Created")
      .map((object) => ({
        id: object.objectId,
        type: object.outputState === "PackageWrite" ? "package" : (outcome.objectTypes?.[object.objectId] ?? "?"),
        owner: object.outputState === "PackageWrite" ? "immutable" : ownerOf(object.outputOwner),
      })),
  };
};

/**
 * The owner's SUI coins, biggest first, as gas: Sui joins them to pay, as a
 * wallet does. **A dry run with no real gas coin reports nonsense** (decision
 * W), so the page never runs one without.
 */
const gasCoins = async () => {
  const coins = await client.core.listCoins({ owner: owner(), coinType: "0x2::sui::SUI", limit: 50 });
  const sorted = [...coins.objects].sort((a, b) => Number(BigInt(b.balance) - BigInt(a.balance)));
  if (sorted.length === 0) throw new Error("This address holds no SUI coin to pay the network fee.");
  return { coins: sorted, total: sorted.reduce((sum, coin) => sum + BigInt(coin.balance), 0n) };
};

/** Dry-runs a transaction exactly as it would be sent, and returns its bytes. */
const prepare = async (tx: Transaction): Promise<{ bytes: Uint8Array; dry: DryRun }> => {
  const { coins, total } = await gasCoins();
  tx.setSender(owner());
  tx.setGasPayment(coins.map((coin) => ({ objectId: coin.objectId, version: coin.version, digest: coin.digest })));
  // The dry run's ceiling: most of what the coins hold (the node wants a
  // margin above the budget itself), and never above 2 SUI.
  const ceiling = (total * 95n) / 100n < 2_000_000_000n ? (total * 95n) / 100n : 2_000_000_000n;
  tx.setGasBudget(Number(ceiling));
  const simulated = await client.simulateTransaction({
    transaction: tx,
    include: { effects: true, objectTypes: true, balanceChanges: true },
  });
  const dry = readOutcome((simulated.Transaction ?? simulated.FailedTransaction) as unknown as Outcome);
  // The budget the wallet sees: what the dry run used, and a fifth more.
  const used = dry.cost.computation + dry.cost.storage;
  const wanted = (used * 12n) / 10n + 2_000_000n;
  tx.setGasBudget(Number(wanted < ceiling ? wanted : ceiling));
  const bytes = await tx.build({ client });
  return { bytes, dry };
};


  return { readOutcome, prepare };
};
