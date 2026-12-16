/**
 * Which section of the site the game page is being played in (amendment 6).
 *
 * **One game, two front doors.** `/play` is Cosmic Jump and `/yeti/play` is Yeti
 * Jump, and they are the same page, the same bundle and the same simulation:
 * the server hands the identical `play.html` to both addresses. What differs
 * is three things, and they are all here:
 *
 * - **the climb**, and with it the leaderboard. Yeti Jump is `Mode.YETI`, so
 *   it opens runs in that climb and reads that climb's board. Cosmic Jump keeps
 *   its climb picker, because it has two climbs to choose between;
 * - **the cast**, which follows from the climb (`choosable`), so nothing here
 *   names a character;
 * - **the dressing**: the name, the wordmark, the colours and where "home"
 *   points.
 *
 * The edition is read from the address once, at start-up, and never changes
 * while the page is open. It is deliberately not a query parameter: a section
 * of a site is a path, a link to it is a link anyone can send, and a bookmark
 * to `/yeti` has to keep working.
 *
 * **Nothing in the simulation reads this.** An edition is not in the tape; the
 * climb is, and the climb is what a replay and a verifier are told.
 */
import { Mode } from "@cosmic-jump/core";

export interface Edition {
  /** `cosmic` or `yeti`. Also the value of `document.body.dataset.edition`. */
  readonly id: "cosmic" | "yeti";
  /** What this section is called, in headings, the tab and the share text. */
  readonly name: string;
  /** The climb its runs are opened in, and whose board it shows. */
  readonly climb: number;
  /**
   * Whether the climb is fixed. Cosmic Jump offers a choice of climbs and shows
   * the picker; Yeti Jump is one climb, so the picker is hidden rather than
   * shown with a single option, which is the same rule the character picker
   * has always followed.
   */
  readonly fixedClimb: boolean;
  /** Where the section's own landing page is. */
  readonly home: string;
  /** Where its game page is. */
  readonly play: string;
  /** The wordmark over its start screen. */
  readonly wordmark: string;
  /** The line under the wordmark on the start screen. */
  readonly lede: string;
  /**
   * Whether a climb here needs a signed-in wallet (amendment 8.1).
   *
   * Yeti Jump does: every Yeti run belongs to a wallet, so a climb begins
   * with one or it does not begin. Cosmic Jump does not, and connecting a
   * wallet there changes nothing about play (amendment 7.1).
   *
   * **The server decides, and this is the client's copy of the decision** -
   * `WALLET_CLIMBS` in the verifier is what actually refuses a climb. This
   * exists so the player is asked **before** the climb starts rather than
   * being refused after pressing Climb, which is the ground rule.
   */
  readonly requiresWallet: boolean;
}

const COSMIC: Edition = {
  id: "cosmic",
  name: "Cosmic Jump",
  climb: Mode.CLASSIC,
  fixedClimb: false,
  home: "/",
  play: "/play",
  wordmark: "/brand/logo-bounce.svg",
  lede: "Every climb is its own column. Go as high as you can.",
  requiresWallet: false,
};

const YETI: Edition = {
  id: "yeti",
  name: "Yeti Jump",
  climb: Mode.YETI,
  fixedClimb: true,
  home: "/yeti",
  play: "/yeti/play",
  wordmark: "/brand/yeti/logo-bounce.svg",
  lede: "Lofi the Yeti climbs. Pack a snowball and go.",
  // Amendment 8: the hackathon climb belongs to wallets.
  requiresWallet: true,
};

/** Every edition, so a page can look one up without knowing the list. */
export const EDITIONS: readonly Edition[] = [COSMIC, YETI];

/**
 * The edition an address belongs to.
 *
 * `/yeti`, `/yeti/`, `/yeti/play` and anything else under `/yeti/` is Yeti
 * Jump; everything else is Cosmic Jump. Matching the **first path segment**
 * rather than a prefix is what keeps a future `/yetis-and-friends` from
 * quietly becoming part of the hackathon section.
 */
export const editionOf = (pathname: string): Edition => {
  const first = pathname.split("/").filter(Boolean)[0] ?? "";
  return first === "yeti" ? YETI : COSMIC;
};

/** The edition this page is. Read once; a section cannot change under you. */
export const EDITION: Edition = editionOf(
  typeof location === "undefined" ? "/" : location.pathname,
);
