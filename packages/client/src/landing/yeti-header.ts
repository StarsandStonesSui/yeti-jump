/**
 * The Yeti pages' header: the API they talk to, and Connect wallet
 * (amendment 8.4).
 *
 * Shared by the landing page and the profile page, because they have the same
 * header and must have the same session: connect on either one, press Play,
 * and the game already knows. **Cosmic Jump's landing page imports none of
 * this** - it is reached only from the two Yeti entry points.
 *
 * Every page that uses it needs nothing of the reader: the button is an offer,
 * and everything else on these pages works without it (§8.1.5).
 */
import { Api } from "../api.js";
import { STORAGE_KEYS, migrateStorage } from "../storage.js";
import { WalletButton } from "../wallet.js";

/**
 * The rename's storage migration, before anything reads a key.
 *
 * The same first statement the game page runs, and for the same reason: a
 * returning play-tester whose keys are still `sui-jump:*` must not be handed a
 * brand-new player token by whichever page they happened to open first.
 */
migrateStorage();

const read = (key: string): string => {
  try {
    return localStorage.getItem(key) ?? "";
  } catch {
    // A browser refusing storage still reads these pages.
    return "";
  }
};

const write = (key: string, value: string): void => {
  try {
    if (value === "") localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // As above: the session then lasts as long as the page is open.
  }
};

/** An API client holding whatever this device has: the code, and the session. */
export const yetiApi = (): Api => {
  const api = new Api();
  api.setInviteCode(read(STORAGE_KEYS.invite));
  api.setSessionToken(read(STORAGE_KEYS.yetiSession));
  return api;
};

const find = <T extends Element>(selector: string): T | null =>
  document.querySelector<T>(selector);

export interface HeaderWalletOptions {
  /**
   * Called with the signed-in address, or "" when nobody is. Called once the
   * server has answered, so it is the server's word rather than storage's.
   */
  readonly onSession?: (address: string) => void;
}

/**
 * Connect wallet in the header, in `"session"` mode.
 *
 * The same button the game's start screen has, signing the same readable
 * message and keeping the session under the same name in `localStorage`, so
 * the two pages and the game are one sign-in. dApp Kit is still loaded only
 * when the button is pressed, so a visitor who never connects downloads no
 * wallet stack to read a page.
 *
 * A server with no session routes hides the block outright - a server built
 * before Y1, a development run, and the browser suite's fake (§8.1.3).
 */
export const mountHeaderWallet = (api: Api, options: HeaderWalletOptions = {}): void => {
  const root = find<HTMLElement>("#wallet");
  const connect = find<HTMLButtonElement>("#wallet-connect");
  const choices = find<HTMLElement>("#wallet-choices");
  const linked = find<HTMLElement>("#wallet-linked");
  const address = find<HTMLElement>("#wallet-address");
  const disconnect = find<HTMLButtonElement>("#wallet-disconnect");
  const status = find<HTMLElement>("#wallet-status");
  const myProfile = find<HTMLAnchorElement>("#my-profile");
  if (
    root === null ||
    connect === null ||
    choices === null ||
    linked === null ||
    address === null ||
    disconnect === null ||
    status === null
  ) {
    return;
  }

  /** Where "My profile" points, once a wallet is connected (amendment 8.5). */
  const showProfile = (signedIn: string): void => {
    if (myProfile === null) return;
    if (signedIn === "") {
      myProfile.hidden = true;
      myProfile.removeAttribute("href");
      return;
    }
    myProfile.href = `/yeti/player/${encodeURIComponent(signedIn)}`;
    myProfile.hidden = false;
  };

  let playerToken = read(STORAGE_KEYS.player) === "" ? null : read(STORAGE_KEYS.player);

  const button = new WalletButton(
    { root, connect, choices, linked, address, disconnect, status },
    {
      api,
      token: () => playerToken,
      onToken: (token) => {
        if (token === playerToken) return;
        playerToken = token;
        write(STORAGE_KEYS.player, token);
      },
      // A Yeti session, never a link: the same signature, answered with the
      // session a climb needs (amendment 8.1.2).
      mode: "session",
      onSession: (session) => {
        api.setSessionToken(session?.token ?? "");
        write(STORAGE_KEYS.yetiSession, session?.token ?? "");
        showProfile(session?.address ?? "");
        options.onSession?.(session?.address ?? "");
      },
      onSessionRoutes: (available) => {
        root.hidden = !available;
      },
    },
  );
  void button.show().catch(() => undefined);
};
