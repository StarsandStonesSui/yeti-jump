/**
 * Linking a Sui wallet to a player (amendment 7.1).
 *
 * **Nothing here touches the climb.** No rule, no constant, no hash. A player
 * who never connects a wallet never reaches any of this code, and a player who
 * does gets one row in `wallet_links` and nothing else. §7.1.4 is explicit
 * that the anonymous player token of amendment 4.1.11 stays the identity and a
 * wallet is attached beside it, so no run, no board and no personal best moves.
 *
 * **No transaction, and no gas.** The wallet signs a personal message. The
 * address needs no balance, nothing is submitted anywhere, and the server's
 * own Sui key is not involved - it is not even loaded (§7.7.3).
 */
import {
  type WalletChallengeResponse,
  WALLET_CHALLENGE_TTL_MS,
  WALLET_SESSION_MAX_MS,
  WALLET_SESSION_TTL_MS,
  type WalletLinkRequest,
  type WalletLinkResponse,
  type WalletRejection,
  type WalletSessionResponse,
  type WalletSessionState,
  type WalletState,
} from "@cosmic-jump/shared";
import type Database from "better-sqlite3";
import { createHash, randomBytes } from "node:crypto";
import { issuePlayerToken } from "./runs.js";

/**
 * Whether `signature` is a valid signature over `message` **by `address`**.
 *
 * It is a parameter rather than a direct call so that a test can supply an
 * offline check over a key it holds, and so that the one call that talks to a
 * Sui node lives in exactly one place. It must never throw: a check that
 * cannot reach the network answers `false`, and the route turns that into a
 * refusal rather than a crash.
 */
export type SignatureCheck = (
  message: Uint8Array,
  signature: string,
  address: string,
) => Promise<boolean>;

/**
 * The real check, against a Sui node.
 *
 * **Two things here are the security of this feature**, and both were nearly
 * got wrong (amendment 7.1.2):
 *
 * - **`address` is passed.** Without it the SDK verifies that the signature is
 *   well formed and *not* that it came from the address being claimed, so
 *   every signature anyone could make would pass. An attacker would sign the
 *   challenge with their own key and present somebody else's address.
 * - **A client is passed, rather than `offline: true`.** Offline verification
 *   cannot verify zkLogin signatures - it throws on them - and cannot check
 *   address aliases. Since §7.1.3 wants signing in with Google to work, going
 *   offline would reject exactly the players it is meant to serve.
 *
 * The import is dynamic so that the Sui SDK is loaded only by a server that
 * actually links wallets. Every unit test injects its own check and never
 * reaches this.
 */
export const nodeSignatureCheck = (network: string, baseUrl: string): SignatureCheck => {
  // Built once, on the first link, and reused.
  let client: unknown = null;
  return async (message, signature, address) => {
    try {
      const [{ SuiGrpcClient }, { isValidPersonalMessageSignature }] = await Promise.all([
        import("@mysten/sui/grpc"),
        import("@mysten/sui/verify"),
      ]);
      client ??= new SuiGrpcClient({ network: network as "testnet" | "mainnet", baseUrl });
      return await isValidPersonalMessageSignature(message, signature, {
        client: client as never,
        address,
      });
    } catch {
      // A network error, or a signature the node could not make sense of.
      // Neither is proof of ownership, so neither links a wallet.
      return false;
    }
  };
};

/**
 * The Yeti sign-in's check (Y3, amendment 8 §8.9.5, open question 22).
 *
 * **Offline for an ordinary wallet signature**, which needs no node: Ed25519,
 * secp256k1 and secp256r1 signatures are checked here, against the address
 * claimed, so a public node rate-limiting this server cannot stop a player
 * signing in. **A zkLogin signature still goes to the node**, because only the
 * node can check one, and a multisig too. Same rules as `nodeSignatureCheck`:
 * `address` is always passed, and it never throws.
 */
export const yetiSignatureCheck = (network: string, baseUrl: string): SignatureCheck => {
  const online = nodeSignatureCheck(network, baseUrl);
  return async (message, signature, address) => {
    let scheme = "";
    try {
      const { parseSerializedSignature } = await import("@mysten/sui/cryptography");
      scheme = parseSerializedSignature(signature).signatureScheme;
    } catch {
      return false;
    }
    if (scheme !== "ED25519" && scheme !== "Secp256k1" && scheme !== "Secp256r1") {
      return await online(message, signature, address);
    }
    try {
      const { isValidPersonalMessageSignature } = await import("@mysten/sui/verify");
      return await isValidPersonalMessageSignature(message, signature, { offline: true, address });
    } catch {
      return false;
    }
  };
};

interface ChallengeRow {
  purpose: ChallengePurpose;
  nonce: string;
  player_token: string;
  address: string;
  issued_at: number;
  expires_at: number;
  used_at: number | null;
}

interface LinkRow {
  address: string;
  player_token: string;
  linked_at: number;
}

interface SessionRow {
  token: string;
  address: string;
  player_token: string;
  issued_at: number;
  expires_at: number;
  last_used_at: number;
}

/**
 * The text the wallet is asked to sign.
 *
 * **Rebuilt from what the server stored, never taken from the request.** The
 * client sends a nonce and a signature; the message those were made over is
 * the server's own, reconstructed from the row. A client that could choose the
 * signed text could choose to have the player sign something else entirely.
 *
 * It is readable on purpose (§7.1.2). A player trained to sign opaque blobs
 * has been trained in the habit every wallet-draining site depends on, so this
 * says who is asking, which address is being linked, when it expires, and that
 * it moves nothing.
 */
export const challengeMessage = (address: string, nonce: string, expiresAt: number): string =>
  [
    "Cosmic Jump - link your wallet",
    "",
    `Address: ${address}`,
    `Nonce: ${nonce}`,
    `Expires: ${new Date(expiresAt).toISOString()}`,
    "",
    "Signing this proves you own this wallet.",
    "It is not a transaction, it costs no gas, and it moves nothing.",
  ].join("\n");

/**
 * What a challenge is for. A link is Cosmic Jump's optional attribute
 * (amendment 7.1.4); a session is a Yeti Jump sign-in (amendment 8.1).
 *
 * Stored with the challenge, and checked when it is answered (Y3, the
 * wallet-safety review's finding 5): a signature the player gave to link a
 * wallet cannot be spent signing them in, nor the other way round.
 */
export type ChallengePurpose = "link" | "session";

/** Which site and network a Yeti sign-in names. */
export interface SignInWording {
  /** The site's host as a player sees it in the address bar. */
  readonly site: string;
  /** The network Yeti Jump's badges are on. */
  readonly network: "testnet" | "mainnet";
}

export const DEFAULT_SIGN_IN_WORDING: SignInWording = { site: "cosmicjump.xyz", network: "testnet" };

/**
 * The Yeti Jump sign-in message (Y3, the wallet-safety review's finding 5).
 *
 * Cosmic Jump's link message above is unchanged, because the Y3 brief keeps
 * Cosmic Jump's Connect wallet exactly as it is. This one carries more,
 * because it is the one a wallet holding real money is asked to sign once Yeti
 * Jump is on Mainnet:
 *
 * - **the site**, so a player shown this text on any other site can see it is
 *   not that site's to ask for - the server fixes it, never the request;
 * - **the network**, so a Testnet sign-in and a Mainnet one read differently;
 * - **what signing does**, in words, and what it does not.
 */
export const signInMessage = (
  wording: SignInWording,
  address: string,
  nonce: string,
  expiresAt: number,
): string =>
  [
    "Yeti Jump - sign in",
    "",
    `Site: ${wording.site}`,
    `Network: Sui ${wording.network === "mainnet" ? "Mainnet" : "Testnet"}`,
    `Address: ${address}`,
    `Nonce: ${nonce}`,
    `Expires: ${new Date(expiresAt).toISOString()}`,
    "",
    "Signing this proves you own this wallet and signs you in to Yeti Jump.",
    "It is not a transaction, it costs no gas, and it moves nothing.",
    `Only sign it on ${wording.site}.`,
  ].join("\n");

/** The text for a challenge row, by what it is for. */
const messageFor = (
  purpose: ChallengePurpose,
  wording: SignInWording,
  address: string,
  nonce: string,
  expiresAt: number,
): string =>
  purpose === "session"
    ? signInMessage(wording, address, nonce, expiresAt)
    : challengeMessage(address, nonce, expiresAt);

/**
 * What the database keeps of a session token (Y3, the wallet-safety review's
 * finding 8): its SHA-256, so a copy of the database - a backup, a download
 * for the admin page - holds no token that signs anybody in. The `h:` prefix
 * tells a hashed row from one written before this change, which the database
 * rehashes once, when it opens.
 */
export const sessionKey = (token: string): string =>
  `h:${createHash("sha256").update(token).digest("hex")}`;

/**
 * Addresses are compared lower-case throughout.
 *
 * Wallets differ on how they print an address, and two spellings of one
 * address becoming two linked wallets would quietly break the one-per-player
 * rule that the database's own constraints are there to keep.
 */
const normalise = (address: string): string => address.trim().toLowerCase();

export class Wallets {
  private readonly wording: SignInWording;
  private readonly sessionCheck: SignatureCheck;

  constructor(
    private readonly db: Database.Database,
    private readonly check: SignatureCheck,
    /** Injected so a test can move time without waiting for it. */
    private readonly now: () => number = () => Date.now(),
    options: {
      /** The site and network a Yeti sign-in names. */
      readonly wording?: SignInWording;
      /**
       * The check for a Yeti sign-in, against Yeti Jump's own network, which
       * at Y3 is no longer Cosmic Jump's. The link check when absent.
       */
      readonly sessionCheck?: SignatureCheck;
    } = {},
  ) {
    this.wording = options.wording ?? DEFAULT_SIGN_IN_WORDING;
    this.sessionCheck = options.sessionCheck ?? check;
    // Session rows written before tokens were hashed: hashed once, here, so
    // nobody signed in is signed out by the change.
    const plain = db
      .prepare("SELECT token FROM wallet_sessions WHERE token NOT LIKE 'h:%'")
      .all() as { token: string }[];
    if (plain.length > 0) {
      const rehash = db.prepare("UPDATE wallet_sessions SET token = ? WHERE token = ?");
      db.transaction(() => {
        for (const { token } of plain) rehash.run(sessionKey(token), token);
      })();
    }
  }

  /** What this player has linked, if anything. */
  state(playerToken: string): WalletState {
    const row = this.db
      .prepare("SELECT address, player_token, linked_at FROM wallet_links WHERE player_token = ?")
      .get(playerToken) as LinkRow | undefined;
    if (row === undefined) return { address: null, linkedAt: null };
    return { address: row.address, linkedAt: row.linked_at };
  }

  /**
   * Issues a challenge for this player and this address.
   *
   * Any challenge this player already holds is spent first. A player who
   * clicks Connect twice should not end up with two live challenges, either of
   * which would link a wallet.
   */
  challenge(
    token: string | null,
    address: string,
    purpose: ChallengePurpose = "link",
  ): WalletChallengeResponse {
    const at = this.now();
    const expiresAt = at + WALLET_CHALLENGE_TTL_MS;
    const nonce = randomBytes(32).toString("hex");
    const claimed = normalise(address);
    // A player who has not climbed yet has no token (amendment 4.1.11 issues
    // it on the first `open`), and wanting to connect a wallet before the
    // first climb is ordinary. The same function `open` uses mints it.
    const playerToken = token ?? issuePlayerToken();

    this.db
      .prepare("UPDATE wallet_challenges SET used_at = ? WHERE player_token = ? AND used_at IS NULL")
      .run(at, playerToken);
    this.db
      .prepare(
        `INSERT INTO wallet_challenges (nonce, player_token, address, issued_at, expires_at, used_at, purpose)
         VALUES (?, ?, ?, ?, ?, NULL, ?)`,
      )
      .run(nonce, playerToken, claimed, at, expiresAt, purpose);

    // Old rows, swept on the way past: a challenge an hour dead is of no use
    // to anyone, and this is the only place that needs to care.
    this.db.prepare("DELETE FROM wallet_challenges WHERE expires_at < ?").run(at - 60 * 60 * 1000);

    return {
      playerToken,
      nonce,
      message: messageFor(purpose, this.wording, claimed, nonce, expiresAt),
      expiresAt,
    };
  }

  /**
   * The whole of answering a challenge: the four checks, the signature, and
   * spending the nonce. Shared by `link` and `session` (amendment 8.1.2), so
   * that the security of the two can never drift apart.
   *
   * The order of the checks is deliberate: everything that can be decided from
   * the database is decided before the signature is checked, because the
   * signature check is the one step that may touch the network. `extra` is
   * where a caller adds its own database check - `link` has one, `session`
   * deliberately has none - and it runs in that same window, before the
   * network.
   */
  private async consume(
    purpose: ChallengePurpose,
    playerToken: string,
    request: WalletLinkRequest,
    extra?: (address: string) => WalletRejection | null,
  ): Promise<{ ok: true; address: string; at: number } | { ok: false; rejection: WalletRejection }> {
    const refuse = (rejection: WalletRejection): { ok: false; rejection: WalletRejection } => ({
      ok: false,
      rejection,
    });
    const at = this.now();

    const row = this.db
      .prepare(
        `SELECT nonce, player_token, address, issued_at, expires_at, used_at, purpose
         FROM wallet_challenges WHERE nonce = ?`,
      )
      .get(request.nonce) as ChallengeRow | undefined;

    // A nonce belonging to another player is "no such challenge" to this one,
    // deliberately: the answer must not confirm that somebody else holds it.
    if (row === undefined || row.player_token !== playerToken) return refuse("NO_CHALLENGE");
    // A challenge issued to link a wallet does not sign anybody in, and the
    // other way round: to this route, it is not a challenge at all.
    if (row.purpose !== purpose) return refuse("NO_CHALLENGE");
    if (row.used_at !== null) return refuse("CHALLENGE_USED");
    if (at > row.expires_at) return refuse("CHALLENGE_EXPIRED");

    // The address is the challenge's, not the request's. A request naming a
    // different address is answering a challenge that was never issued.
    const address = row.address;
    if (normalise(request.address) !== address) return refuse("NO_CHALLENGE");

    const objection = extra?.(address) ?? null;
    if (objection !== null) return refuse(objection);

    const message = new TextEncoder().encode(
      messageFor(purpose, this.wording, address, row.nonce, row.expires_at),
    );
    const check = purpose === "session" ? this.sessionCheck : this.check;
    const valid = await check(message, request.signature, address);

    // Spent either way. A challenge that survived a failed attempt would let
    // an attacker keep trying signatures against one nonce.
    this.db.prepare("UPDATE wallet_challenges SET used_at = ? WHERE nonce = ?").run(at, row.nonce);

    if (!valid) return refuse("BAD_SIGNATURE");
    return { ok: true, address, at };
  }

  /** Checks a signature and links the address (amendment 7.1.4). */
  async link(playerToken: string, request: WalletLinkRequest): Promise<WalletLinkResponse> {
    const answered = await this.consume("link", playerToken, request, (address) => {
      const taken = this.db
        .prepare("SELECT player_token FROM wallet_links WHERE address = ?")
        .get(address) as LinkRow | undefined;
      return taken !== undefined && taken.player_token !== playerToken ? "ADDRESS_TAKEN" : null;
    });
    if (!answered.ok) return { ok: false, rejection: answered.rejection };
    const { address, at } = answered;

    // A player has at most one wallet and may change it (§7.1.4), so the old
    // link goes before the new one lands. Both statements are one transaction:
    // a player left with no link because the second failed would have lost
    // their wallet to a crash.
    this.db.transaction(() => {
      this.db.prepare("DELETE FROM wallet_links WHERE player_token = ?").run(playerToken);
      this.db
        .prepare("INSERT INTO wallet_links (address, player_token, linked_at) VALUES (?, ?, ?)")
        .run(address, playerToken, at);
    })();

    return { ok: true, state: { address, linkedAt: at } };
  }

  /**
   * Disconnects. It is a disconnect, not a deletion: every run, every rank and
   * every point stays exactly where it was, because none of it was ever keyed
   * on the wallet (§7.1.4).
   */
  unlink(playerToken: string): WalletState {
    this.db.prepare("DELETE FROM wallet_links WHERE player_token = ?").run(playerToken);
    return { address: null, linkedAt: null };
  }

  /* -------------------------------- Yeti sessions (amendment 8.1) */

  /**
   * Checks a signature and opens a **session** for the address.
   *
   * The same signed-message check as `link`, through the same `consume`, and
   * then one row in `wallet_sessions`. Three things make it a different thing
   * from a link, and all three are §8.1.4:
   *
   * - **It writes no `wallet_links` row.** A Yeti run is keyed on the address,
   *   so there is nothing for a link to add.
   * - **There is no `ADDRESS_TAKEN`.** A wallet may hold as many sessions as
   *   it has devices, which is what makes "signed in on a new device" work.
   * - **It is a credential with an expiry**, where a link is a fact with no
   *   end.
   */
  async session(
    playerToken: string,
    request: WalletLinkRequest,
  ): Promise<WalletSessionResponse> {
    const answered = await this.consume("session", playerToken, request);
    if (!answered.ok) return { ok: false, rejection: answered.rejection };
    const { address, at } = answered;

    const token = randomBytes(32).toString("hex");
    const expiresAt = at + WALLET_SESSION_TTL_MS;
    this.db
      .prepare(
        `INSERT INTO wallet_sessions
           (token, address, player_token, issued_at, expires_at, last_used_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(sessionKey(token), address, playerToken, at, expiresAt, at);

    // Dead sessions, swept on the way past: a session a month past its expiry
    // is of no use to anyone, and this is the only place that needs to care.
    this.db
      .prepare("DELETE FROM wallet_sessions WHERE expires_at < ?")
      .run(at - WALLET_SESSION_TTL_MS);

    return { ok: true, session: { token, address, expiresAt } };
  }

  /**
   * The address a session token signs in, or null, **sliding its expiry**
   * forward as it goes (amendment 8.1.1).
   *
   * Thirty days from last use, capped at ninety from sign-in, so a player who
   * climbs is never asked to sign again and a device that stopped being used
   * stops working. The cap is why `issued_at` is kept.
   *
   * Null for a token that never existed, has expired or was signed out - one
   * answer for the three, because the client does the same thing about all
   * three, and because telling them apart would tell a guesser which tokens
   * once existed.
   */
  resolve(token: string | null | undefined): string | null {
    if (token === null || token === undefined || token === "") return null;
    const row = this.db
      .prepare(
        `SELECT token, address, player_token, issued_at, expires_at, last_used_at
         FROM wallet_sessions WHERE token = ?`,
      )
      .get(sessionKey(token)) as SessionRow | undefined;
    if (row === undefined) return null;

    const at = this.now();
    if (at > row.expires_at) return null;

    const slid = Math.min(at + WALLET_SESSION_TTL_MS, row.issued_at + WALLET_SESSION_MAX_MS);
    // Only ever forward. `Math.min` with the cap can return a time earlier
    // than the expiry already stored, once a session is inside its last
    // thirty days, and an expiry that walked backwards on every request would
    // be a session that expired sooner for being used.
    const expiresAt = Math.max(slid, row.expires_at);
    this.db
      .prepare("UPDATE wallet_sessions SET last_used_at = ?, expires_at = ? WHERE token = ?")
      .run(at, expiresAt, row.token);
    return row.address;
  }

  /** What a client's stored token is still worth, for the page to show. */
  sessionState(token: string | null | undefined): WalletSessionState {
    const address = this.resolve(token);
    if (address === null) return { address: null, expiresAt: null };
    const row = this.db
      .prepare("SELECT expires_at FROM wallet_sessions WHERE token = ?")
      .get(sessionKey(token as string)) as { expires_at: number } | undefined;
    return { address, expiresAt: row?.expires_at ?? null };
  }

  /**
   * Signs out one device.
   *
   * **This device only.** A player with a phone and a laptop who signs out of
   * the laptop is still signed in on the phone, which is what a session per
   * device means. Every run they have made is untouched: the runs belong to
   * the address, not to the session.
   */
  endSession(token: string | null | undefined): WalletSessionState {
    if (token !== null && token !== undefined && token !== "") {
      this.db.prepare("DELETE FROM wallet_sessions WHERE token = ?").run(sessionKey(token));
    }
    return { address: null, expiresAt: null };
  }
}
