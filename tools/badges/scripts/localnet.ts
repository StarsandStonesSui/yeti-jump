/**
 * The whole badge flow, once, on a local Sui network (amendment 8 §8.8.16,
 * Y2 milestone 2).
 *
 *   sui start --with-faucet --force-regenesis      # in another terminal
 *   pnpm badges:localnet
 *
 * **Why a local network and not Testnet.** Milestone 2's acceptance is that
 * nothing is published to Testnet yet. A local network with
 * `--force-regenesis` is a clean chain on every start, so the publish, the key,
 * the Displays and four mints can be run end to end and thrown away.
 *
 * **What it proves that the Move unit tests cannot:**
 *
 * - that `init` really does claim the `Publisher`, share the registry and send
 *   one `AdminCap` - unit tests cannot call `init`;
 * - that the publish and `only_additive_upgrades` work in one transaction;
 * - that Display V2 accepts a `key`-only type, with the real `DisplayRegistry`
 *   at `0xd` rather than a test double;
 * - that the notes **the server's own signing code** produces are notes the
 *   published contract accepts, over the real package address rather than the
 *   `0x0` of test mode. That is the join between the two halves of Y2, and it
 *   is the one thing a signature mismatch would otherwise hide until a player
 *   pressed Mint.
 *
 * It spends nothing anywhere real: a local chain's SUI comes from its own
 * faucet and exists only until the next `--force-regenesis`.
 */
import { SuiGrpcClient } from "@mysten/sui/grpc";
import { EligibilitySigner, NOTE_TTL_MS } from "@cosmic-jump/verifier/eligibility";
import {
  CLOCK,
  MINT_GAS_BUDGET,
  type Slot,
  buildPackage,
  mintTransaction,
  costLine,
  mist,
  publishTransaction,
  readPublished,
  run,
  runOffline,
  setupTransaction,
  sharedRefOf,
  simulate,
} from "../src/deploy.js";
import { keypairFrom, seedFrom } from "../src/keys.js";

const BASE_URL = process.env.COSMIC_JUMP_LOCALNET ?? "http://127.0.0.1:9000";
const FAUCET = process.env.COSMIC_JUMP_LOCAL_FAUCET ?? "http://127.0.0.1:9123/gas";

/**
 * A stand-in for the real Walrus addresses, which milestone 3 measures and
 * uploads. A local chain is thrown away, so the Display's picture here only
 * has to be a string of the right shape.
 */
const LOCAL_IMAGE = "http://127.0.0.1/not-a-real-blob";

const say = (line: string): void => {
  console.log(line);
};

const faucet = async (address: string): Promise<void> => {
  const response = await fetch(FAUCET, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ FixedAmountRequest: { recipient: address } }),
  });
  if (!response.ok) throw new Error(`the local faucet answered ${response.status}`);
};

const main = async (): Promise<void> => {
  const client = new SuiGrpcClient({ network: "localnet", baseUrl: BASE_URL });
  try {
    await client.getChainIdentifier();
  } catch (reason) {
    throw new Error(
      `no local Sui network at ${BASE_URL}. Start one with:\n` +
        `  sui start --with-faucet --force-regenesis\n` +
        `(${String(reason).slice(0, 120)})`,
    );
  }

  const publisher = keypairFrom("publisher");
  const player = keypairFrom("test");
  say(`publisher ${publisher.address}`);
  say(`player    ${player.address}`);

  say("funding both from the local faucet…");
  await faucet(publisher.address);
  await faucet(player.address);
  // The faucet's coins are indexed a moment after they are sent.
  await new Promise((resolve) => setTimeout(resolve, 3000));

  /* ----------------------------------------------------- the publish */

  say("building the package…");
  const built = buildPackage();
  say(`  ${built.modules.length} modules, ${built.dependencies.length} dependencies`);

  const dry = await simulate(client, publishTransaction(built, publisher.address), publisher.address);
  say(`dry run: ${dry.success ? "ok" : `FAILED ${dry.error ?? ""}`}, ${mist(dry.cost.net)}`);
  if (!dry.success) throw new Error("the publish would fail, so it was not sent");

  const publishResult = await run(
    client,
    publishTransaction(built, publisher.address),
    publisher.keypair,
  );
  if (!publishResult.success) throw new Error(`the publish failed: ${publishResult.error ?? ""}`);
  const published = readPublished(publishResult);
  say("published:");
  say(`  package     ${published.packageId}`);
  say(`  registry    ${published.registryId}`);
  say(`  admin cap   ${published.adminCapId}`);
  say(`  publisher   ${published.publisherId}`);
  say(`  upgrade cap ${published.upgradeCapId}  (additive only)`);
  say(`  cost        ${mist(published.cost.net)}`);

  /* ------------------------------------- the key and the two Displays */

  const eligibility = new EligibilitySigner(seedFrom("eligibility").seed);
  say(`eligibility public key ${eligibility.publicKeyHex}`);

  const setup = await run(
    client,
    setupTransaction({
      packageId: published.packageId,
      registryId: published.registryId,
      adminCapId: published.adminCapId,
      publisherId: published.publisherId,
      eligibilityPublicKey: eligibility.publicKeyHex,
      images: { climber: LOCAL_IMAGE, summit: LOCAL_IMAGE },
      owner: publisher.address,
    }),
    publisher.keypair,
  );
  if (!setup.success) throw new Error(`the key and the Displays failed: ${setup.error ?? ""}`);
  say(`key accepted and both Displays created, ${mist(setup.cost.net)}`);
  for (const object of setup.created) {
    if (object.type?.includes("Display")) say(`  ${object.type} ${object.id}`);
  }

  /* ------------------------------------------------------- the mints */

  const noteFor = (slot: Slot): { signature: string; expiresAt: number } => {
    const expiresAt = Date.now() + NOTE_TTL_MS;
    return {
      expiresAt,
      signature: eligibility.sign({
        // The note's domain separator is the registry's id, which is what the
        // contract holds and rebuilds the message with.
        registryId: published.registryId,
        slot,
        address: player.address,
        expiresAt,
      }),
    };
  };

  /**
   * The registry and the clock, so that a mint which is meant to be refused
   * can be built offline (see `runOffline` for why that is necessary).
   */
  const shared = {
    registry: await sharedRefOf(client, published.registryId),
    clock: await sharedRefOf(client, CLOCK),
  };

  const mint = async (slot: Slot, expect: "succeeds" | "is refused"): Promise<void> => {
    const note = noteFor(slot);
    const transaction = mintTransaction({
      packageId: published.packageId,
      registryId: published.registryId,
      slot,
      ...note,
      // A refusal has to be built offline, because the SDK resolves a
      // transaction by simulating it and throws when that simulation aborts -
      // so a mint the contract rejects would never reach the chain. A mint
      // that is meant to work goes the ordinary way, which is the way the
      // browser will.
      ...(expect === "is refused" ? { shared } : {}),
    });
    const result =
      expect === "is refused"
        ? await runOffline(client, transaction, player.keypair, MINT_GAS_BUDGET)
        : await run(client, transaction, player.keypair);
    const what = result.success ? "minted" : `refused (${result.error ?? "no reason given"})`;
    say(`${slot}: ${what}, ${costLine(result.cost)}`);
    if (expect === "succeeds" && !result.success) throw new Error(`${slot} should have minted`);
    if (expect === "is refused" && result.success) {
      throw new Error(`a second ${slot} badge was minted, and the contract should have refused it`);
    }
    if (result.success) {
      for (const object of result.created) say(`  ${object.type ?? "?"} ${object.id}`);
    }
  };

  await mint("climber", "succeeds");
  await mint("summit", "succeeds");
  say("now a second of each, which the registry must refuse:");
  await mint("climber", "is refused");
  await mint("summit", "is refused");

  /* ------------------------------------------ what the player now holds */

  for (const slot of ["climber", "summit"] as Slot[]) {
    const type =
      slot === "climber"
        ? `${published.packageId}::yeti_climber::YetiClimber`
        : `${published.packageId}::summit_yeti::SummitYeti`;
    const page = await client.core.listOwnedObjects({ owner: player.address, type });
    say(`${slot}: the player owns ${page.objects.length}`);
    if (page.objects.length !== 1) throw new Error(`expected exactly one ${slot} badge`);
  }

  say("");
  say("the local-network run did everything it was meant to.");
};

await main();
