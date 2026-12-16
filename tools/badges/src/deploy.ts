/**
 * Publishing the badge package, and the one transaction that follows it
 * (amendment 8 §8.8.5, §8.8.9, and amendment 7 §7.7.1).
 *
 * **Two transactions, not one, and that is forced.** The publish's `init`
 * claims the `Publisher` and shares the `BadgeRegistry`; a programmable
 * transaction cannot use objects its own `init` created, so the key and the
 * two Displays go in a second transaction. The registry therefore starts with
 * **no accepted keys**, which means it starts refusing every mint - there is
 * no window in which the contract would take a note nobody meant it to.
 *
 * **The upgrade capability is restricted in the publishing transaction
 * itself**, so there is no window in which an unrestricted one exists
 * (amendment 7 §7.7.1). `only_additive_upgrades` is the owner's instruction;
 * what it costs is written down in §8.8.5 and in DECISIONS.md.
 *
 * Everything here runs from a script, never from the server. **The server
 * holds no capability**: it signs notes and nothing else.
 */
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import type { Signer } from "@mysten/sui/cryptography";
import type { SuiGrpcClient } from "@mysten/sui/grpc";
import { Transaction } from "@mysten/sui/transactions";
import { ROOT } from "./keys.js";

/** Where the Move package is. */
export const PACKAGE_PATH = join(ROOT, "packages/badges");

/** The shared `DisplayRegistry` (Display V2). */
export const DISPLAY_REGISTRY = "0xd";
/** The shared `Clock`. */
export const CLOCK = "0x6";

export const PROJECT_URL = "https://cosmicjump.xyz/yeti";

/** The Move module and function each badge slot lives behind. */
export const SLOTS = {
  climber: { module: "yeti_climber", mint: "mint_yeti_climber", type: "YetiClimber" },
  summit: { module: "summit_yeti", mint: "mint_summit_yeti", type: "SummitYeti" },
} as const;

export type Slot = keyof typeof SLOTS;

export interface Built {
  modules: string[];
  dependencies: string[];
}

/**
 * Compiles the package and hands back its bytecode.
 *
 * `sui move build --dump-bytecode-as-base64` excludes `tests/` and every
 * `#[test_only]` item, so the published package is three modules and holds
 * neither the test vectors nor `new_for_testing`.
 */
export const buildPackage = (): Built => {
  const out = execFileSync("sui", ["move", "build", "--path", PACKAGE_PATH, "--dump-bytecode-as-base64"], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  const parsed = JSON.parse(out) as Built & { digest: number[] };
  if (parsed.modules.length !== 3) {
    throw new Error(
      `expected three modules (registry, yeti_climber, summit_yeti), got ${parsed.modules.length}. ` +
        `A fourth module in the published package is something to look at before publishing it.`,
    );
  }
  return { modules: parsed.modules, dependencies: parsed.dependencies };
};

/** What one transaction cost, in MIST. */
export interface Cost {
  computation: bigint;
  storage: bigint;
  rebate: bigint;
  /** computation + storage - rebate, which is what the sender actually paid. */
  net: bigint;
}

export const zeroCost = (): Cost => ({ computation: 0n, storage: 0n, rebate: 0n, net: 0n });

export interface Executed {
  digest: string;
  success: boolean;
  error: string | null;
  cost: Cost;
  /** Every object the transaction created, with its type where known. */
  created: { id: string; type: string | null; owner: string }[];
}

type AnyClient = SuiGrpcClient;

const costOf = (gasUsed: {
  computationCost: string;
  storageCost: string;
  storageRebate: string;
}): Cost => {
  const computation = BigInt(gasUsed.computationCost);
  const storage = BigInt(gasUsed.storageCost);
  const rebate = BigInt(gasUsed.storageRebate);
  return { computation, storage, rebate, net: computation + storage - rebate };
};

/**
 * Why a transaction failed, in one line.
 *
 * The SDK's `ExecutionStatus.error` is an object, not a string, and its
 * `message` is the readable part - including the clever-error text a Move
 * `#[error]` constant carries, which is what makes a refusal legible
 * ("This wallet has already minted this badge") rather than an abort code.
 */
const whyFailed = (error: unknown): string | null => {
  if (error === null || error === undefined) return null;
  if (typeof error === "string") return error;
  const message = (error as { message?: unknown }).message;
  return typeof message === "string" ? message : JSON.stringify(error);
};

const ownerOf = (owner: unknown): string => {
  if (owner === null || typeof owner !== "object") return "none";
  const kind = (owner as { $kind?: string }).$kind;
  if (kind === "AddressOwner") return String((owner as { AddressOwner?: string }).AddressOwner ?? "address");
  if (kind === "ObjectOwner") return String((owner as { ObjectOwner?: string }).ObjectOwner ?? "object");
  if (kind === "Shared" || kind === "ConsensusAddress") return "shared";
  if (kind === "Immutable") return "immutable";
  return kind ?? "unknown";
};

/**
 * Executes one transaction and reports what it cost, whether it succeeded, and
 * what it created.
 *
 * **A rejected mint is not a thrown error here.** The SDK returns a
 * discriminated union rather than throwing, and a transaction that executed
 * and aborted on-chain is exactly what the "a second mint is refused" proof
 * needs to be able to look at - including the gas it still cost, which is a
 * line in the cost table (§8.8.15).
 */
export const run = async (
  client: AnyClient,
  transaction: Transaction,
  signer: Signer,
  /** An explicit gas budget in MIST, where the caller would rather set one. */
  gasBudget?: number,
): Promise<Executed> => {
  if (gasBudget !== undefined) transaction.setGasBudget(gasBudget);
  const result = await client.signAndExecuteTransaction({
    transaction,
    signer,
    include: { effects: true, objectTypes: true },
  });
  return readExecuted(client, result);
};

/** The one place a transaction's outcome is read, whichever route sent it. */
const readExecuted = async (
  client: AnyClient,
  result: { Transaction?: unknown; FailedTransaction?: unknown },
): Promise<Executed> => {
  type Outcome = {
    digest: string;
    status: { success: boolean; error: unknown };
    effects: { gasUsed: { computationCost: string; storageCost: string; storageRebate: string }; changedObjects: { objectId: string; idOperation: string; outputOwner: unknown }[] } | null;
    objectTypes?: Record<string, string>;
  };
  const outcome = (result.Transaction ?? result.FailedTransaction) as Outcome | undefined;
  if (outcome === undefined) throw new Error("the network returned neither a transaction nor a failure");
  await client.waitForTransaction({ digest: outcome.digest }).catch(() => undefined);

  const effects = outcome.effects ?? null;
  const created = (effects?.changedObjects ?? [])
    .filter((object) => object.idOperation === "Created")
    .map((object) => ({
      id: object.objectId,
      type: (outcome.objectTypes ?? {})[object.objectId] ?? null,
      owner: ownerOf(object.outputOwner),
    }));
  return {
    digest: outcome.digest,
    success: outcome.status.success,
    error: whyFailed(outcome.status.error),
    cost: effects === null ? zeroCost() : costOf(effects.gasUsed),
    created,
  };
};

/**
 * A dry run, for the gas estimate and to catch a transaction that cannot work.
 *
 * **It pins one of the sender's own coins as gas**, and that is not a detail:
 * a simulation with no gas payment is run against a *mocked* gas coin, and the
 * node then reports the whole budget as computation. The first dry run of the
 * Testnet publish came back at 1.1 SUI that way, against a real cost twenty
 * times smaller. A dry run that is not a preview of what the sender would
 * spend is worse than no dry run, because somebody will quote it.
 */
export const simulate = async (
  client: AnyClient,
  transaction: Transaction,
  sender: string,
  gasBudget = 1_000_000_000,
): Promise<{ success: boolean; error: string | null; cost: Cost; gasMocked: boolean }> => {
  transaction.setSenderIfNotSet(sender);
  const coins = await client.core.listCoins({ owner: sender, coinType: "0x2::sui::SUI", limit: 20 });
  // The biggest one, because the budget cannot exceed the coin that pays it.
  const coin = [...coins.objects].sort((a, b) =>
    Number(BigInt(b.balance ?? 0) - BigInt(a.balance ?? 0)),
  )[0];
  if (coin !== undefined) {
    // The budget cannot exceed what the pinned coin holds, or the node refuses
    // the simulation outright rather than estimating it.
    const held = Number(coin.balance ?? 0);
    transaction.setGasBudget(held > 0 ? Math.min(gasBudget, held) : gasBudget);
    transaction.setGasPayment([
      { objectId: coin.objectId, version: coin.version, digest: coin.digest },
    ]);
  }
  const result = await client.simulateTransaction({ transaction, include: { effects: true } });
  const outcome = result.Transaction ?? result.FailedTransaction;
  if (outcome === undefined) throw new Error("the network returned neither a simulation nor a failure");
  const effects = outcome.effects ?? null;
  return {
    success: outcome.status.success,
    error: whyFailed(outcome.status.error),
    cost: effects === null ? zeroCost() : costOf(effects.gasUsed),
    gasMocked: (result as { gasPaymentMocked?: boolean }).gasPaymentMocked ?? false,
  };
};

/**
 * The publishing transaction: publish, then restrict the capability, then keep
 * it - all three in one atomic transaction.
 */
export const publishTransaction = (built: Built, publisher: string): Transaction => {
  const tx = new Transaction();
  const [upgradeCap] = tx.publish(built);
  if (upgradeCap === undefined) throw new Error("tx.publish returned no upgrade capability");
  // Restricted in the same transaction as the publish, so there is never a
  // moment at which an unrestricted capability exists (amendment 7 §7.7.1).
  tx.moveCall({ target: "0x2::package::only_additive_upgrades", arguments: [upgradeCap] });
  tx.transferObjects([upgradeCap], publisher);
  return tx;
};

export interface Published {
  packageId: string;
  registryId: string;
  adminCapId: string;
  publisherId: string;
  upgradeCapId: string;
  digest: string;
  cost: Cost;
}

/**
 * Picks the ids out of a publish's created objects.
 *
 * The package itself is the one created thing whose type is reported as
 * `package` and which has no owner, because a published package is not a Move
 * object. Everything else is found by the suffix of its type.
 */
export const readPublished = (executed: Executed): Published => {
  const asPackage = executed.created.find((object) => object.type === "package");
  if (asPackage === undefined) {
    throw new Error(
      `the publish created no package. Created: ${executed.created
        .map((object) => `${object.id} ${object.owner} ${object.type ?? "untyped"}`)
        .join(", ")}`,
    );
  }
  const packageId = asPackage.id;
  const find = (suffix: string): string => {
    const found = executed.created.find((object) => object.type?.endsWith(suffix));
    if (found === undefined) {
      throw new Error(
        `the publish created no ${suffix}. Created: ${executed.created
          .map((object) => `${object.id} ${object.type ?? "?"}`)
          .join(", ")}`,
      );
    }
    return found.id;
  };
  return {
    packageId,
    registryId: find("::registry::BadgeRegistry"),
    adminCapId: find("::registry::AdminCap"),
    publisherId: find("::package::Publisher"),
    upgradeCapId: find("::package::UpgradeCap"),
    digest: executed.digest,
    cost: executed.cost,
  };
};

/**
 * The transaction after the publish: accept the eligibility key, and create
 * both Displays pointing at their Walrus images.
 *
 * One transaction for all three, so that a package which has a Display has a
 * key as well: a half-finished deployment where the badges have pictures and
 * nobody can mint, or the reverse, is a state nobody has to reason about.
 */
export const setupTransaction = (input: {
  packageId: string;
  registryId: string;
  adminCapId: string;
  publisherId: string;
  eligibilityPublicKey: string;
  images: Record<Slot, string>;
  owner: string;
}): Transaction => {
  const tx = new Transaction();
  tx.moveCall({
    target: `${input.packageId}::registry::add_key`,
    arguments: [
      tx.object(input.registryId),
      tx.object(input.adminCapId),
      tx.pure.vector("u8", Array.from(Buffer.from(input.eligibilityPublicKey, "hex"))),
    ],
  });
  const caps = (Object.keys(SLOTS) as Slot[]).map((slot) => {
    const [cap] = tx.moveCall({
      target: `${input.packageId}::${SLOTS[slot].module}::create_display`,
      arguments: [
        tx.object(DISPLAY_REGISTRY),
        tx.object(input.publisherId),
        tx.pure.string(input.images[slot]),
        tx.pure.string(PROJECT_URL),
      ],
    });
    if (cap === undefined) throw new Error(`create_display for ${slot} returned no capability`);
    return cap;
  });
  // The Displays are shared inside `create_display`; the capabilities that can
  // re-point a picture at a renewed blob come back here to be kept (§8.8.8).
  tx.transferObjects(caps, input.owner);
  return tx;
};

/** A shared object, as an offline build needs it named. */
export interface SharedRef {
  objectId: string;
  initialSharedVersion: string;
}

/**
 * One mint.
 *
 * With `shared` left out, the two object arguments are plain ids and the SDK
 * resolves them against the network, which is exactly what the browser does
 * with the arguments the note route sends it (§8.8.10).
 *
 * With `shared` supplied, they are full shared-object references, so the
 * transaction can be **built offline**. That matters for one reason: see
 * `runOffline`.
 */
export const mintTransaction = (input: {
  packageId: string;
  registryId: string;
  slot: Slot;
  signature: string;
  expiresAt: number;
  shared?: { registry: SharedRef; clock: SharedRef };
}): Transaction => {
  const tx = new Transaction();
  const registry = input.shared
    ? tx.sharedObjectRef({ ...input.shared.registry, mutable: true })
    : tx.object(input.registryId);
  const clock = input.shared
    ? tx.sharedObjectRef({ ...input.shared.clock, mutable: false })
    : tx.object(CLOCK);
  tx.moveCall({
    target: `${input.packageId}::${SLOTS[input.slot].module}::${SLOTS[input.slot].mint}`,
    arguments: [
      registry,
      tx.pure.vector("u8", Array.from(Buffer.from(input.signature, "hex"))),
      tx.pure.u64(input.expiresAt),
      clock,
    ],
  });
  return tx;
};

/** A shared object's stable reference, read once and reused. */
export const sharedRefOf = async (client: AnyClient, objectId: string): Promise<SharedRef> => {
  const { object } = await client.core.getObject({ objectId });
  const owner = object.owner as { $kind?: string; Shared?: { initialSharedVersion: string } };
  if (owner.$kind !== "Shared" || owner.Shared === undefined) {
    throw new Error(`${objectId} is not a shared object, so it has no initial shared version`);
  }
  return { objectId: object.objectId, initialSharedVersion: owner.Shared.initialSharedVersion };
};

/**
 * Submits a transaction the chain is expected to **reject**, and reports what
 * the rejection cost.
 *
 * **Why this exists, and it is not an optimisation.** The SDK resolves a
 * transaction by simulating it as part of `build()`, and throws if that
 * simulation aborts - so a transaction which is *meant* to abort never reaches
 * the chain, never gets a digest, and never charges the gas that §8.8.15's
 * cost table has a line for ("a refused mint - a failed transaction still
 * costs"). Proving that the contract refuses a second mint, with a real digest
 * and a real cost, means building the transaction **offline**, where nothing
 * simulates anything, and submitting the bytes.
 *
 * Everything an offline build needs is supplied here: the sender, the
 * reference gas price, an explicit budget, one of the sender's own SUI coins
 * as gas payment, and full shared-object references for the registry and the
 * clock.
 */
export const runOffline = async (
  client: AnyClient,
  transaction: Transaction,
  signer: Signer,
  gasBudget: number,
): Promise<Executed> => {
  const sender = signer.toSuiAddress();
  const [{ referenceGasPrice }, coins] = await Promise.all([
    client.getReferenceGasPrice(),
    client.core.listCoins({ owner: sender, coinType: "0x2::sui::SUI", limit: 1 }),
  ]);
  const coin = coins.objects[0];
  if (coin === undefined) throw new Error(`${sender} holds no SUI to pay for gas`);

  transaction.setSender(sender);
  transaction.setGasPrice(referenceGasPrice);
  transaction.setGasBudget(gasBudget);
  transaction.setGasPayment([
    { objectId: coin.objectId, version: coin.version, digest: coin.digest },
  ]);
  // No client: nothing is looked up and nothing is simulated.
  const bytes = await transaction.build();
  const { signature } = await signer.signTransaction(bytes);
  const result = await client.executeTransaction({
    transaction: bytes,
    signatures: [signature],
    include: { effects: true, objectTypes: true },
  });
  return readExecuted(client, result);
};

/**
 * A mint's gas budget, in MIST (0.02 SUI).
 *
 * Generous - a successful mint costs a small fraction of it - and explicit, so
 * that a mint the contract refuses reaches the chain rather than throwing while
 * it is built. An unused budget is not spent: gas is `computation + storage -
 * rebate`, and the budget is only the ceiling.
 */
export const MINT_GAS_BUDGET = 20_000_000;

export const mist = (value: bigint): string => {
  const sui = Number(value) / 1_000_000_000;
  return `${value.toString()} MIST (${sui.toFixed(9).replace(/0+$/, "").replace(/[.]$/, "")} SUI)`;
};

/**
 * One transaction's cost with its parts shown.
 *
 * The parts matter because the net can be **negative** and that is not a bug:
 * gas is `computation + storage - rebate`, and when the network smashes
 * several of the sender's gas coins into one it refunds the storage deposit of
 * every coin it deleted. A first transaction from a freshly funded address can
 * therefore come out cheaper than free. It says nothing about what the
 * transaction costs, which is why the cost table pins a single gas coin
 * (`runOffline`) and why this prints all four numbers.
 */
export const costLine = (cost: Cost): string =>
  `${mist(cost.net)}  [computation ${cost.computation}, storage ${cost.storage}, rebate ${cost.rebate}]`;
