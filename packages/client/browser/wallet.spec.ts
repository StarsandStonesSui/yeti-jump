/**
 * The Connect wallet button on the start screen (amendment 7.1, Phase 4A
 * milestone 2).
 *
 * **The point of this file is everything that still works without a wallet.**
 * No browser in this suite has a Sui wallet installed, which is exactly the
 * case the brief asks about and exactly the case almost every play-tester is
 * in. A wallet is optional, connecting changes nothing about play, and these
 * are the tests that say so rather than hoping.
 */
import AxeBuilder from "@axe-core/playwright";
import { type Page, expect, test } from "@playwright/test";
import { PLAYER_TOKEN, installServer } from "./server.js";

/** 0x then 64 hex, as a real Sui address is. */
const ADDRESS = `0x${"1234567890abcdef".repeat(4)}`;

const audit = (page: Page) =>
  new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "best-practice"]);

const ready = async (page: Page): Promise<void> => {
  await page.waitForFunction(() =>
    Boolean((window as never as { __cosmicJump?: unknown }).__cosmicJump),
  );
};

/**
 * Somebody who has climbed here before, so the page has a player token.
 *
 * A link belongs to a token (amendment 7.1.4), so asking what is linked only
 * means anything once there is one. A first-time visitor has none - the token
 * is issued on the first `open`, or by the challenge route - which is its own
 * case and is covered above.
 */
const asReturningPlayer = async (page: Page): Promise<void> => {
  await page.addInitScript(
    ([key, token]) => {
      window.localStorage.setItem(key as string, token as string);
    },
    ["cosmic-jump:player", PLAYER_TOKEN],
  );
};

test.describe("the start screen with no wallet installed", () => {
  test("plays exactly as it did, and a climb still starts", async ({ page }) => {
    const log = await installServer(page, { wallets: true });
    await page.goto("/play");
    await ready(page);

    // Everything the start screen is actually for is untouched.
    await expect(page.locator("#attract-go")).toBeVisible();
    await expect(page.locator("#nickname")).toBeVisible();
    await expect(page.locator("#attract-board")).toBeVisible();

    // And the climb opens, which is the thing that must not have changed.
    await page.evaluate(async () => {
      await (
        window as never as { __cosmicJump: { startRun: () => Promise<void> } }
      ).__cosmicJump.startRun();
    });
    await page.waitForFunction(
      () =>
        (window as never as { __cosmicJump: { game: { currentPhase: string } } }).__cosmicJump.game
          .currentPhase === "ready",
    );
    expect(log.opens.length).toBe(1);
  });

  test("offers the button, and lists Slush first", async ({ page }) => {
    await installServer(page, { wallets: true });
    await page.goto("/play");
    await ready(page);

    const connect = page.locator("#wallet-connect");
    await expect(connect).toBeVisible();
    await connect.click();

    /*
     * **No wallet extension is installed in this browser, and a wallet is
     * still offered.** dApp Kit registers Slush as a web wallet, so a player
     * with nothing installed - which is nearly every play-tester on a phone -
     * can still connect, and Slush is first as the brief asks. That is a
     * better answer than the "install a wallet first" dead end this test was
     * originally written expecting, and it is worth a test of its own because
     * it is the path almost everyone who connects will take.
     */
    const choices = page.locator("#wallet-choices");
    await expect(choices).toBeVisible();
    const names = await choices.locator("button").allInnerTexts();
    expect(names.length).toBeGreaterThan(0);
    expect(names[0]).toContain("Slush");
  });

  test("asks the server for nothing until the button is pressed", async ({ page }) => {
    const log = await installServer(page, { wallets: true });
    await page.goto("/play");
    await ready(page);
    // Reading what is linked is a read. No challenge is minted for somebody
    // who has only looked at the start screen.
    expect(log.walletChallenges).toEqual([]);
  });

  test("does not load the wallet library until the button is pressed", async ({ page }) => {
    // dApp Kit is a large dependency and almost nobody here will connect a
    // wallet, so it lives in a chunk of its own and is fetched on demand.
    /*
     * Counted as **script requests**, not by name. Against the dev server the
     * chunk is called `@mysten_dapp-kit-core.js` and a name would do; in the
     * production build Vite hashes it to something like `index-CYWHO4d8.js`,
     * where no name survives to match. This suite runs both ways, so the
     * claim has to be one that holds in both: nothing more is fetched until
     * the button is pressed, and something is after.
     */
    const scripts: string[] = [];
    page.on("request", (request) => {
      if (request.resourceType() === "script") scripts.push(request.url());
    });

    await installServer(page, { wallets: true });
    await page.goto("/play");
    await ready(page);

    // The start screen is up and the board is drawn. Where names survive -
    // the dev build - none of them is dApp Kit's.
    expect(scripts.filter((url) => url.includes("dapp-kit"))).toEqual([]);
    const beforePress = scripts.length;

    await page.locator("#wallet-connect").click();
    await expect(page.locator("#wallet-choices")).toBeVisible();

    // Now something more has been fetched, because somebody asked for it.
    expect(scripts.length).toBeGreaterThan(beforePress);
  });
});

test.describe("a server that does not link wallets", () => {
  test("shows no button at all", async ({ page }) => {
    // The default: a server built before Phase 4 answers 404, and the start
    // screen looks exactly as it did.
    await installServer(page);
    await page.goto("/play");
    await ready(page);

    await expect(page.locator("#wallet")).toBeHidden();
    await expect(page.locator("#wallet-connect")).toBeHidden();
    await expect(page.locator("#attract-go")).toBeVisible();
  });
});

test.describe("a linked wallet", () => {
  test("is shown shortened, with a way to disconnect", async ({ page }) => {
    await asReturningPlayer(page);
    await installServer(page, { wallets: true, walletAddress: ADDRESS });
    await page.goto("/play");
    await ready(page);

    await expect(page.locator("#wallet-linked")).toBeVisible();
    await expect(page.locator("#wallet-connect")).toBeHidden();

    // Shortened, and the whole address is still there for anyone who wants it.
    const shown = await page.locator("#wallet-address").textContent();
    expect(shown).toBe("0x1234…cdef");
    expect(await page.locator("#wallet-address").getAttribute("title")).toBe(ADDRESS);
  });

  test("disconnects, and says the climbs are still there", async ({ page }) => {
    await asReturningPlayer(page);
    await installServer(page, { wallets: true, walletAddress: ADDRESS });
    await page.goto("/play");
    await ready(page);

    await page.locator("#wallet-disconnect").click();
    await expect(page.locator("#wallet-connect")).toBeVisible();
    await expect(page.locator("#wallet-linked")).toBeHidden();
    await expect(page.locator("#wallet-status")).toContainText("still yours");
  });

  test("the leaderboard still shows nicknames, never an address", async ({ page }) => {
    // Amendment 7.1.4: an address is public, permanent and searchable, and
    // publishing one beside a nickname is not a trade to make for a player.
    await installServer(page, {
      wallets: true,
      walletAddress: ADDRESS,
      daily: [{ rank: 1, nickname: "Tilly", metres: 400, frames: 900, runId: "r1" }],
    });
    await page.goto("/play");
    await ready(page);

    const board = page.locator("#attract-board");
    await expect(board).toContainText("Tilly");
    await expect(board).not.toContainText("0x1234");
  });
});

test.describe("accessibility", () => {
  test("the start screen has no violations with the button offered", async ({ page }) => {
    await installServer(page, { wallets: true });
    await page.goto("/play");
    await ready(page);
    const results = await audit(page).analyze();
    expect(results.violations).toEqual([]);
  });

  test("the start screen has no violations with a wallet linked", async ({ page }) => {
    await asReturningPlayer(page);
    await installServer(page, { wallets: true, walletAddress: ADDRESS });
    await page.goto("/play");
    await ready(page);
    const results = await audit(page).analyze();
    expect(results.violations).toEqual([]);
  });
});

test.describe("the bug a new domain exposed", () => {
  /**
   * **The regression this file did not catch.**
   *
   * `wallet.show()` was called from `enter()`, which returns early when the
   * invite gate is up — so a player who had to type a code never reached it
   * and never saw the button. Every test above sets no invite code, so the
   * gate never appeared and the button always showed. Anyone whose browser
   * already held the code was fine; anyone arriving fresh was not, which is
   * exactly what moving to a new domain made of everybody.
   *
   * The fix moved the call into `openingBoard()`, which both paths use. This
   * test is the gate path, and it fails against the old arrangement.
   */
  test("the button appears after the invite code is typed", async ({ page }) => {
    await installServer(page, { wallets: true, invite: "letmein" });
    await page.goto("/play");
    await ready(page);

    // The gate is up, so the start screen is not.
    await expect(page.locator("#wallet-connect")).toBeHidden();

    await page.locator("#invite-code").fill("letmein");
    await page.locator("#invite-go").click();

    // Through the gate, and the button is there.
    await expect(page.locator("#attract-go")).toBeVisible();
    await expect(page.locator("#wallet-connect")).toBeVisible();
  });
});

test.describe("back to the website", () => {
  test("Cosmic Jump's start screen links to the front page", async ({ page }) => {
    await installServer(page);
    await page.goto("/play");
    await ready(page);

    const home = page.locator("#home-link");
    await expect(home).toBeVisible();
    expect(await home.getAttribute("href")).toBe("/");
  });

  test("Yeti Jump's links back to its own section, not to Cosmic Jump", async ({ page }) => {
    await installServer(page);
    await page.goto("/yeti/play");
    await ready(page);

    expect(await page.locator("#home-link").getAttribute("href")).toBe("/yeti");
  });

  test("it actually goes there", async ({ page }) => {
    await installServer(page);
    await page.goto("/play");
    await ready(page);

    await page.locator("#home-link").click();
    await expect(page).toHaveURL(/\/$/);
  });
});
