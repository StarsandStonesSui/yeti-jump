/**
 * The Connect wallet button on the start screen (amendment 7.1, Phase 4A
 * milestone 2).
 *
 * **Connecting changes nothing about play.** It opens no run, submits nothing,
 * alters no rule and touches no board. A player who never presses it sees a
 * game identical to the one before Phase 4, and a player who does gets a
 * shortened address and a Disconnect link.
 *
 * **dApp Kit is loaded only when the button is pressed.** It is a large
 * dependency and the overwhelming majority of a play-test's visitors will
 * never connect a wallet; making all of them download a wallet stack to climb
 * a column would be a cost paid by everyone for a feature used by few. The
 * dynamic `import()` puts it in a chunk of its own, so the start screen is as
 * heavy as it was yesterday until somebody asks for it.
 *
 * **Nothing here can break the climb.** Every path is wrapped: a wallet that
 * refuses, a server that cannot be reached, an extension that throws on load.
 * The worst outcome is a line of text under the button.
 */
import { shortAddress, type WalletState } from "@cosmic-jump/shared";
import type { Api } from "./api.js";
import { COSMIC_NETWORK, nodeFor, type SuiNetwork, yetiNetwork } from "./network.js";

/**
 * Slush first (the brief), then everything else the player has, in the order
 * the wallet standard reported them.
 */
const SLUSH = "slush";
const slushFirst = <T extends { name: string }>(wallets: readonly T[]): T[] =>
  [...wallets].sort((a, b) => {
    const aSlush = a.name.toLowerCase().includes(SLUSH) ? 0 : 1;
    const bSlush = b.name.toLowerCase().includes(SLUSH) ? 0 : 1;
    return aSlush - bSlush;
  });

/**
 * `0x1234…cdef`. It now lives in `shared`, because the server needs the same
 * string for a board row (amendment 8.3) and one address must not have two
 * spellings on one page. Re-exported here so nothing that already imported it
 * from this module has to change.
 */
export { shortAddress } from "@cosmic-jump/shared";

/** What the player is told when a link is refused. One line, no jargon. */
const REFUSALS: Record<string, string> = {
  NO_CHALLENGE: "That request has gone stale. Try connecting again.",
  CHALLENGE_USED: "That request was already used. Try connecting again.",
  CHALLENGE_EXPIRED: "That took too long. Try connecting again.",
  BAD_SIGNATURE: "That signature did not match the wallet. Nothing was linked.",
  ADDRESS_TAKEN: "That wallet is already linked to another player here.",
};

export interface WalletUi {
  /** The whole block, hidden when the server has no wallet routes. */
  readonly root: HTMLElement;
  /** Connect, when nothing is linked. */
  readonly connect: HTMLButtonElement;
  /** Where the wallets to choose from are listed. */
  readonly choices: HTMLElement;
  /** The linked address, shown shortened. */
  readonly linked: HTMLElement;
  readonly address: HTMLElement;
  readonly disconnect: HTMLButtonElement;
  /** One line of status, announced to a screen reader. */
  readonly status: HTMLElement;
}

export interface WalletOptions {
  readonly api: Api;
  /** The player token, or null when there is not one yet. */
  readonly token: () => string | null;
  /** Called when the server issues a token, so the page can store it. */
  readonly onToken: (token: string) => void;
  /**
   * What connecting a wallet is for on this page (amendment 8.1).
   *
   * - **`link`** is Cosmic Jump's, and is what this button has always done:
   *   amendment 7.1.4's optional attribute of a player token. It changes
   *   nothing about play.
   * - **`session`** is Yeti Jump's. The same signature, answered with a
   *   session, because a Yeti climb needs one. It writes no link, so a wallet
   *   can be signed in on as many devices as the player has (§8.1.4).
   *
   * Absent is `link`, so nothing about Cosmic Jump's button changes.
   */
  readonly mode?: "link" | "session";
  /**
   * Called when a session begins, ends or is found to have expired, with the
   * address or null. Only in `session` mode. The page stores the token,
   * tells the API about it, and decides whether Climb is available.
   */
  readonly onSession?: (session: { token: string; address: string } | null) => void;
  /**
   * Whether this server can sign a wallet in at all, told once when the page
   * asks (amendment 8.1.3).
   *
   * False means the wallet routes answered 404: a server built before Y1, a
   * development run, or the browser suite's fake. Such a server **does not
   * refuse a Yeti climb either** - it cannot check a session, so requiring one
   * would make the climb impossible rather than gated - and the page has to
   * agree with it, or the Climb button would be disabled on a server that
   * would have allowed the climb.
   */
  readonly onSessionRoutes?: (available: boolean) => void;
  /**
   * The address this page is connected as, or null, told whenever it changes.
   *
   * Session mode already reports one through `onSession`; this reports **both**
   * modes, so Cosmic Jump's optional link has somewhere to be read from too.
   * The game-over side panel is what wants it: a small profile card for a
   * player who has connected a wallet, and nothing at all for one who has not
   * (the desktop panels brief, item 4).
   *
   * It changes nothing about play, and it is the address the server said is
   * linked - not one read out of a wallet extension.
   */
  readonly onAddress?: (address: string | null) => void;
}

/** The parts of dApp Kit this module uses, named so nothing here is `any`. */
interface UiWallet {
  name: string;
  icon?: string;
}
interface Connection {
  account: { address: string } | null;
  isConnected: boolean;
}
interface DAppKit {
  connectWallet(args: { wallet: UiWallet }): Promise<unknown>;
  disconnectWallet(): Promise<void>;
  signPersonalMessage(args: { message: Uint8Array }): Promise<{ signature: string }>;
  stores: {
    $wallets: { get(): readonly UiWallet[] };
    $connection: { get(): Connection };
  };
}

export class WalletButton {
  private kit: DAppKit | null = null;
  private busy = false;

  constructor(
    private readonly ui: WalletUi,
    private readonly options: WalletOptions,
  ) {
    ui.connect.addEventListener("click", () => void this.begin());
    ui.disconnect.addEventListener("click", () => void this.disconnect());
  }

  /**
   * Asks the server whether it links wallets at all, and what this player has.
   *
   * Called once as the start screen comes up. A server with no wallet routes
   * answers null and the whole block stays hidden, so an older server shows a
   * start screen with nothing new on it.
   */
  async show(): Promise<void> {
    /**
     * In session mode the question is a different one: not "what has this
     * player linked" but "is this device still signed in" (amendment 8.1.1).
     *
     * Reading the session also slides its expiry forward, which is what makes
     * thirty days mean thirty days from last use - so simply opening the page
     * keeps an active player signed in.
     */
    if (this.options.mode === "session") {
      const state = await this.options.api.sessionState();
      this.ui.root.hidden = state === null;
      this.options.onSessionRoutes?.(state !== null);
      if (state === null) return;
      this.render({ address: state.address, linkedAt: state.expiresAt });
      if (state.address === null) {
        // A token the server does not recognise any more. Dropping it here is
        // what stops a stale token being sent with every later request.
        this.options.onSession?.(null);
      } else {
        this.options.onSession?.({
          token: this.options.api.sessionToken,
          address: state.address,
        });
      }
      return;
    }

    const token = this.options.token();
    // With no token there is nothing to ask about, but the button is still
    // offered: the challenge route issues a token to a player who has none.
    if (token === null) {
      const available = await this.routesExist();
      this.ui.root.hidden = !available;
      if (available) this.render({ address: null, linkedAt: null });
      return;
    }
    const state = await this.options.api.walletState(token);
    this.ui.root.hidden = state === null;
    if (state !== null) this.render(state);
  }

  /**
   * Whether the server has the wallet routes, asked without a player token.
   *
   * A challenge is not requested to find out - that would mint a token for
   * somebody who has only looked at the start screen. The state route is a
   * read and creates nothing, so it is asked with a token nobody holds: a
   * server with the routes answers 200 and "no wallet", one without answers
   * 404, and that difference is the whole question.
   */
  private async routesExist(): Promise<boolean> {
    const probe = await this.options.api.walletState("0".repeat(32));
    return probe !== null;
  }

  private render(state: WalletState): void {
    const connected = state.address !== null;
    // One place to say what is connected, because every path that changes it
    // ends here: showing the page, linking, signing in and disconnecting.
    this.options.onAddress?.(state.address);
    this.ui.connect.hidden = connected;
    this.ui.linked.hidden = !connected;
    this.ui.choices.hidden = true;
    this.ui.choices.replaceChildren();
    if (state.address !== null) {
      this.ui.address.textContent = shortAddress(state.address);
      this.ui.address.title = state.address;
    }
  }

  private say(message: string): void {
    this.ui.status.textContent = message;
    this.ui.status.hidden = message === "";
  }

  /** Loads dApp Kit, once, on the first press. */
  private async load(): Promise<DAppKit | null> {
    if (this.kit !== null) return this.kit;
    try {
      const [{ createDAppKit }, { SuiGrpcClient }] = await Promise.all([
        import("@mysten/dapp-kit-core"),
        import("@mysten/sui/grpc"),
      ]);
      /**
       * A Yeti sign-in is on whatever network the page says Yeti Jump is on
       * (§8.9.5); Cosmic Jump's link stays on Testnet whatever Yeti does.
       * Session mode is Yeti's and only Yeti's (amendment 8.1).
       */
      const network: SuiNetwork = this.options.mode === "session" ? yetiNetwork() : COSMIC_NETWORK;
      this.kit = createDAppKit({
        networks: [network],
        defaultNetwork: network,
        createClient: (name: string) => new SuiGrpcClient({ network: name, baseUrl: nodeFor(network) }),
      }) as unknown as DAppKit;
      return this.kit;
    } catch {
      // A browser that cannot load it is a browser that cannot connect a
      // wallet, which is a thing to say rather than a thing to crash over.
      this.say("Wallets could not be loaded in this browser.");
      return null;
    }
  }

  /** Lists the wallets the player has, Slush first. */
  private async begin(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    this.say("");
    try {
      const kit = await this.load();
      if (kit === null) return;

      const wallets = slushFirst(kit.stores.$wallets.get());
      if (wallets.length === 0) {
        // The common case on a phone, and it is not a failure.
        this.say("No Sui wallet found in this browser. The game plays the same without one.");
        return;
      }

      this.ui.choices.replaceChildren(
        ...wallets.map((wallet) => {
          const button = document.createElement("button");
          button.type = "button";
          button.className = "wallet-choice";
          button.textContent = wallet.name;
          button.addEventListener("click", () => void this.connect(kit, wallet));
          return button;
        }),
      );
      this.ui.choices.hidden = false;
    } finally {
      this.busy = false;
    }
  }

  /** Connects, signs the server's challenge, and links. */
  private async connect(kit: DAppKit, wallet: UiWallet): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    this.ui.choices.hidden = true;
    this.say("Check your wallet…");
    try {
      await kit.connectWallet({ wallet });
      const address = kit.stores.$connection.get().account?.address ?? null;
      if (address === null) {
        this.say("That wallet did not share an account.");
        return;
      }

      const challenge = await this.options.api.walletChallenge(
        this.options.token(),
        address,
        this.options.mode === "session" ? "session" : "link",
      );
      if (challenge === null) {
        this.say("The server could not be reached. Nothing was linked.");
        return;
      }
      if (!readableChallenge(challenge.message, address)) {
        this.say("The server asked for an unexpected signature, so nothing was signed.");
        return;
      }
      // The server may have issued a token; keep it exactly as the one
      // `open` returns is kept.
      this.options.onToken(challenge.playerToken);

      this.say("Sign the message in your wallet. It costs nothing.");
      const { signature } = await kit.signPersonalMessage({
        message: new TextEncoder().encode(challenge.message),
      });

      /**
       * The same signature, answered differently (amendment 8.1.2).
       *
       * In session mode the server opens a session for the address and the
       * player can climb; in link mode it records the optional attribute
       * amendment 7.1.4 describes and nothing about play changes. One
       * signature, two things to do with it, and the player signs the same
       * readable message either way.
       */
      if (this.options.mode === "session") {
        const opened = await this.options.api.walletSession(challenge.playerToken, {
          address,
          signature,
          nonce: challenge.nonce,
        });
        if (opened === null) {
          this.say("The server could not be reached. You are not signed in.");
          return;
        }
        if (!opened.ok) {
          this.say(REFUSALS[opened.rejection] ?? "That wallet could not be signed in.");
          return;
        }
        // Which wallet signed in, so a mint asks that one (Y3, finding 3).
        try {
          localStorage.setItem("cosmic-jump:yeti-wallet", wallet.name);
        } catch {
          // Storage refused: a mint then asks when there is more than one wallet.
        }
        this.options.onSession?.({
          token: opened.session.token,
          address: opened.session.address,
        });
        this.render({ address: opened.session.address, linkedAt: opened.session.expiresAt });
        this.say("Signed in. You can climb now.");
        return;
      }

      const result = await this.options.api.walletLink(challenge.playerToken, {
        address,
        signature,
        nonce: challenge.nonce,
      });
      if (result === null) {
        this.say("The server could not be reached. Nothing was linked.");
        return;
      }
      if (!result.ok) {
        this.say(REFUSALS[result.rejection] ?? "That wallet could not be linked.");
        return;
      }

      this.render(result.state);
      this.say("Wallet connected. Your climbs are unchanged.");
    } catch {
      // A player who closed the wallet pop-up has not done anything wrong.
      this.say("That was cancelled. Nothing was linked.");
    } finally {
      this.busy = false;
    }
  }

  private async disconnect(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      if (this.options.mode === "session") {
        // This device only (amendment 8.1.4). A phone that is also signed in
        // stays signed in, and every run stays on the board: a Yeti run
        // belongs to the address, never to the session.
        await this.options.api.endSession();
        this.options.onSession?.(null);
      } else {
        const token = this.options.token();
        if (token !== null) await this.options.api.walletUnlink(token);
      }
      try {
        await this.kit?.disconnectWallet();
      } catch {
        // The link is the server's record; the wallet's own session going
        // away is a courtesy and must not fail the disconnect.
      }
      this.render({ address: null, linkedAt: null });
      this.say(
        this.options.mode === "session"
          ? "Signed out on this device. Every climb you have made is still yours."
          : "Wallet disconnected. Every climb you have made is still yours.",
      );
    } finally {
      this.busy = false;
    }
  }
}

/**
 * Whether the text the server asks a wallet to sign is the kind of text this
 * page expects (Y3, the wallet-safety review's finding 13).
 *
 * The page never signs a server's text blind: it must name the address just
 * connected and say it is not a transaction. A server that had been tampered
 * with and asked for anything else gets no signature, and the player is told.
 * This is the page's check; the wallet's own prompt, which shows the text, is
 * the player's.
 */
export const readableChallenge = (message: string, address: string): boolean => {
  const lines = message.split("\n");
  const named = lines.some((line) => line.toLowerCase() === `address: ${address.toLowerCase()}`);
  const harmless = lines.includes("It is not a transaction, it costs no gas, and it moves nothing.");
  const known = lines[0] === "Cosmic Jump - link your wallet" || lines[0] === "Yeti Jump - sign in";
  return named && harmless && known && message.length < 2000;
};
