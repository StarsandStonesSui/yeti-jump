/**
 * Both badges, minted for real on Sui Testnet, through the server's own route
 * (Y2 milestone 5, amendment 8 §8.8.16).
 *
 *   pnpm badges:prove
 *
 * **What makes this different from `badges:costs`.** That script signs a note
 * itself and measures what a mint costs. This one goes the whole way a player
 * does: a **local verifier** with its **own throwaway database**, a wallet
 * session opened by signing the real challenge, the real `POST
 * /v1/yeti/badges/note` route applying the real eligibility rules, and the
 * transaction the route describes replayed exactly as the browser replays it.
 * If the gate and the contract disagreed about a single byte, this is what
 * would catch it.
 *
 * **Nothing is written to the live database** (Y2 ground rule 6). The runs it
 * needs are placed in a temporary SQLite file that is deleted at the end, for
 * a Testnet test address of this session's own.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Mode } from "@cosmic-jump/core";
import { Badges } from "@cosmic-jump/verifier/badges";
import { TESTNET_BADGES } from "@cosmic-jump/verifier/badgeChain";
import { Store, type SubmittedRun } from "@cosmic-jump/verifier/db";
import { EligibilitySigner } from "@cosmic-jump/verifier/eligibility";
import { chainMints } from "@cosmic-jump/verifier/mints";
import { RecordSigner } from "@cosmic-jump/verifier/record";
import { SqliteRunStore } from "@cosmic-jump/verifier/runs";
import { buildServer } from "@cosmic-jump/verifier/server";
import { Service } from "@cosmic-jump/verifier/service";
import { showEverything } from "@cosmic-jump/verifier/visibility";
import { Wallets } from "@cosmic-jump/verifier/wallet";
import { isValidPersonalMessageSignature } from "@mysten/sui/verify";
import { SuiGrpcClient } from "@mysten/sui/grpc";
import { Transaction } from "@mysten/sui/transactions";
import { CLOCK, MINT_GAS_BUDGET, costLine, sharedRefOf } from "../src/deploy.js";
import { keypairFrom, seedFrom } from "../src/keys.js";
import { TESTNET_RPC } from "../src/walrus.js";

const CLIMBER_RUNS = 10;

// The local verifier's request log is not what this script is for.
process.env.COSMIC_JUMP_LOG_LEVEL = "silent";

const client = new SuiGrpcClient({ network: "testnet", baseUrl: TESTNET_RPC });
const player = keypairFrom("test");
const eligibility = new EligibilitySigner(seedFrom("eligibility").seed);

const say = (line = ""): void => {
  console.log(line);
};

/** A throwaway database, deleted at the end whatever happens. */
const folder = mkdtempSync(join(tmpdir(), "cosmic-jump-prove-"));
const databasePath = join(folder, "prove.db");

const explorer = (digest: string): string =>
  `https://suiscan.xyz/testnet/tx/${digest}`;
const explorerObject = (id: string): string => `https://suiscan.xyz/testnet/object/${id}`;

const main = async (): Promise<void> => {
  say(`a local verifier, on its own database at ${databasePath}`);
  say(`the player is ${player.address}`);
  say(`the contract is ${TESTNET_BADGES.packageId}`);
  say();

  const store = new Store(databasePath);
  const runs = new SqliteRunStore(store.handle, { summitMetres: 5000 });
  const service = new Service(
    store,
    runs,
    new RecordSigner(new Uint8Array(32).fill(9)),
    Date.now,
    undefined,
    {
      badges: new Badges("prove-secret"),
      badgeChain: TESTNET_BADGES,
      eligibility,
      mints: chainMints(store, TESTNET_BADGES),
      visibility: showEverything,
    },
  );
  const app = buildServer(service, {
    wallets: new Wallets(store.handle, async (message, signature, address) => {
      // The SDK's own check, offline: this proves the route, not the network.
      try {
        return await isValidPersonalMessageSignature(message, signature, {
          offline: true,
          address,
        });
      } catch {
        return false;
      }
    }),
  });

  /* ---------------------- the runs the gate will ask about */

  const place = (index: number, summited: boolean): void => {
    const id = `prove-${index}`;
    const run: SubmittedRun = {
      id,
      day: "2026-11-27",
      nickname: "",
      metres: summited ? 5000 : 100 + index,
      frames: 600,
      tape: "",
      tapeHash: id,
      traceHash: index,
      claimedMetres: 100,
      claimedFrames: 600,
      clientBuild: "prove",
      flags: [],
      signals: {},
      rulesVersion: 13,
      summited,
      struck: false,
      thorny: false,
      burned: false,
      mode: Mode.YETI,
      ip: "127.0.0.1",
      createdAt: Date.now(),
      rejection: null,
      openRunId: id,
      playerToken: "a".repeat(32),
      seedHash: id,
      signature: "",
      characterId: "lofi-the-yeti",
      shotsFired: 0,
      defeated: [],
      pickedUp: [],
      haloRescues: 0,
      bubblePops: 0,
      haloDefeats: 0,
      playtest: true,
      latency: {},
      walletAddress: player.address,
      verdict: "clean",
      verdictScore: 0,
      decision: "",
      decidedAt: 0,
    };
    store.insertRun(run);
  };
  for (let index = 0; index < CLIMBER_RUNS; index += 1) place(index, false);
  place(CLIMBER_RUNS, true);
  say(`${CLIMBER_RUNS + 1} clean Yeti runs placed, one of them a summit`);

  /* --------------------------- a real session, from a real signature */

  const asked = await app.inject({
    method: "POST",
    url: "/v1/wallet/challenge",
    payload: { playerToken: "a".repeat(32), address: player.address },
  });
  const challenge = asked.json() as { playerToken: string; nonce: string; message: string };
  const { signature } = await player.keypair.signPersonalMessage(
    new TextEncoder().encode(challenge.message),
  );
  const opened = await app.inject({
    method: "POST",
    url: "/v1/wallet/session",
    payload: {
      playerToken: challenge.playerToken,
      address: player.address,
      nonce: challenge.nonce,
      signature,
    },
  });
  const session = (opened.json() as { ok: boolean; session?: { token: string } }).session;
  if (session === undefined) throw new Error("the local verifier would not open a session");
  say("signed in, with a real signature over the real challenge");
  say();

  /* ----------------------------------------------- the two mints */

  const shared = {
    registry: await sharedRefOf(client, TESTNET_BADGES.registryId),
    clock: await sharedRefOf(client, CLOCK),
  };

  const digests: Record<string, string> = {};

  const mint = async (slot: "climber" | "summit", expect: "mints" | "is refused"): Promise<void> => {
    const answer = await app.inject({
      method: "POST",
      url: "/v1/yeti/badges/note",
      headers: { "x-cosmic-jump-session": session.token },
      payload: { slot },
    });
    const note = answer.json() as
      | { ok: true; call: { target: string; arguments: { kind: string; value: string }[] } }
      | { ok: false; reason: string };
    if (!note.ok) {
      say(`${slot}: the server would not sign a note (${note.reason})`);
      if (expect === "mints") throw new Error(`${slot}: the gate should have signed`);
      return;
    }
    say(`${slot}: the server signed a note for ${note.call.target}`);

    /**
     * The transaction, built exactly as the page builds it: one `moveCall`
     * with the arguments the server listed, in the order it listed them.
     * The only difference from the browser is that the shared objects are
     * named in full, so a refusal can be submitted rather than throwing
     * while it is built (decision Q).
     */
    const tx = new Transaction();
    const inputs = note.call.arguments.map((argument) => {
      if (argument.kind === "u64") return tx.pure.u64(BigInt(argument.value));
      if (argument.kind === "vector_u8") {
        const bytes = (argument.value.match(/../g) ?? []).map((pair) => Number.parseInt(pair, 16));
        return tx.pure.vector("u8", bytes);
      }
      if (argument.value === CLOCK) {
        return tx.sharedObjectRef({ ...shared.clock, mutable: false });
      }
      return tx.sharedObjectRef({ ...shared.registry, mutable: true });
    });
    tx.moveCall({ target: note.call.target, arguments: inputs });

    const { runOffline } = await import("../src/deploy.js");
    const result = await runOffline(client, tx, player.keypair, MINT_GAS_BUDGET);
    say(`  ${result.success ? "minted" : "refused"}: ${result.error ?? "no error"}`);
    say(`  ${costLine(result.cost)}`);
    say(`  ${explorer(result.digest)}`);
    for (const object of result.created) {
      if (object.type?.includes("::registry::")) continue;
      if (object.type?.includes("dynamic_field")) continue;
      say(`  badge ${explorerObject(object.id)}`);
    }
    digests[`${slot}-${expect}`] = result.digest;
    if (expect === "mints" && !result.success) throw new Error(`${slot} should have minted`);
    if (expect === "is refused" && result.success) {
      throw new Error(`a second ${slot} badge minted, and the contract should have refused it`);
    }
  };

  /**
   * What the test wallet already holds.
   *
   * One of each per wallet is the contract's rule, so this script can only
   * mint once in the life of a wallet - and it should still be runnable
   * afterwards, because the half it proves second (that the contract refuses
   * a duplicate) is the half somebody will want to re-check. So it asks the
   * chain first and expects whichever answer is true.
   */
  const alreadyHeld = async (slot: "climber" | "summit"): Promise<boolean> => {
    const page = await client.core.listOwnedObjects({
      owner: player.address,
      type: [
        TESTNET_BADGES.packageId,
        TESTNET_BADGES.slots[slot].module,
        TESTNET_BADGES.slots[slot].type,
      ].join("::"),
      limit: 1,
    });
    return page.objects.length > 0;
  };

  for (const slot of ["climber", "summit"] as const) {
    if (await alreadyHeld(slot)) {
      say(`${slot}: this wallet minted it on an earlier run of this script.`);
      say("  One of each per wallet, so the gate should refuse a second:");
      await mint(slot, "is refused");
    } else {
      await mint(slot, "mints");
      say();
      say(`${slot}: and a second, asked for the way a player would:`);
      await mint(slot, "is refused");
    }
  }

  /**
   * And again, with the gate taken out of the way.
   *
   * The two refusals above are the **server's**: it re-reads the chain before
   * signing, sees the badge already in the wallet, and will not sign a note
   * for a mint that could only fail. That is the right behaviour, and it is
   * also why it proves only half of what matters - so these two sign a
   * perfectly valid note by hand and put it on the chain, to show that **the
   * contract** refuses it too. A limit the server enforces is a limit that
   * fails open the moment the server is wrong (§8.8.4); this is the proof
   * that the server does not have to be right.
   */
  say();
  say("a second of each with the gate bypassed, so the contract itself has to say no:");
  const { runOffline } = await import("../src/deploy.js");
  for (const slot of ["climber", "summit"] as const) {
    const expiresAt = Date.now() + 5 * 60 * 1000;
    const handSigned = eligibility.sign({
      registryId: TESTNET_BADGES.registryId,
      slot,
      address: player.address,
      expiresAt,
    });
    const tx = new Transaction();
    const bytes = (handSigned.match(/../g) ?? []).map((pair) => Number.parseInt(pair, 16));
    tx.moveCall({
      target: [
        TESTNET_BADGES.packageId,
        TESTNET_BADGES.slots[slot].module,
        TESTNET_BADGES.slots[slot].mint,
      ].join("::"),
      arguments: [
        tx.sharedObjectRef({ ...shared.registry, mutable: true }),
        tx.pure.vector("u8", bytes),
        tx.pure.u64(BigInt(expiresAt)),
        tx.sharedObjectRef({ ...shared.clock, mutable: false }),
      ],
    });
    const result = await runOffline(client, tx, player.keypair, MINT_GAS_BUDGET);
    say(
      `${slot}: ${result.success ? "MINTED - the contract let it through" : "refused by the contract"}`,
    );
    say(`  ${result.error ?? ""}`);
    say(`  ${costLine(result.cost)}`);
    say(`  ${explorer(result.digest)}`);
    digests[`${slot}-contract-refuses`] = result.digest;
    if (result.success) {
      throw new Error(`the contract minted a second ${slot} badge, which it must never do`);
    }
  }

  /* ------------------------------- what the chain says afterwards */

  say();
  for (const slot of ["climber", "summit"] as const) {
    const type = `${TESTNET_BADGES.packageId}::${TESTNET_BADGES.slots[slot].module}::${TESTNET_BADGES.slots[slot].type}`;
    const page = await client.core.listOwnedObjects({
      owner: player.address,
      type,
      include: { json: true, display: true },
    });
    say(`${slot}: the player owns ${page.objects.length}`);
    for (const object of page.objects) {
      const display = (object.display as { output?: Record<string, string> } | undefined)?.output;
      say(`  ${object.objectId}`);
      say(`  name        ${display?.name ?? "(no display)"}`);
      say(`  picture     ${display?.image_url ?? "(none)"}`);
      say(`  project     ${display?.project_url ?? "(none)"}`);
      say(`  ${explorerObject(object.objectId)}`);
    }
    if (page.objects.length !== 1) throw new Error(`expected exactly one ${slot} badge`);
  }

  /* --------------------- and the cabinet the server now draws for it */

  const profile = await app.inject({
    method: "POST",
    url: "/v1/yeti/badges/refresh",
    headers: { "x-cosmic-jump-session": session.token },
  });
  const cabinet = (profile.json() as { trophies: { slot: string; minted?: boolean }[] }).trophies;
  say();
  say("the cabinet the server draws, read back from the chain:");
  for (const slot of cabinet) say(`  ${slot.slot}: minted=${String(slot.minted)}`);
  if (!cabinet.every((slot) => slot.minted === true)) {
    throw new Error("the cabinet does not agree with the chain");
  }

  await app.close();
  store.close();

  say();
  say("digests:");
  for (const [what, digest] of Object.entries(digests)) say(`  ${what}  ${digest}`);
};

try {
  await main();
} finally {
  rmSync(folder, { recursive: true, force: true });
  console.log(`\nthe throwaway database at ${folder} is gone.`);
}
