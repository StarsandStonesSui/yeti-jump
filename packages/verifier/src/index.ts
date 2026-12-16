import { Badges } from "./badges.js";
import { badgeChainFrom } from "./badgeChain.js";
import { EligibilitySigner } from "./eligibility.js";
import { chainMints, noMints } from "./mints.js";
import { hideUnverifiedFrom, yetiVisibility } from "./visibility.js";
import { loadConfig, setting } from "./config.js";
import { Store } from "./db.js";
import { addressesOnly, suiNames } from "./names.js";
import { PlaytestStore } from "./playtest.js";
import { RecordSigner } from "./record.js";
import { SqliteRunStore } from "./runs.js";
import { buildServer } from "./server.js";
import { Service } from "./service.js";
import { nodeSignatureCheck, Wallets, yetiSignatureCheck } from "./wallet.js";
import { chainSummitCount, revealSettingFrom, SummitReveal } from "./reveal.js";
import { yetiPageTransform } from "./yetiPages.js";
import { YetiState } from "./yetiState.js";

const config = loadConfig();
const store = new Store(config.databasePath);
const runs = new SqliteRunStore(store.handle, { summitMetres: config.summitMetres });
/**
 * Where a wallet's display name comes from (amendment 8.3).
 *
 * **Mainnet, read-only, and cached for a day.** An address is the same on
 * every network and the SuiNS names people actually own are registered on
 * Mainnet, so that is where a name is read from even while the game itself is
 * on Testnet. It is a read of a public record: it sends nothing, spends
 * nothing and holds no key, and **no transaction is ever sent to Mainnet by
 * any part of this**.
 *
 * `COSMIC_JUMP_SUINS=0` switches the lookup off, and every board row is then
 * a shortened address - which is a working board, because a name is
 * decoration. Nothing else about the game changes either way.
 */
const suinsOn = (setting(process.env, "SUINS") ?? "1") !== "0";
const suinsRpcUrl =
  setting(process.env, "SUINS_RPC_URL") ?? "https://fullnode.mainnet.sui.io:443";
const names = suinsOn ? suiNames(store, { baseUrl: suinsRpcUrl }) : addressesOnly;

/**
 * The trophy cabinet, and the art behind it (amendment 8.7).
 *
 * Built from the server's own secret, which is what makes each badge's
 * picture sit at an address nobody can guess and nothing publishes. The art
 * itself is served from `COSMIC_JUMP_BADGE_ART` where the owner's images have
 * been put, and from a placeholder where they have not - the same address
 * either way, so nothing about the plumbing changes when the real art
 * arrives. **That directory is outside the served client**, or the static
 * handler would publish the pictures by doing its job.
 */
const badges = new Badges(config.serverSecret, setting(process.env, "BADGE_ART") ?? null);

/**
 * The badge contract, the key that signs a note for it, and the chain read
 * that says what a wallet owns (amendment 8 §8.8.10).
 *
 * **All three or none.** A server with no eligibility key cannot sign a note,
 * so it offers no mint and no Mint button - which is a working server, and is
 * what a development run and the browser suite get. `COSMIC_JUMP_BADGE_PACKAGE=off`
 * turns it off even where a key is set.
 *
 * **Nothing here sends a transaction.** The player pays for and signs their
 * own mint; this server signs a short note and reads public objects.
 */
const badgeChain = badgeChainFrom(process.env, config.yetiNetwork);

/**
 * Yeti Jump's network, and what changes with it (amendment 8 §8.9.5).
 *
 * `COSMIC_JUMP_YETI_NETWORK`, `testnet` unless somebody typed `mainnet`.
 * The first start on a network is recorded, and a change of network empties
 * the badge cache, whose rows were read from the other contract.
 */
const yetiState = new YetiState(store.handle);
const yetiStart = yetiState.startOn(config.yetiNetwork, Date.now());
const yetiNode =
  setting(process.env, "YETI_RPC_URL") ?? `https://fullnode.${config.yetiNetwork}.sui.io:443`;

/**
 * The Summit reveal (§8.9.8): Mainnet's registry only, latched in the
 * database. A Testnet server never reads a count for it.
 */
const summitReveal = new SummitReveal(
  yetiState,
  config.yetiNetwork === "mainnet" && badgeChain !== null && badgeChain.network === "mainnet"
    ? chainSummitCount("mainnet", badgeChain.rpcUrl, badgeChain.registryId)
    : null,
  revealSettingFrom(setting(process.env, "YETI_REVEAL")),
);
const eligibility =
  config.badgeSigningSeed === null ? null : new EligibilitySigner(config.badgeSigningSeed);
const mints = badgeChain === null ? noMints : chainMints(store, badgeChain);

/**
 * The board switch (§8.8.11), read from one place and **off** unless the
 * owner says otherwise. With it off the boards are exactly what they are
 * today, which is the whole of the owner's decision of 27 November 2026.
 */
const visibility = yetiVisibility(hideUnverifiedFrom(process.env));

const service = new Service(
  store,
  runs,
  new RecordSigner(config.signingSeed),
  Date.now,
  undefined,
  {
    playtest: config.playtest,
    names,
    badges,
    mints,
    badgeChain,
    eligibility,
    visibility,
    reveal: summitReveal,
  },
);
// Feedback and crash reports share the one connection (Phase 3H, F and G).
const playtest = new PlaytestStore(store.handle);

/**
 * Wallet linking (amendment 7.1), on the same connection again.
 *
 * **Testnet, and it is a default rather than a setting with no default**, so
 * that pointing this at Mainnet is a deliberate act by somebody who typed the
 * word. Phase 4's ground rule 3 is Testnet only.
 *
 * Nothing here loads or needs the server's own Sui key: checking a signature
 * is a read, and §7.7.3 keeps that key for gas alone.
 */
const suiNetwork = setting(process.env, "SUI_NETWORK") ?? "testnet";
const suiRpcUrl = setting(process.env, "SUI_RPC_URL") ?? `https://fullnode.${suiNetwork}.sui.io:443`;
/**
 * Two checks now (Y3, §8.9.5). Cosmic Jump's link keeps `SUI_NETWORK`, which
 * stays Testnet. A Yeti sign-in is checked against Yeti Jump's own network,
 * and names the site and that network in the text the player signs.
 */
const wallets = new Wallets(store.handle, nodeSignatureCheck(suiNetwork, suiRpcUrl), Date.now, {
  wording: { site: setting(process.env, "SITE") ?? "cosmicjump.xyz", network: config.yetiNetwork },
  sessionCheck: yetiSignatureCheck(config.yetiNetwork, yetiNode),
});

const app = buildServer(service, {
  clientDir: config.clientDir,
  testModules: config.testModulesBundle,
  inviteCode: config.inviteCode,
  adminCode: config.adminCode,
  playtest,
  wallets,
  // The admin replay viewer (amendment 8.6.5), from outside the served
  // client. Without it the viewer's page says so; with no admin code there is
  // no page at all.
  adminBundle: config.adminBundle,
  yetiPage: yetiPageTransform({
    network: config.yetiNetwork,
    revealed: () => {
      // The page never waits on the chain: it uses what is known, and asks
      // the chain (at most every five minutes) for the next visitor.
      void summitReveal.check();
      return summitReveal.revealed();
    },
    summit: () => badges.summitDescription(),
    climber: () => badges.climberDescription(),
  }),
});

const shutdown = async (): Promise<void> => {
  await app.close();
  store.close();
  process.exit(0);
};
process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());

await app.listen({ host: config.host, port: config.port });

// What this process actually is, in one line, so a log says whether the game
// is being served and from where. No secret is printed - only whether each
// one is set.
app.log.info(
  {
    mode: config.production ? "production" : "development",
    database: config.databasePath,
    client: config.clientDir ?? "none (API only)",
    invite: config.inviteCode === null ? "open" : "required",
    feedbackPage: config.adminCode === null ? "off" : "/admin",
    runsTagged: config.playtest ? "play-test" : "launch",
    // Which chain a wallet signature is checked against. Never a key, and
    // never Mainnet unless somebody set it to one on purpose.
    sui: suiNetwork,
    // Yeti Jump's own network (§8.9.5), and whether this start switched it.
    yeti: `${config.yetiNetwork}${yetiStart.switched ? " (switched now; badge cache emptied)" : ""}`,
    summitRevealed: summitReveal.revealed(),
    // Whether this server can offer a mint, and on which network. Never the
    // key itself - only whether one is set.
    badges:
      badgeChain === null
        ? "off (no contract configured)"
        : eligibility === null
          ? `${badgeChain.network}, but no eligibility key is set, so no mint is offered`
          : `${badgeChain.network} ${badgeChain.packageId.slice(0, 10)}…`,
    // Whether review and bot runs are hidden from the public boards (§8.8.11).
    yetiBoards: visibility.hidingUnverified ? "hiding review and bot runs" : "showing every run",
    // Whether board rows carry SuiNS names, and from where. Read-only.
    suins: suinsOn ? "mainnet (read-only)" : "off",
  },
  "cosmic-jump: ready",
);
