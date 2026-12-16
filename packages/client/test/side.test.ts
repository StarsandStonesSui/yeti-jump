/**
 * What the side panels say (the desktop panels brief, items 2 and 3).
 *
 * The two things worth testing without a browser are the two that are easy to
 * get quietly wrong:
 *
 * - **the tracker must not give the summit away.** The climb is finite and the
 *   client is never told how high it goes (amendment 4.2.2), so the strip may
 *   only ever show bands the player has stood in. A bug here would not look
 *   like a bug: it would look like a helpful tracker that happened to tell
 *   everybody how many bands there are;
 * - **"X m to beat #N" is arithmetic**, and off-by-one arithmetic at that: a
 *   tie is broken by time, so equalling the score above you is not passing it.
 *
 * The stylesheet's own claims - that nothing out at the sides applies to a
 * phone, and that every fade is off under reduced motion - are asserted
 * against the stylesheet text, the way `viewport.test.ts` asserts its rule.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ago, metres, runs, toBeat, tracker } from "../src/side/model.js";
import { controlsHint } from "../src/input.js";

const BAND = 500;

const strip = (reached: number | null, best = 0, names: Record<number, string> = {}) =>
  tracker({ metres: reached, bestMetres: best, bandMetres: BAND, names });

describe("the band tracker", () => {
  it("shows one section for a player on their first metre", () => {
    const model = strip(3);
    expect(model.bands.map((band) => band.index)).toEqual([0]);
  });

  it("shows only the bands the climber has stood in", () => {
    // 1,100 m is inside band 2 (0-500, 500-1000, 1000-1500).
    const model = strip(1100);
    expect(model.bands.map((band) => band.index)).toEqual([0, 1, 2]);
  });

  it("counts the best climb as reached, between runs", () => {
    const model = strip(null, 1600);
    expect(model.bands.map((band) => band.index)).toEqual([0, 1, 2, 3]);
    expect(model.at, "no marker between runs").toBeNull();
    expect(model.best).toBeGreaterThan(0);
  });

  it("never grows beyond the higher of the run and the best", () => {
    // The run on screen is low and the best is high: the strip is the best's.
    expect(strip(10, 2400).bands).toHaveLength(5);
    // And the other way round.
    expect(strip(2400, 10).bands).toHaveLength(5);
  });

  it("labels only the bands whose names this device holds", () => {
    const model = strip(700, 0, { 0: "Foothills" });
    expect(model.bands[0]?.name).toBe("Foothills");
    expect(model.bands[1]?.name, "a band reached but not named").toBeNull();
  });

  it("puts both markers inside the labelled part of the strip, never above it", () => {
    // Half way up band 1 of two: 750 of a 1,000 m strip.
    const model = strip(750, 400);
    expect(model.at).toBeCloseTo(0.75, 5);
    expect(model.best).toBeCloseTo(0.4, 5);
    for (const at of [model.at, model.best]) {
      expect(at).not.toBeNull();
      expect(at as number).toBeGreaterThanOrEqual(0);
      // One is the top of the highest band reached. The "?" section is drawn
      // above that, so no marker can be in it.
      expect(at as number).toBeLessThanOrEqual(1);
    }
  });

  it("is the same shape at the top of the climb as anywhere else", () => {
    // Whatever height is reached, the model says "these bands" and nothing
    // about how many there are or whether this is the last.
    const high = strip(5200);
    expect(Object.keys(high)).toEqual(["bands", "at", "best"]);
    expect(high.bands.at(-1)?.index).toBe(10);
  });
});

describe("the metres to the next rank", () => {
  const board = [
    { rank: 1, metres: 900 },
    { rank: 2, metres: 700 },
    { rank: 3, metres: 400 },
  ];

  it("says nothing against an empty board", () => {
    expect(toBeat([], null, 100)).toBeNull();
  });

  it("measures a listed player against the row above them", () => {
    expect(toBeat(board, { rank: 3, metres: 400 }, 400)).toBe("301 m to beat #2");
  });

  it("needs one more metre than a tie, because a tie is broken by time", () => {
    expect(toBeat(board, { rank: 2, metres: 700 }, 700)).toBe("201 m to beat #1");
  });

  it("says nothing to the player at the top", () => {
    expect(toBeat(board, { rank: 1, metres: 900 }, 900)).toBeNull();
  });

  it("names the lowest listed rank for a player below the list", () => {
    // Rank 40 on a board that lists three: the next rank the client can see
    // is #3, and that is what it says. It never invents #39.
    expect(toBeat(board, { rank: 40, metres: 120 }, 120)).toBe("281 m to beat #3");
  });

  it("measures a player with no entry against the lowest listed score", () => {
    expect(toBeat(board, null, 250)).toBe("151 m to make the board");
  });

  it("measures a player who has never climbed from nothing", () => {
    expect(toBeat(board, null, 0)).toBe("401 m to make the board");
  });

  it("says so when a best already beats the bottom of the board", () => {
    expect(toBeat(board, null, 500)).toBe("Your best would make the board");
  });
});

describe("how long ago a climb was", () => {
  const now = Date.UTC(2026, 11, 2, 12, 0, 0);
  const since = (ms: number): string => ago(now - ms, now);

  it("says just now for anything under a minute", () => {
    expect(since(0)).toBe("just now");
    expect(since(59_000)).toBe("just now");
  });

  it("counts minutes, then hours, then days, then weeks", () => {
    expect(since(60_000)).toBe("1m ago");
    expect(since(59 * 60_000)).toBe("59m ago");
    expect(since(60 * 60_000)).toBe("1h ago");
    expect(since(23 * 3_600_000)).toBe("23h ago");
    expect(since(24 * 3_600_000)).toBe("1d ago");
    expect(since(6 * 86_400_000)).toBe("6d ago");
    expect(since(7 * 86_400_000)).toBe("1w ago");
  });

  /**
   * A climb's time is the server's and the reader's clock is their own, so the
   * two can disagree by minutes. "in 4m ago" would be the clock's fault and
   * would look like the game's.
   */
  it("never reads as the future when the two clocks disagree", () => {
    expect(since(-4 * 60_000)).toBe("just now");
  });
});

describe("the small print", () => {
  it("groups a height the way the reader's own locale does", () => {
    expect(metres(1284)).toMatch(/^1.284 m$/);
    expect(metres(0)).toBe("0 m");
  });

  it("counts one run as one run", () => {
    expect(runs(1)).toBe("1 run");
    expect(runs(0)).toBe("0 runs");
    expect(runs(12)).toBe("12 runs");
  });
});

describe("the controls hint", () => {
  /**
   * Built from the bindings rather than written out, which is what the brief
   * asks for: the hint cannot name a key the game does not listen for.
   */
  it("names the first key bound to each job", () => {
    expect(controlsHint()).toBe("← → to move · Space to fire");
  });
});

describe("the stylesheet", () => {
  const css = readFileSync(fileURLToPath(new URL("../src/style.css", import.meta.url)), "utf8");

  it("gates every panel rule on the attribute the script writes", () => {
    // The panels are display:none by default and are only ever shown under
    // `body[data-panels="on"]`, so a phone, a tablet and a narrow window see
    // exactly what they saw before.
    expect(css).toContain('body[data-panels="on"][data-screen="climbing"] .side');
    const base = css.slice(css.indexOf("\n.side {"));
    expect(base.slice(0, base.indexOf("}"))).toContain("display: none");
  });

  it("hides the thumb controls where the pointer is precise", () => {
    expect(css).toContain('body[data-pointer="fine"] #controls');
  });

  /**
   * The three rules that keep the panels from costing the climb frames.
   *
   * Each of them was measured, each was worth between a tenth and a third of
   * the frame rate in WebKit, and each is the kind of thing somebody would put
   * back without noticing - a blur is the obvious way to blur something, a
   * gradient is prettier than a flat wash, and `bottom` is the obvious way to
   * place a marker. The brief's condition is that the game's frame rate must
   * not drop, and this is what holds it.
   */
  const ruleFor = (selector: string): string => {
    const at = css.indexOf(`\n${selector} {`);
    expect(at, `${selector} is in the stylesheet`).toBeGreaterThan(-1);
    const open = css.indexOf("{", at);
    // Declarations only. These rules are heavily commented, and a comment
    // explaining why there is no `filter` here contains the word "filter".
    return css.slice(open + 1, css.indexOf("}", open)).replace(/\/\*[\s\S]*?\*\//g, "");
  };

  it("blurs the sky in a picture, never with a filter", () => {
    expect(ruleFor(".sky-layer")).not.toContain("filter");
  });

  it("keeps the sky out from behind the column", () => {
    // One pane per margin, each as wide as the margin: nothing of it is under
    // the canvas, so nothing of it is redrawn when the canvas is.
    expect(ruleFor(".sky-pane")).toContain("width: var(--side-w)");
    expect(ruleFor("#sky")).not.toContain("background");
  });

  it("moves the height marker by transform, not by layout", () => {
    const marker = ruleFor(".tracker-at");
    expect(marker).toContain("transition: transform");
    expect(marker).not.toContain("transition: bottom");
  });

  /**
   * **The selector moved, the check did not** (prompt G1).
   *
   * `.side-stats` is no longer a box: it is a container of chips and a
   * banner, each of which is. The rule that dresses the panels' boxes is
   * therefore the one below, and what is asserted about it is word for word
   * what was asserted about the old one - one flat colour, no gradient, no
   * inset shadow. Each of those was worth about a third of WebKit's frame
   * rate when it was measured (DECISIONS.md, "The panels must not cost the
   * climb frames"), and each is the kind of thing somebody would put back
   * without noticing.
   */
  it("gives the panel boxes one flat colour rather than a gradient", () => {
    const boxes = ruleFor(
      ".side-stats .chip,\n.side-stats .banner,\n.side-board,\n.side-extra,\n.side-highlights:not(:empty),\n.tracker",
    );
    expect(boxes).toContain("background: var(--side-wash)");
    expect(boxes).not.toContain("gradient");
    expect(boxes).not.toContain("inset");
  });

  /**
   * And the same three, over the whole of the section rather than one rule.
   *
   * Prompt G1 added a great deal of drawn furniture out here - plaques,
   * snowcaps, a vine, a rope, medals - and every one of them had an obvious
   * implementation that is on the brief's forbidden list. This reads the
   * section once and says that none of them is in it.
   */
  it("keeps blurs, gradients and inset shadows out of the panels entirely", () => {
    const from = css.indexOf("/* ------------------------------------------------- the desktop side panels");
    expect(from, "the side-panel section is in the stylesheet").toBeGreaterThan(-1);
    const section = css.slice(from).replace(/\/\*[\s\S]*?\*\//g, "");
    for (const banned of ["gradient", "backdrop-filter", "inset 0", "box-shadow: inset"]) {
      expect(section, `no ${banned} beside the column`).not.toContain(banned);
    }
    // A hard offset shadow is allowed and is the look: a solid rectangle with
    // no blur radius. A blurred one is not, so no shadow may carry a third
    // length before its colour.
    for (const shadow of section.matchAll(/box-shadow:([^;]*);/g)) {
      expect(shadow[1], "a panel shadow has no blur radius").toMatch(/^\s*0 \d+px 0 var\(--side-outline\)\s*$/);
    }
  });

  it("switches instantly instead of cross-fading under reduced motion", () => {
    const at = css.indexOf("--sky-fade: 0ms");
    expect(at, "reduced motion sets the sky fade to nothing").toBeGreaterThan(-1);
    expect(css.lastIndexOf("prefers-reduced-motion", at)).toBeGreaterThan(-1);
  });
});
