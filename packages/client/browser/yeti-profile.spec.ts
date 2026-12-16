import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import AxeBuilder from "@axe-core/playwright";
import { type Page, type TestInfo, expect, test } from "@playwright/test";
import { installServer } from "./server.js";

/**
 * The public profile page (amendment 8.5) and the congratulations panel
 * (§8.7.4), Y1 milestone 4.
 *
 * What is held here is the milestone's acceptance criteria in the browser: a
 * wallet with runs, a wallet with none, the trophy cabinet with its locked
 * slot and its progress, a "My profile" link once a wallet is connected, the
 * summit panel filled entirely from the server, zero accessibility violations,
 * and the page at phone width.
 *
 * **The trophies come from the fake server**, because on the real server they
 * come from the verifier: the page holds no list of badges, so a spec that
 * wrote one here would be testing something the page does not do.
 */

const SHOTS = join(dirname(fileURLToPath(import.meta.url)), "../../../artifacts/yeti-screens");

const shoot = async (page: Page, info: TestInfo, name: string): Promise<void> => {
  const body = await page.screenshot({ fullPage: true });
  await info.attach(name, { body, contentType: "image/png" });
  mkdirSync(SHOTS, { recursive: true });
  writeFileSync(join(SHOTS, `${name}.png`), body);
};

const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1440, height: 900 };

const ADDRESS = `0x${"1".repeat(63)}2`;
const SHORT = "0x1111…1112";

/** A badge's picture, at the opaque address the server derives (§8.7.1). */
const ART = `/v1/yeti/badge/${"ab".repeat(16)}`;
const SUMMIT_ART = `/v1/yeti/badge/${"cd".repeat(16)}`;

const CLIMBER_LOCKED = {
  slot: "climber",
  name: "Yeti Climber",
  state: "locked",
  art: ART,
  how: "Ten verified Yeti Jump climbs.",
  progress: { have: 7, need: 10 },
};

const RUNS = [
  {
    metres: 4210,
    frames: 9000,
    at: Date.UTC(2026, 10, 24, 1, 0, 0),
    summited: false,
    characterId: "lofi_the_yeti",
    runId: "11111111-2222-4333-8444-555555555555",
  },
  {
    metres: 1870,
    frames: 6000,
    at: Date.UTC(2026, 10, 20, 1, 0, 0),
    summited: false,
    characterId: "lofi_the_yeti",
    runId: "22222222-3333-4444-8555-666666666666",
  },
];

const open = async (page: Page, profile: Record<string, unknown>): Promise<void> => {
  await installServer(page, { wallets: true, yetiProfile: profile });
  await page.goto(`/yeti/player/${ADDRESS}`);
};

test.describe("a wallet's public profile", () => {
  test("shows the name, the address, the climbs and the cabinet", async ({ page }, info) => {
    await page.setViewportSize(DESKTOP);
    await open(page, {
      name: SHORT,
      named: false,
      runs: 7,
      top: RUNS,
      trophies: [CLIMBER_LOCKED],
    });

    await expect(page.locator("#profile-name")).toHaveText(SHORT);
    // The name is for recognising; the address is for being sure.
    await expect(page.locator("#profile-address")).toHaveText(ADDRESS);
    await expect(page.locator("#profile-runs tr")).toHaveCount(2);
    await expect(page.locator("#profile-runs tr").first()).toContainText("4210 m");
    await expect(page.locator("#profile-runs tr").first()).toContainText("Lofi The Yeti");
    await expect(page.locator("#profile-count")).toHaveText("7");
    await expect(page.locator("#profile-progress-line")).toContainText("7 of 10 runs");

    const trophies = page.locator("#profile-trophies .trophy");
    await expect(trophies).toHaveCount(1);
    await expect(trophies.first()).toContainText("Yeti Climber");
    await expect(trophies.first()).toContainText("Locked");
    await expect(trophies.first()).toContainText("7 of 10 runs");

    await shoot(page, info, "yeti-profile-desktop");
  });

  test("gives a wallet that has never played a page, not a 404", async ({ page }) => {
    await open(page, {
      name: SHORT,
      runs: 0,
      top: [],
      trophies: [{ ...CLIMBER_LOCKED, progress: { have: 0, need: 10 } }],
    });
    await expect(page.locator("#profile-none")).toBeVisible();
    await expect(page.locator("#profile-runs-panel")).toBeHidden();
    await expect(page.locator("#profile-count")).toHaveText("0");
    // The locked slot is still there: it is the badge that tells a new player
    // there is something to earn.
    await expect(page.locator("#profile-trophies .trophy")).toHaveCount(1);
  });

  test("links each climb back to its replay", async ({ page }) => {
    await open(page, { runs: 2, top: RUNS, trophies: [CLIMBER_LOCKED] });
    await expect(page.locator("#profile-runs a").first()).toHaveAttribute(
      "href",
      `/yeti/play?watch=${RUNS[0]?.runId}`,
    );
  });

  test("draws the cabinet the server sent, and nothing else", async ({ page }) => {
    // A wallet that has summited is sent a second slot; the page draws two
    // without knowing what either of them is (§8.7.1).
    await open(page, {
      runs: 12,
      summited: true,
      top: RUNS,
      trophies: [
        { ...CLIMBER_LOCKED, state: "earned", mintNote: "Earned. Not minted yet." },
        {
          slot: "summit",
          name: "A badge the page was told about",
          state: "earned",
          art: SUMMIT_ART,
          how: "Earned by doing something the page knows nothing about.",
          mintNote: "Earned. Not minted yet.",
        },
      ],
    });
    const trophies = page.locator("#profile-trophies .trophy");
    await expect(trophies).toHaveCount(2);
    await expect(trophies.nth(1)).toContainText("A badge the page was told about");
    await expect(trophies.nth(1).locator("img")).toHaveAttribute("src", SUMMIT_ART);
    /**
     * The line under the slot is the **server's words**, drawn as text.
     *
     * Y1 drew this as a disabled button that said minting opens soon. From
     * Y2 a button appears only where the server said `mintable`, and the
     * note is a line of prose - so a reader who is not this wallet sees what
     * the badge's state is and no button at all (§8.8.10). `yeti-mint.spec.ts`
     * covers the button itself.
     */
    await expect(trophies.nth(1).locator(".trophy-mint-note")).toHaveText(
      "Earned. Not minted yet.",
    );
    await expect(trophies.nth(1).locator("button")).toHaveCount(0);
  });

  /**
   * The owner's answer to open question 16, 30 November 2026.
   *
   * Somebody who mints a badge in December and discovers in January that it
   * was a rehearsal has a fair complaint, so the pages say it now - while Y2
   * is live, not when Y3 resets the runs (§8.9).
   */
  test("says plainly that these are test badges on Testnet", async ({ page }) => {
    await open(page, { runs: 7, top: RUNS, trophies: [CLIMBER_LOCKED] });
    const note = page.locator(".testnet-note");
    await expect(note).toBeVisible();
    await expect(note).toContainText("Sui Testnet");
    await expect(note).toContainText("do not carry over");
    // It names no badge, which is what lets it be a static line in the page.
    await expect(note).not.toContainText("Summit");
  });

  test("says so when the address in the link is not an address", async ({ page }) => {
    await installServer(page, { wallets: true });
    await page.goto("/yeti/player/lofi");
    await expect(page.locator("#profile-status")).toContainText("not a Sui wallet address");
  });

  test("offers My profile once a wallet is connected", async ({ page }) => {
    await installServer(page, { wallets: true, sessionAddress: ADDRESS });
    await page.goto(`/yeti/player/${ADDRESS}`);
    await expect(page.locator("#my-profile")).toHaveAttribute(
      "href",
      `/yeti/player/${ADDRESS}`,
    );
  });

  test("has no accessibility violations", async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    await open(page, { runs: 7, top: RUNS, trophies: [CLIMBER_LOCKED] });
    await expect(page.locator("#profile-trophies .trophy")).toHaveCount(1);
    const results = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
      .analyze();
    expect(results.violations).toEqual([]);
  });

  test("reads on a phone, with nothing hanging off the side", async ({ page }, info) => {
    await page.setViewportSize(PHONE);
    await open(page, { runs: 7, top: RUNS, trophies: [CLIMBER_LOCKED] });
    await expect(page.locator("#profile-runs tr")).toHaveCount(2);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(1);
    await shoot(page, info, "yeti-profile-phone");
  });
});

test.describe("the congratulations panel (amendment 8.7.4)", () => {
  interface Handle {
    startRun: () => Promise<void>;
    game: { currentPhase: string; state: { nextRow: number }; begin: () => void };
  }

  const REVEAL = {
    title: "You reached the summit.",
    lines: ["A line the server chose.", "And another."],
    trophy: {
      slot: "summit",
      name: "A badge the page was told about",
      state: "earned",
      art: SUMMIT_ART,
      how: "Earned at the summit.",
      mintNote: "Minting opens soon.",
    },
  };

  /** A whole Yeti climb, signed in, ending on the result screen. */
  const climb = async (page: Page): Promise<void> => {
    await page.waitForFunction(() =>
      Boolean((window as never as { __cosmicJump?: unknown }).__cosmicJump),
    );
    /**
     * Wait for the wallet session to land before opening a run.
     *
     * Yeti Jump refuses a climb without one (§8.1.3), and the page only
     * learns it has one once `sessionState()` has answered - so `startRun()`
     * before that does nothing at all, the phase never reaches "ready", and
     * the test sits there until it times out on a start screen that still
     * says "Connect a Sui wallet to climb here".
     *
     * It was a race from Y1 and it stayed hidden while the dev server was
     * fast enough to win it. The production build is slower and lost it. The
     * enabled Climb button is the page's own signal that the session is in,
     * and it is what `yeti-wallet.spec.ts` already waits for.
     */
    await expect(page.locator("#attract-go")).toBeEnabled({ timeout: 20_000 });
    await page.evaluate(async () => {
      await (window as never as { __cosmicJump: Handle }).__cosmicJump.startRun();
    });
    await page.waitForFunction(
      () =>
        (window as never as { __cosmicJump: Handle }).__cosmicJump.game.currentPhase === "ready",
    );
    await page.evaluate(() => {
      const { game } = (window as never as { __cosmicJump: Handle }).__cosmicJump;
      // Past every row there will ever be: nothing to land on, so the climb
      // is a short fall and the result screen arrives.
      game.state.nextRow = 100_000;
      game.begin();
    });
    await expect(page.locator("#result")).toBeVisible({ timeout: 20_000 });
  };

  test("is empty in the page itself, before any server fills it", async ({ page }) => {
    await installServer(page, { wallets: true, sessionAddress: ADDRESS });
    await page.goto("/yeti/play");
    const panel = page.locator("#summit-panel");
    await expect(panel).toHaveCount(1);
    // The bundle has a panel with nothing in it (§8.7.1).
    await expect(panel).toBeHidden();
    expect((await panel.innerHTML()).trim()).toBe("");
  });

  test("stays empty on a climb that did not reach the summit", async ({ page }) => {
    await installServer(page, {
      wallets: true,
      sessionAddress: ADDRESS,
      yetiProfile: { runs: 1, top: [], trophies: [CLIMBER_LOCKED] },
    });
    await page.goto("/yeti/play");
    await climb(page);
    await expect(page.locator("#result-status")).toContainText("Verified");
    await expect(page.locator("#summit-panel")).toBeHidden();
  });

  test("says what the server sent, and nothing the page knew", async ({ page }, info) => {
    await installServer(page, {
      wallets: true,
      sessionAddress: ADDRESS,
      summitedSubmission: true,
      yetiProfile: { runs: 1, summited: true, top: [], trophies: [], reveal: REVEAL },
    });
    await page.goto("/yeti/play");
    await climb(page);

    const panel = page.locator("#summit-panel");
    await expect(panel).toBeVisible();
    await expect(panel).toContainText("You reached the summit.");
    await expect(panel).toContainText("A line the server chose.");
    await expect(panel).toContainText("A badge the page was told about");
    await expect(panel.locator("img")).toHaveAttribute("src", SUMMIT_ART);
    // Y1's Mint button says minting opens soon, and goes to their profile,
    // which is where Y2 makes it live.
    await expect(panel.locator("a.summit-mint")).toHaveAttribute(
      "href",
      `/yeti/player/${ADDRESS}`,
    );
    await expect(panel).toContainText("Minting opens soon.");
    await shoot(page, info, "yeti-summit-panel");
  });

  test("has no accessibility violations with the panel open", async ({ page }) => {
    await installServer(page, {
      wallets: true,
      sessionAddress: ADDRESS,
      summitedSubmission: true,
      yetiProfile: { runs: 1, summited: true, top: [], trophies: [], reveal: REVEAL },
    });
    await page.goto("/yeti/play");
    await climb(page);
    await expect(page.locator("#summit-panel")).toBeVisible();
    const results = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
      .analyze();
    expect(results.violations.map((violation) => violation.id)).toEqual([]);
  });
});
