/**
 * The two expandable tabs in the bottom right: Power-ups, and How to play
 * (prompt G1, milestone 2).
 *
 * Play-testing said the same two things: nobody knows what the pickups do,
 * and nobody knows you can go off one side of the column and come back on the
 * other. These are the two panels that answer that, drawn in the same hand as
 * the side panels beside them.
 *
 * **Four rules hold this file.**
 *
 * 1. **Every duration comes from the core.** Not one number in the copy below
 *    is typed in: the chips read `pickupDuration` and divide by `TICK_HZ`, so
 *    a change to `BUBBLE_FRAMES` changes the chip and cannot leave the panel
 *    saying thirty seconds while the game gives twenty. `guide.test.ts` says
 *    so against the constants themselves.
 * 2. **Nothing here says how high the climb goes.** No total, no band count,
 *    no summit height, and no word about which band a pickup appears in
 *    (amendment 4.2.2). Every pickup the game has is listed, in `PowerUp`
 *    order, because showing only the ones a climb can place would need the
 *    band table - and the band table is exactly what must not be in the
 *    bundle. The Summit badge is not mentioned at all (amendment 8 §8.7).
 * 3. **The controls are built from the bindings.** `controlBindings()` walks
 *    `input.ts`'s own tables, so a keycap here cannot name a key the game
 *    does not listen for, and a new binding appears here without being
 *    transcribed (ground rule 10).
 * 4. **It knows nothing about which edition it is.** The title, the lead row,
 *    the closing cards and the furniture all arrive in `GuideDeps`, chosen in
 *    `main.ts` from `EDITION` - the same way the board, the extra stats and
 *    the panels' ornaments are chosen. There is no address check in here.
 *
 * **Space and ↑ still fire.** `input.ts` calls `preventDefault()` on both at
 * the window, which is what stops a focused tab toggling when a player who
 * opened it with the mouse goes back to climbing. Enter activates a tab;
 * Escape closes the open one and gives focus back to the tab that opened it.
 */
import {
  type PowerUp,
  POWERUPS,
  PowerUp as Pickup,
  TICK_HZ,
  isWeaponPickup,
  pickupDuration,
} from "@cosmic-jump/core";
import type { KeyBinding } from "../input.js";
import { type Ornaments, drawn } from "./ornaments.js";

/** The elements the page hands over. All of them are in `play.html`. */
export interface GuideUi {
  readonly root: HTMLElement;
  readonly kit: HTMLElement;
  readonly kitTab: HTMLButtonElement;
  readonly kitTitle: HTMLElement;
  readonly rules: HTMLElement;
  readonly rulesTab: HTMLButtonElement;
}

/** The row an edition leads its kit with: a character's own weapon. */
export interface GuideLead {
  readonly name: string;
  readonly art: string;
  readonly chip: string;
  readonly line: string;
}

/** The words that differ between the two editions, chosen in `main.ts`. */
export interface GuideCopy {
  /** The panel's own title: "Power-ups", or Yeti Jump's "Field kit". */
  readonly kitTitle: string;
  /** One line under it, on how a pickup is taken. */
  readonly kitLede: string;
  /**
   * A line about this edition's own hazards, or "" for an edition with none.
   * Cosmic Jump's names the Rising Flame, which only the Cinder climb has.
   */
  readonly hazard: string;
  /** The card that closes how-to-play. One or two short sentences. */
  readonly closing: string;
}

export interface GuideDeps {
  readonly ornaments: Ornaments;
  readonly copy: GuideCopy;
  readonly hint: readonly KeyBinding[];
  /**
   * The weapon the player climbs with, read when the panel is built.
   *
   * A function rather than a value because the character picker moves: Cosmic
   * Jump's kit leads with whichever character is equipped now, and Yeti Jump
   * always climbs as Lofi and so always leads with his snowball. Null while
   * no character has been chosen, and the panel simply leads with the first
   * power-up instead.
   */
  readonly lead: () => GuideLead | null;
}

/* ------------------------------------------------------------- the copy */

/**
 * What each pickup is called, and one line on what it does.
 *
 * **Every line was read off the simulation**, not off the design's draft, and
 * the places the two disagreed are in DECISIONS.md. The ones worth naming
 * here because they are counter-intuitive: a Rocket can still be steered, the
 * Ray Gun's splash reaches every other enemy *on screen* rather than the ones
 * near you, and the Tiny Witch is the one weapon pickup that does not take
 * your own weapon's place.
 */
const SAYS: Readonly<Record<number, { readonly name: string; readonly line: string }>> = {
  [Pickup.SPRING_SHOES]: {
    name: "Spring Shoes",
    line: "Every bounce rises half as high again.",
  },
  [Pickup.BUBBLE]: {
    name: "Bubble",
    line: "Takes one hit from an enemy, or one thorny landing, then pops.",
  },
  [Pickup.HALO]: {
    name: "Halo",
    line: "Saves you once and sets you back on the platform you last bounced from.",
  },
  [Pickup.ROCKET]: {
    name: "Rocket",
    line: "Straight up, through everything. You can still steer.",
  },
  [Pickup.RAY_GUN]: {
    name: "Ray Gun",
    line: "Fires a growing ring. Every other enemy on screen is stung as it lands.",
  },
  [Pickup.CROSSBOW]: {
    name: "Crossbow",
    line: "The heaviest shot there is, and its bolt carries on through.",
  },
  [Pickup.TINY_WITCH]: {
    name: "Tiny Witch",
    line: "Flies beside you and fires on her own, and your own weapon still works.",
  },
};

/** The three ways a run ends that every climb has. */
const ENDINGS = ["Fall off the bottom", "Touch an enemy", "Land on thorns"] as const;

/**
 * How long a pickup lasts, in the units a player counts in.
 *
 * **Read from the core, never written down.** Bounces for the Spring Shoes
 * and a save for the Halo, because those are what their slots hold; seconds
 * for everything else, from the frame count divided by the tick rate. A
 * duration that does not land on a whole second is given as "about", which is
 * the Rocket and is the honest way to write 250 frames.
 */
export const lasts = (pickup: PowerUp): string => {
  const amount = pickupDuration(pickup);
  if (pickup === Pickup.SPRING_SHOES) return `${amount} bounces`;
  if (pickup === Pickup.HALO) return amount === 1 ? "1 save" : `${amount} saves`;
  const seconds = amount / TICK_HZ;
  return Number.isInteger(seconds) ? `${seconds} s` : `about ${Math.round(seconds)} s`;
};

/** Where a pickup's own icon was delivered. The weapon three are weapons. */
export const iconFor = (pickup: PowerUp, art: string): string =>
  `${isWeaponPickup(pickup) ? "/weapons" : "/powerups"}/${art}/icon.webp`;

/**
 * The art folder for each pickup, in `PowerUp` order.
 *
 * The same table `scene/powerups.ts` keeps for the canvas. It is repeated
 * rather than imported because that module pulls in the whole frame cache and
 * the placeholder painter, and this panel needs eight strings - but the unit
 * test asserts the two are equal element for element, so they cannot drift.
 */
export const PICKUP_ART: readonly string[] = [
  "",
  "spring_shoes",
  "bubble",
  "halo",
  "ray_gun",
  "rocket",
  "crossbow",
  "tiny_witch",
];

/* ------------------------------------------------------------- the panel */

const text = (tag: string, className: string, words: string): HTMLElement => {
  const element = document.createElement(tag);
  if (className !== "") element.className = className;
  element.textContent = words;
  return element;
};

const picture = (source: string, size: number): HTMLImageElement => {
  const image = document.createElement("img");
  image.src = source;
  image.alt = "";
  image.width = size;
  image.height = size;
  image.decoding = "async";
  return image;
};

/**
 * One row of the kit: a well with the icon in it, a name, a chip and a line.
 */
const row = (name: string, art: string, chip: string, line: string): HTMLElement => {
  const item = document.createElement("li");
  item.className = "kit-row";

  const well = document.createElement("span");
  well.className = "kit-well";
  well.setAttribute("aria-hidden", "true");
  well.append(picture(art, 38));

  const words = document.createElement("span");
  words.className = "kit-words";
  const head = document.createElement("span");
  head.className = "kit-head";
  head.append(text("strong", "kit-name", name));
  head.append(text("span", "kit-chip", chip));
  words.append(head);
  words.append(text("span", "kit-line", line));

  item.append(well, words);
  return item;
};

/** A heading inside a panel: small, spaced, in the accent. */
const heading = (words: string): HTMLElement => text("h3", "guide-head", words);

export class Guide {
  private open: "kit" | "rules" | null = null;
  private built = false;

  constructor(
    private readonly ui: GuideUi,
    private readonly deps: GuideDeps,
  ) {
    // One name for the kit, written into the three places that show it: the
    // plaque, the tab and the close button's label. The markup carries the
    // Cosmic Jump wording so that a page with no script still has a heading
    // for its `aria-labelledby` to point at.
    this.ui.kitTitle.textContent = deps.copy.kitTitle;
    const tabWords = this.ui.kitTab.querySelector(".tab-words");
    if (tabWords !== null) tabWords.textContent = deps.copy.kitTitle;
    const kitClose = this.ui.kit.querySelector(".guide-close");
    kitClose?.setAttribute("aria-label", `Close ${deps.copy.kitTitle.toLowerCase()}`);
    this.ui.kitTab.addEventListener("click", () => {
      this.toggle("kit");
    });
    this.ui.rulesTab.addEventListener("click", () => {
      this.toggle("rules");
    });
    for (const panel of [this.ui.kit, this.ui.rules]) {
      const close = panel.querySelector<HTMLButtonElement>(".guide-close");
      close?.addEventListener("click", () => {
        this.close(true);
      });
    }
    // **Escape anywhere means the document, not this element.** It was on the
    // guide's own root, which works in Chromium because clicking a button
    // focuses it there; WebKit does not focus a button on click, so focus
    // stayed on the body, the event never reached the guide and Escape did
    // nothing at all on Safari. Found on the live site, not in the suite,
    // because the suite pressed the key inside the panel.
    //
    // Not a focus trap: Tab walks out of the panel and on down the page,
    // which is what the brief asks for. It stops the event only while a panel
    // is open, so the replay's own Escape is untouched the rest of the time -
    // and while one is open, closing the panel is what the key should do.
    this.ui.root.ownerDocument.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || this.open === null) return;
      event.stopPropagation();
      this.close(true);
    });
    this.dress();
  }

  /** Whichever panel is open, or null. Read by the tests and by nothing else. */
  get showing(): "kit" | "rules" | null {
    return this.open;
  }

  /** Closes whatever is open. Called when the screen changes under it. */
  close(focusTab: boolean): void {
    if (this.open === null) return;
    const tab = this.open === "kit" ? this.ui.kitTab : this.ui.rulesTab;
    const panel = this.open === "kit" ? this.ui.kit : this.ui.rules;
    panel.hidden = true;
    tab.setAttribute("aria-expanded", "false");
    delete tab.dataset.open;
    this.open = null;
    if (focusTab) tab.focus();
  }

  private toggle(which: "kit" | "rules"): void {
    if (this.open === which) {
      this.close(false);
      return;
    }
    // One at a time: the other is shut before this one opens, so two panels
    // can never be stacked over the same corner.
    this.close(false);
    this.fill();
    const tab = which === "kit" ? this.ui.kitTab : this.ui.rulesTab;
    const panel = which === "kit" ? this.ui.kit : this.ui.rules;
    panel.hidden = false;
    tab.setAttribute("aria-expanded", "true");
    tab.dataset.open = "yes";
    this.open = which;
  }

  /** The tabs' own furniture: the badge, the snow, the chevron. */
  private dress(): void {
    try {
      const { ornaments } = this.deps;
      for (const [tab, badge] of [
        [this.ui.kitTab, `<img src="${ornaments.kitIcon}" alt="" width="30" height="30" decoding="async">`],
        [this.ui.rulesTab, ornaments.rulesBadge],
      ] as const) {
        const snow = document.createElement("span");
        snow.className = "tab-snow";
        snow.setAttribute("aria-hidden", "true");
        snow.append(drawn(ornaments.snowcap));
        const slot = document.createElement("span");
        slot.className = "tab-badge";
        slot.setAttribute("aria-hidden", "true");
        slot.append(drawn(badge));
        tab.prepend(slot);
        tab.prepend(snow);
      }
      for (const panel of [this.ui.kit, this.ui.rules]) {
        const plaque = panel.querySelector(".guide-plaque");
        if (plaque === null) continue;
        const snow = document.createElement("span");
        snow.className = "plaque-snow";
        snow.setAttribute("aria-hidden", "true");
        snow.append(drawn(ornaments.snowcap));
        plaque.prepend(snow);
      }
    } catch {
      // The tabs work without their furniture. A guide nobody can open is
      // worse than a guide with no snow on it.
    }
  }

  /**
   * Writes both panels, once.
   *
   * Deferred until the first time a tab is pressed rather than done at load:
   * the icons are seven more images, and a player who never opens the guide
   * should never fetch them.
   */
  private fill(): void {
    if (this.built) return;
    this.built = true;
    try {
      this.fillKit();
      this.fillRules();
    } catch {
      // A half-written panel is still a panel, and the climb is untouched
      // either way (rule 3 of the panels' own three).
    }
  }

  private fillKit(): void {
    const { copy, lead } = this.deps;
    const body = this.ui.kit.querySelector(".guide-body");
    if (body === null) return;

    const children: HTMLElement[] = [text("p", "guide-lede", copy.kitLede)];

    const own = lead();
    const powers = document.createElement("ul");
    powers.className = "kit-list";
    if (own !== null) powers.append(row(own.name, own.art, own.chip, own.line));
    for (const pickup of POWERUPS) {
      if (isWeaponPickup(pickup)) continue;
      const says = SAYS[pickup];
      const art = PICKUP_ART[pickup];
      if (says === undefined || art === undefined) continue;
      powers.append(row(says.name, iconFor(pickup, art), lasts(pickup), says.line));
    }
    children.push(powers);

    const divider = document.createElement("p");
    divider.className = "kit-divider";
    divider.append(text("span", "", "Weapon pickups"));
    children.push(divider);

    const weapons = document.createElement("ul");
    weapons.className = "kit-list";
    for (const pickup of POWERUPS) {
      if (!isWeaponPickup(pickup)) continue;
      const says = SAYS[pickup];
      const art = PICKUP_ART[pickup];
      if (says === undefined || art === undefined) continue;
      weapons.append(row(says.name, iconFor(pickup, art), lasts(pickup), says.line));
    }
    children.push(weapons);

    children.push(
      text(
        "p",
        "guide-note",
        "Each power-up has its own place, so one never takes another's. A weapon pickup replaces the weapon you are carrying, and the icon below the column lights up when it is ready.",
      ),
    );
    body.replaceChildren(...children);
  }

  private fillRules(): void {
    const { copy, hint, ornaments } = this.deps;
    const body = this.ui.rules.querySelector(".guide-body");
    if (body === null) return;

    const children: HTMLElement[] = [heading("Controls")];

    const controls = document.createElement("div");
    controls.className = "guide-keys";
    for (const binding of hint) {
      const keys = document.createElement("span");
      keys.className = "key-set";
      for (const key of binding.keys) keys.append(text("kbd", "cap", key));
      if (binding.alternates.length > 0) {
        keys.append(text("span", "key-or", "or"));
        for (const key of binding.alternates) keys.append(text("kbd", "cap", key));
      }
      controls.append(keys);
      controls.append(text("span", "key-job", binding.label));
    }
    children.push(controls);
    children.push(
      text(
        "p",
        "guide-aside",
        "You bounce on your own: steering is the whole of it. On a phone, use the arrows and the star.",
      ),
    );

    const wrap = document.createElement("div");
    wrap.className = "guide-tile wide";
    const art = document.createElement("span");
    art.className = "tile-art";
    art.append(drawn(ornaments.wrap));
    const words = document.createElement("span");
    words.className = "tile-words";
    words.append(text("strong", "", "Through the walls"));
    words.append(
      text("span", "", "Go off one side of the column and you come back in at the other."),
    );
    wrap.append(art, words);
    children.push(wrap);

    children.push(heading("Your run ends if you…"));
    const tiles = document.createElement("div");
    tiles.className = "guide-ends";
    for (const [index, ending] of ENDINGS.entries()) {
      const tile = document.createElement("div");
      tile.className = "guide-tile";
      const glyph = document.createElement("span");
      glyph.className = "tile-art";
      glyph.setAttribute("aria-hidden", "true");
      if (index === 1) glyph.append(picture(ornaments.foe, 40));
      else glyph.append(drawn(index === 0 ? ornaments.fall : ornaments.thorns));
      tile.append(glyph);
      tile.append(text("span", "tile-label", ending));
      tiles.append(tile);
    }
    children.push(tiles);

    const saves = `A Bubble or a Halo can save you.${copy.hazard === "" ? "" : ` ${copy.hazard}`}`;
    children.push(text("p", "guide-aside", saves));

    children.push(heading("Platforms"));
    children.push(
      text(
        "p",
        "guide-aside",
        "Some slide. Some crumble under you with no bounce at all. Some bounce you once and then go. Springs throw you higher.",
      ),
    );

    const closing = document.createElement("p");
    closing.className = "guide-closing";
    const seal = document.createElement("span");
    seal.className = "closing-seal";
    seal.setAttribute("aria-hidden", "true");
    seal.append(drawn(ornaments.seal));
    closing.append(seal);
    closing.append(text("span", "", copy.closing));
    children.push(closing);

    body.replaceChildren(...children);
  }
}
