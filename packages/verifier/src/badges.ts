/**
 * The badges, and the one of them that is a secret (amendment 8.7).
 *
 * **This file is the only place either badge is named, and it is in the
 * verifier.** Nothing here is in `@cosmic-jump/shared`, which is bundled, and
 * nothing here is in `packages/client`. The client is handed a list of
 * trophies to draw and holds no list of its own: it does not know how many
 * badges exist, what they are called or what they look like, so a slot a
 * wallet has not earned is not hidden from the page - the page was never told
 * about it.
 *
 * The owner's instruction, in full: nothing a player can see before they reach
 * the summit may mention the Summit badge, its name, its art or how to earn
 * it. §8.7.1 lists every place it could leak and how each is closed; §8.7.2
 * says plainly which leaks cannot be closed, and the first mint is the one
 * that ends the secret. What the secrecy buys is that no player learns of the
 * badge **from the game** before earning it.
 *
 * **The Yeti Climber badge is not secret** (§8.7.3). It is described openly,
 * in its locked slot, with the progress towards it, because it is the badge
 * that tells a new player there is something to earn. It lives here beside the
 * other one so that the cabinet has one source rather than two, and so that
 * the page stays a renderer.
 *
 * **Nothing here mints anything.** Y1 has no contract and no transaction; the
 * Mint button says minting opens soon. Y2 publishes the types on Testnet.
 */
import { createHmac } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { YetiTrophy } from "@cosmic-jump/shared";

/** Ten verified Yeti runs earns the Yeti Climber badge (the owner's decision). */
export const CLIMBER_RUNS = 10;

/**
 * The art's addresses are derived from the server's secret, so that neither
 * can be guessed from the other and neither is in any build.
 *
 * A label of its own, not one of the six frozen ones: nothing is stored
 * against these, so they can change if they ever have to. They are addresses,
 * not identities.
 */
const ART_LABEL = "cosmic-jump/yeti-badge-art/v1";

interface Slot {
  /** The page's own ordering key. It reaches a browser only with the slot. */
  readonly slot: string;
  readonly name: string;
  /** What it is and how it is earned, in one line. */
  readonly how: string;
  /** The file the owner's art will be, when it exists (§8.8). */
  readonly file: string;
  /** The placeholder served until it does. */
  readonly placeholder: string;
}

/**
 * A placeholder, in the section's own ice and snow.
 *
 * Drawn here rather than copied from `assets/raw`, which is never modified and
 * never served, and deliberately **not** put anywhere the asset pipeline can
 * reach: a processed badge inside `packages/client/public` would be published
 * by the pipeline doing exactly what it is for (§8.7.1).
 */
const placeholder = (mark: string, title: string): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120" width="120" height="120" role="img" aria-label="${title}">` +
  `<title>${title}</title>` +
  `<circle cx="60" cy="60" r="56" fill="#0a1c3b" stroke="#6fd3ff" stroke-width="4"/>` +
  `<circle cx="60" cy="60" r="44" fill="none" stroke="#35609e" stroke-width="2"/>` +
  mark +
  `</svg>`;

/** A mountain, for the climb. */
const CLIMBER_MARK =
  `<path d="M28 82 L60 36 L92 82 Z" fill="#15305e" stroke="#6fd3ff" stroke-width="4" stroke-linejoin="round"/>` +
  `<path d="M48 58 L60 42 L72 58 Z" fill="#eaf4ff"/>`;

/** The same mountain with its peak lit, for the one above it. */
const SUMMIT_MARK =
  `<path d="M24 86 L60 30 L96 86 Z" fill="#15305e" stroke="#a8e6ff" stroke-width="4" stroke-linejoin="round"/>` +
  `<path d="M44 58 L60 34 L76 58 Z" fill="#ffffff"/>` +
  `<path d="M60 10 l4.8 9.8 10.8 1.6 -7.8 7.6 1.8 10.8 -9.6 -5.1 -9.6 5.1 1.8 -10.8 -7.8 -7.6 10.8 -1.6 Z" fill="#6fd3ff"/>`;

const CLIMBER: Slot = {
  slot: "climber",
  name: "Yeti Climber",
  how: "Ten verified Yeti Jump climbs. Any verified run counts, however short.",
  file: "yeti-climber-badge.png",
  placeholder: placeholder(CLIMBER_MARK, "The Yeti Climber badge"),
};

/**
 * The secret one. Its name, its words and its picture are sent **only** to a
 * wallet that has summited, and the profile route omits the whole object for
 * one that has not - an absent key says nothing, where a null one says there
 * is something (§8.7.1).
 */
const SUMMIT: Slot = {
  slot: "summit",
  name: "Summit Yeti",
  how: "For reaching the true summit of Yeti Jump. A special edition.",
  file: "yeti-summit-badge.png",
  placeholder: placeholder(SUMMIT_MARK, "The Summit Yeti badge"),
};

/**
 * What the cabinet is built from (amendment 8 §8.8.10).
 *
 * `minted` is **absent** when this server could not read the chain, which is
 * not the same as "owns nothing": a node being down must not turn a minted
 * badge into an unminted one on somebody's profile, so the slot simply says
 * nothing about minting that time.
 */
export interface CabinetFacts {
  /** Accepted Yeti runs that count towards a badge (§8.8.11). */
  runs: number;
  summited: boolean;
  /** Whether the reader is this wallet, carrying its own session. */
  own?: boolean;
  /** What the wallet owns on-chain, or null for "could not tell". */
  minted?: { climber: boolean; summit: boolean } | null;
  /** Whether the server would sign a Yeti Climber note for it right now. */
  mintable?: boolean;
  /** The same, for the other badge. */
  mintableSummit?: boolean;
  /**
   * Whether the first Mainnet Summit badge has been minted, which ends the
   * secret (§8.9.8). Absent or false keeps every rule Y1 and Y2 made.
   */
  revealed?: boolean;
}

/**
 * The line under one slot, in plain words and never a verdict.
 *
 * Four states and one rule: **it never says why a badge is not mintable**
 * (§8.6.1). A player who has earned it and cannot mint it is told the climb
 * is being verified, which is true whether their run is in review, their
 * wallet is blocked, or the chain could not be reached.
 */
const note = (
  earned: boolean,
  minted: boolean,
  own: boolean,
  mintable: boolean,
): { mintNote?: string } => {
  // A badge in the wallet says so first, and before the run count is
  // consulted at all: it was earned at the moment it was minted, and nothing
  // that happens to the runs afterwards can unmint it. Y3 resets the runs
  // (§8.9), so this is the ordinary case there rather than a corner.
  if (minted) return { mintNote: "Minted, and in this wallet." };
  if (!earned) return {};
  if (!own) return { mintNote: "Earned. Not minted yet." };
  if (mintable) return { mintNote: "Earned, and ready to mint." };
  return { mintNote: "Earned. This climb is still being verified." };
};

export interface BadgeArt {
  readonly type: string;
  readonly body: Buffer | string;
}

const TYPES: Record<string, string> = {
  ".png": "image/png",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
};

/**
 * The cabinet, and the art behind it.
 *
 * Built once by `index.ts` from the server's own secret. Every unit test gets
 * the default, whose secret is a development string: the addresses it derives
 * are stable within a test run and mean nothing outside one.
 */
export class Badges {
  /** The opaque address of each slot's art, derived from the secret. */
  private readonly tokens = new Map<string, string>();
  private readonly bySlot = new Map<string, Slot>();
  private readonly artDir: string | null;

  constructor(secret: string, artDir: string | null = null) {
    /**
     * The owner's art, processed out of `assets/raw/badges` by
     * `pnpm badges:art` and committed **inside the verifier**: the raw art is
     * not in the Docker image and the served client must never hold these.
     * `COSMIC_JUMP_BADGE_ART` overrides it; a directory with nothing in it
     * falls through to the placeholders, so a checkout that has not run the
     * step still serves a badge.
     */
    this.artDir = artDir === null || artDir === "" ? DEFAULT_ART : resolve(artDir);
    for (const slot of [CLIMBER, SUMMIT]) {
      const token = createHmac("sha256", secret)
        .update(`${ART_LABEL}/${slot.slot}`)
        .digest("hex")
        .slice(0, 32);
      this.tokens.set(slot.slot, token);
      this.bySlot.set(token, slot);
    }
  }

  /**
   * The Summit badge's description, for the landing page once it is revealed
   * (§8.9.8). Written into the page by the server as it serves it, so the
   * bundle and the HTML on disk still say nothing about it.
   */
  summitDescription(): { name: string; how: string; art: string } {
    return { name: SUMMIT.name, how: SUMMIT.how, art: this.artPath(SUMMIT) };
  }

  /** The first badge's, for the same block. It was never a secret. */
  climberDescription(): { name: string; how: string; art: string } {
    return { name: CLIMBER.name, how: CLIMBER.how, art: this.artPath(CLIMBER) };
  }

  /** Where a slot's picture is served from. Opaque, and never guessable. */
  private artPath(slot: Slot): string {
    return `/v1/yeti/badge/${this.tokens.get(slot.slot) ?? ""}`;
  }

  /**
   * What a wallet's trophy cabinet holds (amendment 8.5, §8.7, §8.8.10).
   *
   * The Yeti Climber slot is always there, locked with its progress until it
   * is earned. **The Summit slot is in the list only for a wallet that has
   * summited and is reading its own profile, or for one that has minted** -
   * not hidden, not disabled, not a placeholder: absent, because the server
   * did not send it.
   */
  cabinet(stats: CabinetFacts): YetiTrophy[] {
    const mintedNow = stats.minted ?? null;
    /**
     * A badge the wallet **holds** is earned, whatever the runs say now.
     *
     * The two can disagree, and the live site showed it: a wallet that minted
     * against one database and is read against another has the badge and not
     * the runs. Y3 makes that ordinary by resetting the runs at the Mainnet
     * launch. A slot that said "locked" above a badge sitting in somebody's
     * wallet would simply be wrong.
     */
    const climberEarned = stats.runs >= CLIMBER_RUNS || (mintedNow?.climber ?? false);
    const own = stats.own === true;
    const minted = mintedNow;
    const climberMinted = minted?.climber ?? false;

    const cabinet: YetiTrophy[] = [
      {
        slot: CLIMBER.slot,
        name: CLIMBER.name,
        state: climberEarned ? "earned" : "locked",
        art: this.artPath(CLIMBER),
        how: CLIMBER.how,
        progress: { have: Math.min(stats.runs, CLIMBER_RUNS), need: CLIMBER_RUNS },
        ...(minted === null ? {} : { minted: climberMinted }),
        ...(stats.mintable === true ? { mintable: true } : {}),
        ...note(climberEarned, climberMinted, own, stats.mintable === true),
      },
    ];

    /**
     * The Summit slot, and **who may see it** (the owner's answer to open
     * question 10, 25 November 2026, and §8.8.10).
     *
     * Three rules, in order:
     *
     * - the wallet itself, having summited, sees it whether or not it has
     *   minted. That is Y1's rule and it still holds;
     * - **anybody** sees it for a wallet that owns a minted Summit badge,
     *   which is the half of question 10 Y1 could not build. It reads the
     *   chain, not the runs: a wallet that has summited and not minted is
     *   still nobody else's business, and once it has minted the badge is in
     *   its wallet and in every explorer anyway (§8.7.2);
     * - everybody else gets no slot and no hint that there is one. **Absent
     *   from the answer, not null** (§8.7.1).
     */
    const summitMinted = minted?.summit ?? false;
    const showSummit = (stats.summited && own) || summitMinted;
    if (!showSummit) {
      /**
       * **After the reveal** (§8.9.8), the slot is on every profile, locked
       * until earned, as the Yeti Climber slot is.
       *
       * Locked for a stranger looking at a wallet that has summited and not
       * minted, too: whether a wallet has summited and not minted is still
       * that wallet's own business (question 10). Once it mints, the badge is
       * in every explorer, and the slot says earned for everybody.
       */
      if (stats.revealed !== true) return cabinet;
      cabinet.push({
        slot: SUMMIT.slot,
        name: SUMMIT.name,
        state: "locked",
        art: this.artPath(SUMMIT),
        how: SUMMIT.how,
        // No progress line: a summit is reached in one climb or not at all.
        ...(minted === null ? {} : { minted: false }),
      });
      return cabinet;
    }
    cabinet.push({
      slot: SUMMIT.slot,
      name: SUMMIT.name,
      state: "earned",
      art: this.artPath(SUMMIT),
      how: SUMMIT.how,
      ...(minted === null ? {} : { minted: summitMinted }),
      ...(stats.mintableSummit === true ? { mintable: true } : {}),
      ...note(true, summitMinted, own, stats.mintableSummit === true),
    });
    return cabinet;
  }

  /**
   * The words the congratulations panel says (§8.7.4), for a wallet that has
   * summited and nobody else.
   *
   * **Every word of it comes from here**, not only the name and the picture:
   * a line of copy sitting in the bundle would announce the badge to anybody
   * who downloaded the page, which is the leak §8.7.1 closes. The panel in
   * `play.html` is an empty box.
   */
  reveal(stats: CabinetFacts):
    | { title: string; lines: string[]; trophy: YetiTrophy }
    | undefined {
    // The panel is the player's own congratulation, so it needs their own
    // session for the same reason the slot does.
    if (!stats.summited || stats.own !== true) return undefined;
    const trophy = this.cabinet(stats).find((slot) => slot.slot === SUMMIT.slot);
    if (trophy === undefined) return undefined;
    /**
     * The third line, which is §8.7.4's rule for a run that is not clean: the
     * panel **still congratulates them**, says the climb is being verified,
     * and tells them the button turns up on their profile once it is. A
     * player who summited is told they summited, whatever the signals said -
     * and is never told what the signals said.
     */
    const last = (trophy.minted ?? false)
      ? "It is already minted and sitting in your wallet."
      : trophy.mintable === true
        ? "Mint it to your wallet whenever you like - it only costs the network fee."
        : "This climb is still being verified. The Mint button appears on your profile once it is.";
    return {
      title: "You reached the summit.",
      lines: [
        "Hardly anybody gets here, and the climb is on your record for good.",
        "It has earned you a special edition badge, which is yours to keep.",
        last,
      ],
      trophy,
    };
  }

  /**
   * One slot's picture, by its opaque address, or null for an address that is
   * not one of them.
   *
   * The owner's art is served where it exists and a placeholder where it does
   * not, from the same address either way, so nothing about the plumbing
   * changes when the real image arrives (§8.7.4).
   */
  art(token: string): BadgeArt | null {
    const slot = this.bySlot.get(token);
    if (slot === undefined) return null;
    if (this.artDir !== null) {
      for (const name of [slot.file.replace(/[.]png$/, ".webp"), slot.file]) {
        const file = join(this.artDir, name);
        if (existsSync(file)) {
          return { type: TYPES[extname(name)] ?? "application/octet-stream", body: readFileSync(file) };
        }
      }
    }
    return { type: "image/svg+xml", body: slot.placeholder };
  }
}

/** Where `pnpm badges:art` puts the owner's images: beside this module. */
const DEFAULT_ART = fileURLToPath(new URL("../badges/", import.meta.url));

/**
 * The cabinet a server that was told no secret shows: every unit test, and a
 * development run. The addresses it derives are meaningless outside it.
 */
export const developmentBadges = new Badges("cosmic-jump/development");
