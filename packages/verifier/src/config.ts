/** Service configuration. Everything that varies by deployment lives here. */
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { SUMMIT_METRES } from "@cosmic-jump/bands";
import { signingSeedFromSecret } from "./record.js";

/**
 * The development fallback secret, when no secret is set at all.
 *
 * **A derivation input, not a name. The rename deliberately left the value
 * alone.** The record-signing key on a dev run is
 * `sha256("sui-jump/signing/v1" + this)`, so this string is the second half of
 * a frozen label: change it and every record in `data/sui-jump.db` that was
 * signed on a dev run stops verifying, which is precisely what freezing the
 * label in `record.ts` exists to prevent. The text is historical, and no
 * player ever sees it.
 *
 * Production never reaches this - a production start refuses without
 * `COSMIC_JUMP_SERVER_SECRET` - so nothing real is signed with it.
 */
const DEV_SECRET = "sui-jump-development-secret-do-not-use-in-production";

export interface Config {
  /**
   * Whether this process is the real thing (Phase 3H).
   *
   * Production is not a mood: it is the single switch that turns the
   * development fallbacks off. A missing secret stops the process instead of
   * printing a warning nobody will read, the socket binds every interface
   * rather than loopback, and the test-module mount is refused outright.
   */
  production: boolean;
  host: string;
  port: number;
  databasePath: string;
  /**
   * The built client to serve from the same origin, or null to serve nothing
   * but the API (Phase 3H, decision A). One app, one address, no CORS.
   *
   * Explicit rather than discovered: a server that quietly served whatever
   * happened to be in `packages/client/dist` would serve a stale build after
   * any failed build, and would make the browser suite's dev run depend on
   * whether someone had built the client that day.
   */
  clientDir: string | null;
  /**
   * A bundle of the simulation's test helpers, served for any `.ts` request,
   * so the browser suite can run against the production build (Phase 3H).
   *
   * The dev server transforms TypeScript on demand and the production server
   * cannot, so the specs' `/src/scene/coreForTests.ts` and
   * `/@fs/.../packages/core/test/autopilot.ts` imports have nothing to
   * resolve against a static `dist`. This points at one pre-built module that
   * answers all of them. **Refused in production**, and never set by the
   * Dockerfile or `fly.toml`.
   */
  testModulesBundle: string | null;
  /**
   * The built admin replay viewer (amendment 8.6.5).
   *
   * **Not inside the served client**, deliberately: it is built to
   * `packages/client/dist-admin/` and read from there by the admin route, so
   * there is no asset under `/` for a player to fetch. Unset means the
   * viewer's page says it has not been built, which is the honest answer on a
   * server nobody ran `pnpm build:admin` on. Unlike `testModulesBundle` this
   * is **allowed in production** - the owner needs the viewer on the real
   * server, and it answers to nobody without the admin code.
   */
  adminBundle: string | null;
  /**
   * The one shared invite code the play-test is behind (decision D). Null
   * means no gate at all, which is a dev run; production requires it.
   */
  inviteCode: string | null;
  /**
   * The code the private feedback page asks for (decision F). Null means
   * there is no such page, rather than an unprotected one.
   */
  adminCode: string | null;
  /**
   * Tag every run this process stores as a play-test run (decision E). On
   * unless `COSMIC_JUMP_PLAYTEST` says otherwise, which is what the launch will
   * say.
   */
  playtest: boolean;
  serverSecret: string;
  /**
   * The summit height. Server and verifier configuration, never a client
   * constant (amendment 4.2.1): it enters the core as an input, and a client
   * that was never told it generates a column with no end in it.
   */
  summitMetres: number;
  /** 32 bytes. The Ed25519 record-signing key never leaves the verifier. */
  signingSeed: Uint8Array;
  /**
   * 32 bytes, or null: the **eligibility-signing key** (amendment 8 §8.8.6).
   *
   * A second key with a job of its own, which is the owner's answer to open
   * question 4. **It is not derived from the server secret**, unlike the
   * record-signing key: a server that has not been given one cannot sign a
   * note at all, which is the honest behaviour - no mint is offered, rather
   * than one being offered and failing.
   *
   * Set as `COSMIC_JUMP_BADGE_SIGNING_KEY`, 64 lowercase hex characters, a
   * host secret on Fly.io. Outside production it falls back to
   * `.yeti-badge-key` in the repository folder, which is git-ignored, so that
   * a local run can sign exactly what the real server would.
   */
  badgeSigningSeed: Uint8Array | null;
  /**
   * **Which Sui network Yeti Jump is on** (amendment 8 §8.9.5):
   * `COSMIC_JUMP_YETI_NETWORK`, `testnet` unless somebody typed `mainnet`.
   *
   * It chooses the badge contract, the eligibility key above, the node the
   * cabinet and the Yeti sign-in read, and what the Yeti pages say. **Cosmic
   * Jump does not read it**: its wallet link keeps `SUI_NETWORK`, so the two
   * editions switch separately.
   *
   * On `mainnet` the eligibility key is `COSMIC_JUMP_BADGE_SIGNING_KEY_MAINNET`
   * (or the git-ignored `.yeti-badge-key-mainnet` outside production), and
   * **never** the Testnet one: a Mainnet server with no Mainnet key offers no
   * mint, rather than signing with a key the Mainnet registry does not hold.
   */
  yetiNetwork: YetiNetwork;
}

export type YetiNetwork = "testnet" | "mainnet";

/** Reads `COSMIC_JUMP_YETI_NETWORK`, refusing anything but the two names. */
export const yetiNetworkFrom = (env: NodeJS.ProcessEnv): YetiNetwork => {
  const value = (setting(env, "YETI_NETWORK") ?? "testnet").trim().toLowerCase();
  if (value !== "testnet" && value !== "mainnet") {
    throw new Error(
      `cosmic-jump: COSMIC_JUMP_YETI_NETWORK must be "testnet" or "mainnet", not "${value}".`,
    );
  }
  return value;
};

/**
 * Every name a setting has ever had, newest first. One list, read in order,
 * rather than a second mechanism per rename.
 *
 * `COSMIC_JUMP_` is the name to set. `SUI_JUMP_` and `STRATA_` are the two
 * names the game shipped under before it was renamed, and they still work: an
 * old name that was ignored in silence would be worse than one that is
 * deprecated out loud. An operator with `SUI_JUMP_SERVER_SECRET` set in a real
 * deployment who was quietly dropped onto the development secret would publish
 * every round seed and never see an error.
 *
 * `SUI_JUMP_` in particular has to keep working, and not just as a courtesy:
 * the production secrets on Fly.io are set under those names and cannot be
 * read back, so this is the only thing that lets the server keep starting
 * after the rename. See the owner's checklist in `docs/PLAYTEST.md`.
 */
const PREFIXES = ["COSMIC_JUMP_", "SUI_JUMP_", "STRATA_"] as const;

/** The name to set, and the one every error message and instruction uses. */
const PREFIX = PREFIXES[0];

/**
 * Reads a setting under the current name, then under each name the game used
 * before it was renamed, warning once for each deprecated name it falls back
 * to.
 *
 * Precedence is the order of `PREFIXES`: a deployment part-way through moving
 * its secrets has both names set, and the new one has to win, or setting the
 * new name would change nothing and look like the rename had not worked.
 */
export const setting = (env: NodeJS.ProcessEnv, name: string): string | undefined => {
  for (const prefix of PREFIXES) {
    const value = env[`${prefix}${name}`];
    if (value === undefined) continue;
    if (prefix !== PREFIX) {
      console.warn(
        `cosmic-jump: ${prefix}${name} is deprecated and will stop being read. Rename it to ${PREFIX}${name}.`,
      );
    }
    return value;
  }
  return undefined;
};

const LEGACY_DB = "../../../data/strata.db";

/**
 * The development database, on disk now with runs in it.
 *
 * **A path, not a name. The rename deliberately left the value alone**, for
 * the same reason `fly.toml` keeps `/data/sui-jump.db`: a new path does not
 * rename a file, it opens a new empty database beside it, and an empty
 * database reads to anyone looking at it as "the leaderboard is gone". The
 * file is renamed by hand or not at all, the way `data/strata.db` was.
 */
const DB = "../../../data/sui-jump.db";

/**
 * The settings a production process will not start without (Phase 3H, ground
 * rule 3). Secrets live in the host's secret store and arrive as environment
 * variables; none of them has a default, because every default would be a
 * secret in the repository.
 *
 * Milestone 1 required the one secret that existed then. Milestone 2's invite
 * code (decision D) and admin code (decision F) joined the list with the
 * routes that read them: a name required before anything reads it would stop
 * a deployment for a setting that changes nothing, and a name read but not
 * required would mean a server that quietly let the whole internet in, or
 * published the feedback page, because a setting was forgotten.
 */
export const REQUIRED_IN_PRODUCTION: readonly string[] = [
  "SERVER_SECRET",
  "INVITE_CODE",
  "ADMIN_CODE",
];

/** True when this process is meant to be the real thing, not a dev run. */
const isProduction = (env: NodeJS.ProcessEnv): boolean =>
  (setting(env, "ENV") ?? env.NODE_ENV ?? "development") === "production";

/**
 * Checks every required secret at once and names all of them that are
 * missing.
 *
 * One at a time would mean an operator deploys, reads an error, sets one
 * name, deploys again and reads the next. The owner is not a programmer:
 * they get the whole list, with the exact command that sets it.
 */
const requireSecrets = (env: NodeJS.ProcessEnv, names: readonly string[]): void => {
  const missing = names.filter((name) => (setting(env, name) ?? "") === "");
  if (missing.length === 0) return;
  const list = missing.map((name) => `COSMIC_JUMP_${name}`).join(", ");
  const flags = missing.map((name) => `COSMIC_JUMP_${name}=...`).join(" ");
  throw new Error(
    `cosmic-jump: refusing to start. This is a production server and these settings are missing: ${list}. ` +
      `Set them on the host and start again - with Fly.io that is: fly secrets set ${flags}. ` +
      `Nothing here has a default, because a default secret in the repository is not a secret.`,
  );
};

export const loadConfig = (env: NodeJS.ProcessEnv = process.env): Config => {
  const production = isProduction(env);
  if (production) requireSecrets(env, REQUIRED_IN_PRODUCTION);

  const secret = setting(env, "SERVER_SECRET") ?? "";
  if (secret === "") {
    // The record-signing key is derived from it, so this cannot be random:
    // a key that changed on restart would invalidate every record already
    // signed. Master seeds are drawn from a CSPRNG and do not depend on it.
    console.warn(
      "cosmic-jump: COSMIC_JUMP_SERVER_SECRET is not set, falling back to the development secret. " +
        "The record signing key is therefore public. Set it before running this anywhere real.",
    );
  }

  const configured = setting(env, "DB");
  const databasePath = configured ?? fileURLToPath(new URL(DB, import.meta.url));

  /**
   * The database moved with the name, by a manual step rather than an
   * automatic rename: a service must not move a file on disk as a side effect
   * of starting, and quietly opening a new empty database would read to an
   * operator as "the leaderboard is gone". So when only the old file is there,
   * it refuses to start and says exactly what to run. See DECISIONS.md,
   * amendment 4.
   */
  if (configured === undefined) {
    const legacyPath = fileURLToPath(new URL(LEGACY_DB, import.meta.url));
    if (existsSync(legacyPath) && !existsSync(databasePath)) {
      throw new Error(
        "cosmic-jump: the database is now data/sui-jump.db, but only the old data/strata.db is present. " +
          "Move it (git mv data/strata.db data/sui-jump.db) and start again. Refusing to open an " +
          "empty database, which would look like the leaderboard had been lost.",
      );
    }
  }

  const serverSecret = secret === "" ? DEV_SECRET : secret;

  const configuredSeed = setting(env, "SIGNING_SEED");
  if (configuredSeed !== undefined && !/^[0-9a-f]{64}$/.test(configuredSeed)) {
    throw new Error("cosmic-jump: COSMIC_JUMP_SIGNING_SEED must be 64 lowercase hex characters");
  }
  const signingSeed =
    configuredSeed === undefined
      ? signingSeedFromSecret(serverSecret)
      : new Uint8Array(Buffer.from(configuredSeed, "hex"));

  /**
   * The eligibility key. Hex if it is set, the git-ignored local file if it
   * is not and this is not production, and null if neither.
   */
  const yetiNetwork = yetiNetworkFrom(env);
  const keyName = yetiNetwork === "mainnet" ? "BADGE_SIGNING_KEY_MAINNET" : "BADGE_SIGNING_KEY";
  const keyFile = yetiNetwork === "mainnet" ? ".yeti-badge-key-mainnet" : ".yeti-badge-key";
  const configuredBadgeKey = (setting(env, keyName) ?? "").trim();
  if (configuredBadgeKey !== "" && !/^[0-9a-f]{64}$/.test(configuredBadgeKey)) {
    throw new Error(
      `cosmic-jump: COSMIC_JUMP_${keyName} must be 64 lowercase hex characters. ` +
        "It is the key that signs the note saying a wallet may mint a badge; only its public " +
        "half is ever written down.",
    );
  }
  let badgeSigningSeed: Uint8Array | null =
    configuredBadgeKey === "" ? null : new Uint8Array(Buffer.from(configuredBadgeKey, "hex"));
  if (badgeSigningSeed === null && !production) {
    try {
      const file = fileURLToPath(new URL(`../../../${keyFile}`, import.meta.url));
      const local = readFileSync(file, "utf8").trim();
      if (/^[0-9a-f]{64}$/.test(local)) badgeSigningSeed = new Uint8Array(Buffer.from(local, "hex"));
    } catch {
      // No local key: this server offers no mint, which is a working server.
    }
  }

  const summit = setting(env, "SUMMIT_METRES");
  const summitMetres = summit === undefined ? SUMMIT_METRES : Number(summit);
  if (!Number.isInteger(summitMetres) || summitMetres <= 0) {
    throw new Error("cosmic-jump: COSMIC_JUMP_SUMMIT_METRES must be a positive whole number of metres");
  }

  const clientDir = setting(env, "CLIENT_DIR") ?? "";

  const testModulesBundle = setting(env, "TEST_MODULES") ?? "";
  if (production && testModulesBundle !== "") {
    throw new Error(
      "cosmic-jump: refusing to start. COSMIC_JUMP_TEST_MODULES serves the test helper bundle for any " +
        ".ts request, which exists only so the browser suite can run against a production build. " +
        "It must never be set on a real server.",
    );
  }

  /**
   * The admin replay viewer's bundle (amendment 8.6.5). Explicit, like
   * `CLIENT_DIR`, and for the same reason: a server that served whatever
   * happened to be in `dist-admin` would serve a stale build after a failed
   * one. The Dockerfile sets it; a development server usually does not.
   */
  const adminBundle = (setting(env, "ADMIN_BUNDLE") ?? "").trim();

  const inviteCode = (setting(env, "INVITE_CODE") ?? "").trim();
  const adminCode = (setting(env, "ADMIN_CODE") ?? "").trim();

  /**
   * Off only when it is said so plainly. A misspelt value reads as "on",
   * because the harm runs one way: a play-test run wrongly left out of a
   * launch leaderboard is a missing row, and a launch leaderboard full of
   * play-test runs is the thing decision E exists to prevent.
   */
  const playtestSetting = (setting(env, "PLAYTEST") ?? "").trim().toLowerCase();
  const playtest = !(playtestSetting === "0" || playtestSetting === "false" || playtestSetting === "off");

  const port = Number(setting(env, "PORT") ?? 8787);
  if (!Number.isInteger(port) || port <= 0 || port > 65_535) {
    throw new Error("cosmic-jump: COSMIC_JUMP_PORT must be a whole number between 1 and 65535");
  }

  return {
    production,
    // A container's port is published by the host, which reaches it over the
    // container network rather than over loopback: a server bound to
    // 127.0.0.1 in production is a server nothing can connect to. Everywhere
    // else loopback stays the default, so a dev run is not on the network.
    host: setting(env, "HOST") ?? (production ? "0.0.0.0" : "127.0.0.1"),
    port,
    databasePath,
    clientDir: clientDir === "" ? null : clientDir,
    testModulesBundle: testModulesBundle === "" ? null : testModulesBundle,
    adminBundle: adminBundle === "" ? null : adminBundle,
    inviteCode: inviteCode === "" ? null : inviteCode,
    adminCode: adminCode === "" ? null : adminCode,
    playtest,
    serverSecret,
    summitMetres,
    signingSeed,
    badgeSigningSeed,
    yetiNetwork,
  };
};
