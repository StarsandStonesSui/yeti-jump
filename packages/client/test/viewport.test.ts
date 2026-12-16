/**
 * The stage is sized to the **visible** viewport (Phase 3H).
 *
 * A phone browser's toolbar slides away as you scroll, so there are two
 * heights: the large viewport with the toolbar gone, which `height: 100%`
 * resolves against, and the small one you are looking at, which
 * `window.innerHeight` reports and which the canvas is sized from. The
 * difference is the height of the toolbar - and the steering and fire
 * controls hang off the bottom of the stage, which puts them exactly in that
 * gap. The owner opened the published game on their phone and had nothing to
 * steer with.
 *
 * This is a test of the stylesheet rather than of a rendered page, on
 * purpose: no browser the suite can drive has a toolbar that slides, so the
 * bug cannot be reproduced in Playwright and a test that drove a page would
 * have passed before the fix as happily as after it. What can be checked is
 * that the rule says what it has to say, and why.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const css = readFileSync(fileURLToPath(new URL("../src/style.css", import.meta.url)), "utf8");

/** The declarations inside one rule, by its selector. */
const ruleFor = (selector: string): string => {
  const at = css.indexOf(selector);
  expect(at, `${selector} is in the stylesheet`).toBeGreaterThan(-1);
  const open = css.indexOf("{", at);
  const close = css.indexOf("}", open);
  return css.slice(open + 1, close);
};

describe("the stage follows the visible viewport", () => {
  for (const selector of ["html,\nbody {", "#stage {"]) {
    it(`${selector.replace(/[\n{ ]/g, "")} is sized in dvh`, () => {
      const rule = ruleFor(selector);
      expect(rule).toContain("height: 100dvh");
    });

    it(`${selector.replace(/[\n{ ]/g, "")} keeps a fallback for a browser without dvh`, () => {
      // The order matters: the later declaration wins where it is understood,
      // and is ignored entirely where it is not.
      const rule = ruleFor(selector);
      const fallback = rule.indexOf("height: 100%");
      const dynamic = rule.indexOf("height: 100dvh");
      expect(fallback).toBeGreaterThan(-1);
      expect(dynamic).toBeGreaterThan(fallback);
    });
  }

  it("the controls are still anchored to the bottom of the stage", () => {
    // Which is the arrangement the fix makes safe, rather than one it
    // replaces: a control positioned from the bottom is a control under a
    // thumb, whatever the screen.
    expect(ruleFor(".control {")).toContain("bottom: calc(env(safe-area-inset-bottom, 0px) + 20px)");
  });
});
