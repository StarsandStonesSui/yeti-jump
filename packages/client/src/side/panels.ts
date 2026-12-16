/**
 * The desktop side panels.
 *
 * On a wide screen with a mouse, the 360 x 640 column leaves a lot of room at
 * each side. This fills it: the band's sky behind (see `sky.ts`), "your climb"
 * on the left and "everyone else" on the right.
 *
 * **Three rules run through the whole of this file.**
 *
 * 1. **The climb must stay calm.** The player is watching the middle of the
 *    screen, so nothing out at the sides may flash, bounce or animate while a
 *    run is on. The board is fetched when a run ends and on page load, never
 *    mid-run; the stats are written at the same two moments; a band's section
 *    appears with the same slow fade the sky uses. The one thing that follows
 *    the climb is the height marker on the tracker, and it creeps - twice a
 *    second, linearly, a hairline sliding up a rail - because a tracker whose
 *    marker did not move would not be a tracker.
 * 2. **The tracker never gives the summit away.** It shows the bands this
 *    player has stood in and an unlabelled "?" above them, always. No total,
 *    no band count, no summit height: see `model.ts`, where the arithmetic
 *    lives and is tested. A band is recorded as reached from the **height
 *    climbed**, never from what the client has been told - a chunk carries the
 *    bands ahead of the climber as well as the one they are in - and a replay
 *    of somebody else's climb records nothing at all, or watching the top of
 *    the board would be a way of reading the top of the climb.
 * 3. **Nothing here can break the climb.** Every path is wrapped, every piece
 *    is optional, and the worst outcome is a panel that shows less. It is
 *    presentation and it is at the edge of the screen; it must be the least
 *    able thing on the page to cost somebody a run.
 *
 * It is one class for both editions. Which board is read, which stats are
 * added and what the profile card links to are handed in by `main.ts` from
 * `EDITION`, so nothing here checks an address or a path.
 */
import {
  type BoardRow,
  type Tracker,
  ago,
  metres as asMetres,
  runs as asRuns,
  toBeat,
  tracker,
} from "./model.js";
import { type Ornaments, drawn } from "./ornaments.js";
import { progressFor, recordBand } from "./progress.js";
import { SideSky, type SkyArt } from "./sky.js";

/** One row of the side board, already named the way its edition names names. */
export interface SideRow {
  readonly rank: number;
  /** The stored run, so a highlight below can borrow this row's rank. */
  readonly runId: string;
  readonly name: string;
  readonly metres: number;
  /** The run's time, already formatted. */
  readonly time: string;
  readonly summited: boolean;
  /** The reader's own row, which the server names rather than the page. */
  readonly mine: boolean;
}

export interface SideBoard {
  /**
   * Every row the board sent, best first. The panel shows ten of them; the
   * rest are what "X m to beat #N" is measured against, so a player at rank
   * 23 is measured against rank 22 rather than against the bottom of the ten.
   */
  readonly rows: readonly SideRow[];
  /** The reader's own best on this board, at its true rank, or null. */
  readonly mine: BoardRow | null;
  /** What to say when there are no rows at all. */
  readonly empty: string;
}

/**
 * One recent verified climb, for the feed under the leaderboard.
 *
 * Already named the way this climb's board names a climber - the server does
 * that, so nothing here decides between a nickname and a wallet.
 */
export interface SideHighlight {
  readonly name: string;
  readonly named: boolean;
  readonly metres: number;
  readonly summited: boolean;
  /** Unix ms. */
  readonly at: number;
  /**
   * The stored run. **Used to match this climb against the board above**, so a
   * highlight that is also a listed row can be marked with the rank that row
   * is printed with - rather than with a rank sent separately, which could
   * disagree with the one an inch above it.
   */
  readonly runId: string;
}

/** A line in the stats block. */
export interface StatLine {
  readonly label: string;
  readonly value: string;
}

/** The profile card on the game-over screen. */
export interface WalletCard {
  /** The SuiNS name, or the shortened address. */
  readonly name: string;
  /** Whether `name` is a real SuiNS name, so the card can mark it as one. */
  readonly named: boolean;
  /** Where the card goes, or null for a card that is not a link. */
  readonly href: string | null;
}

export interface PanelsUi {
  readonly sky: HTMLElement;
  /** "Your climb", which becomes the left plaque. */
  readonly climbTitle: HTMLElement;
  /** "Everyone else", which becomes the right plaque. */
  readonly boardTitle: HTMLElement;
  readonly tracker: HTMLElement;
  readonly stats: HTMLElement;
  readonly hint: HTMLElement;
  readonly extra: HTMLElement;
  readonly board: HTMLElement;
  readonly highlights: HTMLElement;
}

/** One job the keyboard does, and the keys bound to it (`input.ts`). */
export interface KeyHint {
  /** What the job is called, for the reader. */
  readonly label: string;
  /** The keys named first. */
  readonly keys: readonly string[];
  /** Every other key bound to the same job. */
  readonly alternates: readonly string[];
}

export interface PanelsDeps {
  /** The climb being played, read when it is needed: Cosmic Jump has a picker. */
  readonly climb: () => number;
  /** A band's height in metres. The core's constant, handed in. */
  readonly bandMetres: number;
  readonly sky: SkyArt;
  /** Whether this page has only ever seen a precise, hovering pointer. */
  readonly fine: () => boolean;
  /**
   * How high the reader's own run on screen has got, or null - between runs,
   * and while a replay of somebody else's climb is playing.
   */
  readonly height: () => number | null;
  /** The altitude whose band the sky should show, or null for no world. */
  readonly scene: () => number | null;
  /** A band's name, or "" where this run has not been told it yet. */
  readonly bandName: (index: number) => string;
  /** This edition's board, however it reads it. Null when it cannot be had. */
  readonly board: () => Promise<SideBoard | null>;
  /**
   * This climb's newest verified climbs, newest first. Null when they could
   * not be had, which the panel treats as "say nothing".
   */
  readonly highlights: () => Promise<readonly SideHighlight[] | null>;
  /** Stats this edition adds, after the ones every edition shows. */
  readonly extraStats: () => Promise<readonly StatLine[]>;
  /** The equipped character, for the game-over screen. */
  readonly skin: () => { readonly name: string; readonly art: string } | null;
  /** The profile card, or null when no wallet is connected. */
  readonly wallet: () => Promise<WalletCard | null>;
  /**
   * The keyboard hint, built from the real bindings (`input.ts`).
   *
   * Drawn as keycaps rather than printed as a sentence, which is why it
   * arrives as the bindings rather than as `controlsHint()`'s string: a
   * sentence would have to be taken apart again to be drawn, and a hint built
   * by pulling a sentence apart is a hint that can name a key the game does
   * not listen for the first time the sentence changes shape.
   */
  readonly hint: readonly KeyHint[];
  /** Whether to show it at all: the player's first few runs. */
  readonly showHint: () => boolean;
  /**
   * This edition's drawn furniture: the plaque badges, the tracker's cap and
   * base, the "you" marker, the vine or the snowcaps.
   *
   * Handed in, like the board and the stats, so nothing in here chooses
   * between a vine and a snowflake by looking at the address.
   */
  readonly ornaments: Ornaments;
}

/**
 * How wide the window has to be before there are panels at all.
 *
 * Two conditions, and both have to hold. **At least 280 px free at each side
 * of the column**, which is the brief's figure and is measured rather than
 * guessed at: the column is scaled to fit the window's *height*, so how much
 * is left at the sides depends on the window's shape and no media query can
 * work it out. And **at least 1,100 px of window**, because the first
 * condition alone is met by an 800 px window on a 16:9 screen - the column is
 * short there, so the margins are wide - and an 800 px window is not a wide
 * desktop screen.
 */
export const MIN_SIDE = 280;
export const MIN_VIEWPORT = 1100;

/** How often the height marker is moved and the sky is looked at, in ms. */
const TICK_MS = 500;

const text = (tag: string, className: string, content: string): HTMLElement => {
  const element = document.createElement(tag);
  element.className = className;
  // Always as text. A name on a board comes off the wire or out of a public
  // registry, and a band's name comes out of this device's own storage;
  // neither is this page's to trust as markup.
  element.textContent = content;
  return element;
};

export class SidePanels {
  private readonly sky: SideSky;
  private on = false;
  /** The reader's own run on screen, in metres, or null. */
  private height: number | null = null;
  private markerAt = 0;
  private lastMarker = -1;
  private bands: Record<number, string> = {};
  private best = 0;
  private runs = 0;
  private drawnTop = -1;
  /** The band the climber was last marked as standing in. */
  private markedBand: number | null = -1;
  private refreshing = false;
  private timer: number | null = null;

  constructor(
    private readonly ui: PanelsUi,
    private readonly deps: PanelsDeps,
  ) {
    this.sky = new SideSky(ui.sky, deps.sky);
    this.dressTitle(ui.climbTitle, deps.ornaments.climbBadge);
    this.dressTitle(ui.boardTitle, deps.ornaments.boardBadge);
    this.drawHint();
    this.readProgress();
  }

  /**
   * Turns a heading into a platform plaque (prompt G1).
   *
   * **The words are not touched.** "Your climb" and "Everyone else" stay
   * exactly as the page shipped them - the plaque is a wrapper, a badge and,
   * in Yeti Jump, a snowcap and three icicles, all of them `aria-hidden`. So
   * the heading's accessible name is the same string the two `aria-labelledby`
   * attributes in `play.html` have always pointed at, and the panels are still
   * named "Your climb" and "Everyone else" to a screen reader.
   *
   * The plaque's light top and darker 5 px underside are a **border** in the
   * stylesheet, not the design's `inset 0 -5px 0`: an inset shadow is on the
   * brief's forbidden list for anything visible during a climb, hard or not.
   */
  private dressTitle(title: HTMLElement, badge: string): void {
    try {
      const words = text("span", "plaque-words", title.textContent ?? "");
      const badgeSlot = document.createElement("span");
      badgeSlot.className = "plaque-badge";
      badgeSlot.setAttribute("aria-hidden", "true");
      badgeSlot.append(drawn(badge));
      const cap = document.createElement("span");
      cap.className = "plaque-snow";
      cap.setAttribute("aria-hidden", "true");
      cap.append(drawn(this.deps.ornaments.snowcap));
      const drip = document.createElement("span");
      drip.className = "plaque-drip";
      drip.setAttribute("aria-hidden", "true");
      drip.append(drawn(this.deps.ornaments.icicles));
      title.replaceChildren(cap, badgeSlot, words, drip);
      title.dataset.plaque = "on";
    } catch {
      // A heading that is still a heading is a heading. Say nothing.
    }
  }

  /**
   * A snowcap for the top of a card, or null for an edition that has none.
   *
   * Yeti Jump's snow drips over the top of every card; Cosmic Jump's cards
   * have nothing there, and `ornaments.snowcap` is the empty string, so this
   * is one branch rather than a check of which edition is in force.
   */
  private cardSnow(): HTMLElement | null {
    if (this.deps.ornaments.snowcap === "") return null;
    const snow = document.createElement("span");
    snow.className = "card-snow";
    snow.setAttribute("aria-hidden", "true");
    snow.append(drawn(this.deps.ornaments.snowcap));
    return snow;
  }

  /**
   * The keyboard hint, as drawn keycaps.
   *
   * Built from the bindings themselves (`PanelsDeps.hint`, which is
   * `input.ts`'s own tables), so it cannot name a key the game does not listen
   * for. Only the primary keys are drawn out here - the panel is 340 px wide
   * and "← → or A D" twice over is a paragraph; the How to play panel has the
   * room for the alternates and shows them.
   */
  private drawHint(): void {
    const line = document.createElement("span");
    line.className = "hint-keys";
    for (const [index, job] of this.deps.hint.entries()) {
      if (index > 0) line.append(text("span", "hint-dot", "·"));
      for (const key of job.keys) line.append(text("kbd", "cap", key));
      line.append(text("span", "hint-job", job.label.toLocaleLowerCase()));
    }
    this.ui.hint.replaceChildren(line);
  }

  /* ------------------------------------------------------------- layout */

  /**
   * Decides whether there are panels, and tells the stylesheet how wide the
   * column and its margins are. Called from the same place the canvas is laid
   * out, so the two can never disagree.
   */
  layout(column: { readonly width: number; readonly height: number }): void {
    // On the root element, not the body: `--panel-w` is derived from these in
    // `:root`, and a custom property set on the body is not visible there.
    const style = document.documentElement.style;
    const side = Math.max(0, (window.innerWidth - column.width) / 2);
    style.setProperty("--column-w", `${Math.round(column.width)}px`);
    style.setProperty("--column-h", `${Math.round(column.height)}px`);
    style.setProperty("--side-w", `${Math.round(side)}px`);

    const on = this.deps.fine() && window.innerWidth >= MIN_VIEWPORT && side >= MIN_SIDE;
    document.body.dataset.panels = on ? "on" : "off";
    if (on === this.on) return;
    this.on = on;
    if (on) {
      // Turning them on is the first moment their contents are worth having.
      this.drawTracker();
      void this.refresh();
      if (this.timer === null) this.timer = window.setInterval(() => this.tick(), TICK_MS);
      return;
    }
    if (this.timer !== null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
  }

  get showing(): boolean {
    return this.on;
  }

  /* ---------------------------------------------------------------- runs */

  /**
   * A run has begun. The sky starts again from nothing - a new run has
   * reached no band yet - and the panel drops back to its calm state.
   */
  started(): void {
    this.height = 0;
    this.markerAt = 0;
    this.lastMarker = -1;
    this.sky.clear();
    this.clearRunEnd();
    this.readProgress();
    this.drawTracker();
    // The keyboard hint goes for good after a few runs, and this is the moment
    // the count changes. Nothing else is fetched or rewritten: a run starting
    // is not a run finishing.
    this.ui.hint.hidden = !this.deps.showHint();
  }

  /** Back to the start screen, where the panels are not shown. */
  toAttract(): void {
    this.height = null;
    this.clearRunEnd();
    this.drawTracker();
  }

  /**
   * One tick: where the climber is, and which band's sky to show.
   *
   * Everything in here is a read and a comparison; it writes to the page only
   * when something has actually changed. It is the only thing about the panels
   * that happens while a run is on.
   */
  private tick(): void {
    if (!this.on) return;
    try {
      const scene = this.deps.scene();
      if (scene !== null && this.deps.bandMetres > 0) {
        this.sky.show(Math.max(0, Math.floor(scene / this.deps.bandMetres)));
      }

      const height = this.deps.height();
      const changed = height !== this.height;
      this.height = height;
      let redraw = false;

      // A band is reached when the climber's own height is in it, and only
      // then: this is rule 2, and it is why the band comes from the height
      // rather than from the band registry, which runs ahead of the climber.
      if (height !== null && this.deps.bandMetres > 0) {
        const band = Math.max(0, Math.floor(height / this.deps.bandMetres));
        const name = this.deps.bandName(band);
        if (name !== "" && this.bands[band] !== name) {
          this.bands[band] = name;
          recordBand(this.deps.climb(), band, name);
          redraw = true;
        }
        if (band > this.drawnTop) redraw = true;
      }

      if (redraw) this.drawTracker();
      else if (changed) {
        this.markHere();
        this.place();
      }
      this.moveMarker();
    } catch {
      // A tick that threw must not take the loop with it.
    }
  }

  /* ------------------------------------------------------------ contents */

  private readProgress(): void {
    try {
      const progress = progressFor(this.deps.climb());
      this.best = progress.best;
      this.runs = progress.runs;
      // Whatever this run has learned stays on top: the names arrive band by
      // band, and storage is only caught up as each one is reached.
      this.bands = { ...progress.bands, ...this.bands };
    } catch {
      // No storage: the panel shows what it can work out from the run itself.
    }
  }

  /**
   * The board and the stats, together.
   *
   * Called on page load, when a run ends, when the climb picker moves and
   * when the panels first appear - and at no other time, which is the whole
   * of rule 1. Never twice at once.
   */
  async refresh(): Promise<void> {
    if (!this.on || this.refreshing) return;
    this.refreshing = true;
    try {
      this.readProgress();
      this.drawTracker();
      this.ui.hint.hidden = !this.deps.showHint();
      const board = await this.deps.board().catch(() => null);
      this.drawBoard(board);
      const extra = await this.deps.extraStats().catch(() => []);
      this.drawStats(board, extra);
      // After the board, because a highlight is marked with the rank the board
      // above it is printed with, so the rows have to be in hand first.
      const lately = await this.deps.highlights().catch(() => null);
      this.drawHighlights(lately, board);
    } catch {
      // A panel that could not be filled is a panel that shows what it had.
    } finally {
      this.refreshing = false;
    }
  }

  /**
   * Best and Runs as chips, Next as a banner (prompt G1).
   *
   * **Whatever an edition adds becomes another chip**, in the same style and
   * from the same list: Yeti Jump's badge progress is a chip beside Best and
   * Runs rather than a line of its own, so an edition that adds a second one
   * needs nothing here. The banner is reserved for Next, because it is the one
   * line that is a sentence rather than a figure and the one a player acts on.
   *
   * **An added chip takes the full width.** Best and Runs are two short
   * figures and sit side by side; what an edition adds is a phrase - "7 / 10
   * runs to your badge" - which wraps to three lines in half a column and
   * leaves the other half empty. One row each, and the pair above them stays
   * a pair.
   */
  private drawStats(board: SideBoard | null, extra: readonly StatLine[]): void {
    const chips: StatLine[] = [
      { label: "Best", value: this.best > 0 ? asMetres(this.best) : "No climb yet" },
      { label: "Runs", value: asRuns(this.runs) },
      ...extra,
    ];
    const next = board === null ? null : toBeat(board.rows, board.mine, this.best);

    const row = document.createElement("div");
    row.className = "stat-chips";
    for (const [index, chip] of chips.entries()) {
      const box = document.createElement("p");
      box.className = index < 2 ? "stat chip" : "stat chip wide";
      box.append(text("span", "stat-label", chip.label));
      box.append(text("span", "stat-value", chip.value));
      row.append(box);
    }

    const children: HTMLElement[] = [row];
    if (next !== null) {
      const banner = document.createElement("p");
      banner.className = "stat banner";
      const badge = document.createElement("span");
      badge.className = "stat-badge";
      badge.setAttribute("aria-hidden", "true");
      badge.append(drawn(this.deps.ornaments.nextBadge));
      banner.append(badge);
      banner.append(text("span", "stat-label", "Next"));
      banner.append(text("span", "stat-value", next));
      children.push(banner);
    }
    this.ui.stats.replaceChildren(...children);
  }

  /**
   * The top ten, plus the reader's own row when they are below it.
   *
   * **The header row is `aria-hidden`** (prompt G1). It is four words over
   * four columns of a list, and a header that is not associated with cells is
   * read out as four stray words before every board. Each row already reads
   * "4 moonpug 1450 m 4:55" in that order, so the labels are for the eye.
   *
   * **The top three wear a medal**, as `data-medal` rather than as three
   * colours chosen here: which three shades, and whether they are discs or
   * scarved snowballs, is the stylesheet's and so is each edition's.
   *
   * **A row pulled up from below the ten is preceded by three dots** rather
   * than by a rule, so the jump in the ranks reads as "and further down"
   * instead of as a gap in the board.
   */
  private drawBoard(board: SideBoard | null): void {
    if (board === null) {
      this.ui.board.replaceChildren(text("p", "side-empty", "The board could not be read."));
      return;
    }
    if (board.rows.length === 0) {
      this.ui.board.replaceChildren(text("p", "side-empty", board.empty));
      return;
    }
    const top = board.rows.slice(0, 10);
    const mine = board.rows.find((row) => row.mine);
    const below = mine !== undefined && !top.includes(mine);

    const head = document.createElement("div");
    head.className = "board-head";
    head.setAttribute("aria-hidden", "true");
    for (const [column, label] of [
      ["rank", "#"],
      ["who", "Climber"],
      ["metres", "Height"],
      ["time", "Time"],
    ] as const) {
      head.append(text("span", `board-head-${column}`, label));
    }

    const list = document.createElement("ol");
    list.className = "side-rows";
    for (const row of below && mine ? [...top, mine] : top) {
      if (below && row === mine) {
        const gap = document.createElement("li");
        gap.className = "side-gap";
        gap.setAttribute("aria-hidden", "true");
        for (let dot = 0; dot < 3; dot += 1) {
          const mark = document.createElement("span");
          mark.className = "side-gap-dot";
          gap.append(mark);
        }
        list.append(gap);
      }
      const item = document.createElement("li");
      if (row.mine) item.className = "mine";
      if (row.rank <= 3) item.dataset.medal = String(row.rank);
      if (row.summited) item.dataset.summited = "yes";
      item.append(text("span", "side-rank", String(row.rank)));
      const who = document.createElement("span");
      who.className = "side-who";
      who.append(text("span", "side-name", row.name));
      // The reader's own row is named as theirs rather than only tinted: a
      // colour is not a label, and the board is read as often as it is looked
      // at.
      if (row.mine) who.append(text("span", "side-you", "You"));
      item.append(who);
      item.append(text("span", "side-metres", `${row.metres} m`));
      item.append(text("span", "side-time", row.time));
      list.append(item);
    }
    const snow = this.cardSnow();
    if (snow === null) this.ui.board.replaceChildren(head, list);
    else this.ui.board.replaceChildren(snow, head, list);
  }

  /**
   * The highlights feed, in the room the brief reserved under the board.
   *
   * **Recent climbs, with the good ones marked** - the owner's choice. A board
   * answers "who is best" and this answers "has anyone played lately", which is
   * a different question and a different order: a climb from five minutes ago
   * that did not reach the top is on no board at all.
   *
   * A highlight is marked when its run is one of the rows listed above it, with
   * **that row's own rank**, matched by run id. Nothing is invented and nothing
   * can disagree with the board an inch above it.
   *
   * **The crown is a glyph and never a word.** Amendment 4.2 rules out
   * leaderboard text as a place the ending may be announced, and this sits
   * under a leaderboard - so a climb that reached the top wears the same small
   * crown the boards already draw and the feed says nothing about it.
   *
   * **Nothing until somebody has climbed.** No placeholder, no "no highlights
   * yet", no invented row: an empty feed is an empty box, which is what the
   * brief asked for while it was unbuilt and is still the right answer.
   */
  private drawHighlights(
    lately: readonly SideHighlight[] | null,
    board: SideBoard | null,
  ): void {
    if (lately === null || lately.length === 0) {
      this.ui.highlights.replaceChildren();
      return;
    }

    // The rank each listed row is printed with, so a highlight can borrow it.
    const ranked = new Map<string, number>();
    for (const row of (board?.rows ?? []).slice(0, 10)) ranked.set(row.runId, row.rank);

    const title = document.createElement("h3");
    title.className = "side-sub";
    const badge = document.createElement("span");
    badge.className = "side-sub-badge";
    badge.setAttribute("aria-hidden", "true");
    badge.append(drawn(this.deps.ornaments.latelyBadge));
    title.append(badge, text("span", "side-sub-words", "Lately"));
    const list = document.createElement("ol");
    list.className = "side-lately";
    const now = Date.now();
    for (const climb of lately) {
      const item = document.createElement("li");
      const rank = ranked.get(climb.runId);
      if (rank !== undefined) item.dataset.rank = String(rank);
      item.append(text("span", "lately-mark", rank === undefined ? "" : `#${rank}`));
      item.append(text("span", "lately-who", climb.name));
      const metres = text("span", "lately-metres", `${climb.metres} m`);
      if (climb.summited) metres.dataset.summited = "yes";
      item.append(metres);
      item.append(text("span", "lately-when", ago(climb.at, now)));
      list.append(item);
    }
    const snow = this.cardSnow();
    if (snow === null) this.ui.highlights.replaceChildren(title, list);
    else this.ui.highlights.replaceChildren(snow, title, list);
  }

  /* ----------------------------------------------------------- the strip */

  private model(): Tracker {
    return tracker({
      metres: this.height,
      bestMetres: this.best,
      bandMetres: this.deps.bandMetres,
      names: this.bands,
    });
  }

  private drawTracker(): void {
    const model = this.model();
    const top = model.bands.length - 1;
    if (top !== this.drawnTop) {
      this.drawnTop = top;
      this.growTracker(model);
    }
    this.labelTracker(model);
    this.markHere();
    this.place(model);
  }

  /**
   * Which section the climber is standing in, marked (prompt G1).
   *
   * **Worked out from the height, exactly as the rail is** - never from the
   * top of the rail, which is the higher of this run and the best and so is
   * often a band above the one being climbed. Nothing is marked between runs,
   * and nothing is marked during a replay: `height` is null for both, and a
   * replay's band is not this reader's to be shown.
   *
   * It says nothing new. The altitude readout in the corner of the climb has
   * named this height since spec 7.5, and the band's own name has been on the
   * rail since the panels shipped; this is which of them is the current one.
   */
  private markHere(): void {
    const band =
      this.height === null || this.deps.bandMetres <= 0
        ? null
        : Math.max(0, Math.floor(this.height / this.deps.bandMetres));
    // **Only when it has actually changed.** This is called on every tick the
    // climber's height moved, which is twice a second for a whole climb, and
    // writing an attribute that is already there would ask the style engine
    // about the margins of the screen while somebody is trying to land on a
    // rung. It is the same rule `moveMarker` follows.
    if (band === this.markedBand) return;
    this.markedBand = band;
    for (const seg of this.ui.tracker.querySelectorAll<HTMLElement>(".tracker-seg")) {
      if (band !== null && Number(seg.dataset.band) === band) seg.dataset.here = "yes";
      else delete seg.dataset.here;
    }
  }

  /**
   * Builds the rail, and afterwards only ever **adds** to it.
   *
   * A band that is reached brings one new section, and only that section
   * fades in: rebuilding the rail would fade the whole of it, which is far
   * more movement than reaching a band is worth and is more than rule 1
   * allows out at the side of a climb. The rail is rebuilt from nothing only
   * when it has to get shorter, which happens between runs and not during
   * one.
   */
  private growTracker(model: Tracker): void {
    let known = this.ui.tracker.querySelector<HTMLElement>(".tracker-known");
    const have = known === null ? -1 : known.querySelectorAll(".tracker-seg").length - 1;

    if (known === null || have > model.bands.length - 1) {
      const ornaments = this.deps.ornaments;
      const rail = document.createElement("div");
      rail.className = "tracker-rail";

      // The unlabelled cap, drawn as a cloud with the "?" inside it. Always
      // there, whatever the player has reached: a rail that lost its "?" at
      // the top would be a rail saying "this is the last one".
      const cap = document.createElement("div");
      cap.className = "tracker-cap";
      cap.setAttribute("aria-hidden", "true");
      const motes = document.createElement("span");
      motes.className = "tracker-motes";
      motes.append(drawn(ornaments.motes));
      const cloud = document.createElement("span");
      cloud.className = "tracker-cloud";
      cloud.append(drawn(ornaments.cap));
      cloud.append(text("span", "tracker-cloud-mark", "?"));
      cap.append(cloud, motes);
      rail.append(cap);

      known = document.createElement("div");
      known.className = "tracker-known";

      // The rail's own art: a gold bar, or a twisted rope. Drawn once, behind
      // the sections, and never touched again.
      const art = document.createElement("span");
      art.className = "tracker-rail-art";
      art.setAttribute("aria-hidden", "true");
      art.append(drawn(ornaments.rail));

      const at = document.createElement("span");
      at.className = "tracker-at";
      at.setAttribute("aria-hidden", "true");
      at.hidden = true;
      const youMark = document.createElement("span");
      youMark.className = "tracker-at-mark";
      youMark.append(drawn(ornaments.you));
      at.append(youMark, text("span", "tracker-at-tag", "You"));

      const best = document.createElement("span");
      best.className = "tracker-best";
      best.setAttribute("aria-hidden", "true");
      best.hidden = true;
      best.append(text("span", "tracker-best-tag", "Best"));

      known.append(art, at, best);
      rail.append(known);

      // The foot of the climb. A label here is allowed - it says where the
      // bottom is, which every player can see, and says nothing about the top.
      const foot = document.createElement("div");
      foot.className = "tracker-foot";
      const slab = document.createElement("span");
      slab.className = "tracker-base";
      slab.setAttribute("aria-hidden", "true");
      slab.append(drawn(ornaments.base));
      foot.append(slab, text("span", "tracker-foot-label", ornaments.baseLabel));
      rail.append(foot);

      const children: (HTMLElement | DocumentFragment)[] = [];
      if (ornaments.hanging !== "") {
        const hanging = document.createElement("span");
        hanging.className = "tracker-hanging";
        hanging.setAttribute("aria-hidden", "true");
        hanging.append(drawn(ornaments.hanging));
        children.push(hanging);
      }
      children.push(rail);
      const snow = this.cardSnow();
      if (snow !== null) children.push(snow);
      this.ui.tracker.replaceChildren(...children);
      this.lastMarker = -1;
      this.markedBand = -1;
    }

    // `.tracker-known` is drawn bottom-up, so a section appended here arrives
    // at the top of the rail, which is where a newly reached band belongs.
    for (const band of model.bands) {
      if (known.querySelector(`[data-band="${band.index}"]`) !== null) continue;
      const seg = document.createElement("div");
      seg.className = "tracker-seg";
      seg.dataset.band = String(band.index);
      // A node at the boundary this section starts at, so the rail is beaded
      // at every band edge the player has crossed.
      const node = document.createElement("span");
      node.className = "tracker-node";
      node.setAttribute("aria-hidden", "true");
      seg.append(node);
      const label = document.createElement("span");
      label.className = "tracker-seg-label";
      // Two digits, and the band's ordinal rather than its index: "01" is the
      // first band. It is a name for the section the player is standing in and
      // says nothing about how many there are - no total, no "of", no bar.
      label.append(text("span", "tracker-seg-no", String(band.index + 1).padStart(2, "0")));
      label.append(text("span", "tracker-seg-name", band.name ?? ""));
      seg.append(label);
      known.append(seg);
    }
  }

  /** The name of a band whose section was built before its name arrived. */
  private labelTracker(model: Tracker): void {
    for (const band of model.bands) {
      const name = this.ui.tracker.querySelector<HTMLElement>(
        `[data-band="${band.index}"] .tracker-seg-name`,
      );
      if (name && name.textContent !== (band.name ?? "")) name.textContent = band.name ?? "";
    }
  }

  /** Where the two markers belong, from the model. */
  private place(model: Tracker = this.model()): void {
    this.markerAt = model.at ?? 0;
    const best = this.ui.tracker.querySelector<HTMLElement>(".tracker-best");
    if (best) {
      best.hidden = model.best === null;
      if (model.best !== null) best.style.setProperty("--at", String(model.best));
    }
  }

  /**
   * Moves the height marker.
   *
   * On a timer rather than per frame, and written only when the position has
   * actually changed by a whole percent of the rail: a custom property written
   * sixty times a second would ask the style engine to think about the margins
   * of the screen while the player is trying to land on a rung.
   */
  private moveMarker(): void {
    const at = this.ui.tracker.querySelector<HTMLElement>(".tracker-at");
    if (at === null) return;
    at.hidden = this.height === null;
    if (this.height === null) return;
    const step = Math.round(this.markerAt * 100) / 100;
    if (step === this.lastMarker) return;
    this.lastMarker = step;
    at.style.setProperty("--at", String(step));
  }

  /* --------------------------------------------------------- between runs */

  /**
   * The game-over panel: this run against the best, the equipped skin, and a
   * profile card when a wallet is connected.
   *
   * **Nothing is said about a wallet that is not connected.** No prompt, no
   * nag, no empty slot: a wallet is optional (Phase 4, ground rule 2), and a
   * panel that asked for one every time a run ended would be the opposite of
   * optional.
   */
  async showRunEnd(run: { readonly metres: number; readonly newBest: boolean }): Promise<void> {
    if (!this.on) return;
    try {
      const block = document.createElement("div");

      const figure = document.createElement("p");
      figure.className = "side-run";
      figure.append(text("span", "side-run-value", asMetres(run.metres)));
      const note = run.newBest
        ? "A new best"
        : this.best > 0
          ? `Your best is ${asMetres(this.best)}`
          : "";
      if (note !== "") figure.append(text("span", "side-run-note", note));
      block.append(figure);

      const skin = this.deps.skin();
      if (skin !== null) {
        const wrap = document.createElement("div");
        wrap.className = "side-skin";
        const art = document.createElement("img");
        art.src = skin.art;
        art.alt = "";
        art.width = 44;
        art.height = 44;
        wrap.append(art);
        wrap.append(text("span", "side-skin-name", skin.name));
        block.append(wrap);
      }

      const wallet = await this.deps.wallet().catch(() => null);
      if (wallet !== null) {
        const card = document.createElement(wallet.href === null ? "div" : "a");
        card.className = "side-card";
        if (wallet.href !== null) (card as HTMLAnchorElement).href = wallet.href;
        card.append(text("span", "side-card-name", wallet.name));
        if (wallet.named) card.append(text("span", "side-card-tag", "SuiNS"));
        block.append(card);
      }

      const snow = this.cardSnow();
      this.ui.extra.replaceChildren(...(snow === null ? [block] : [snow, block]));
      this.ui.extra.hidden = false;
    } catch {
      // The run is over and the panel is decoration. Say nothing.
    }
  }

  private clearRunEnd(): void {
    this.ui.extra.hidden = true;
    this.ui.extra.replaceChildren();
  }
}
