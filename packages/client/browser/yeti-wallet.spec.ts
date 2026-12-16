/**
 * Wallet-only Yeti Jump, in a browser (amendment 8.1; Y1 milestone 2).
 *
 * What is held here is the part of the rule that is about what a player sees:
 * **they are asked to connect before the climb starts, never part-way
 * through.** So the Climb button is visible and disabled with a line saying
 * why, and it becomes live the moment a session exists.
 *
 * And the other half, which is just as important: **against a server that
 * cannot sign anybody in, nothing is gated.** Such a server does not refuse
 * the climb either, so a page that disabled Climb in front of it would be
 * refusing a climb the server would have allowed. That is a development run,
 * a server built before Y1, and the specs in `yeti.spec.ts` - which is why
 * none of them had to change.
 */
import { type Page, expect, test } from "@playwright/test";
import { installServer } from "./server.js";

const WALLET = `0x${"ab".repeat(32)}`;
const PHONE = { width: 390, height: 844 };

/** The game page at an address, with the manifest in and a cast up. */
const openGame = async (page: Page, url = "/yeti/play"): Promise<void> => {
  await page.goto(url);
  await page.waitForFunction(() =>
    Boolean((window as never as { __cosmicJump?: unknown }).__cosmicJump),
  );
};

test.describe("Yeti Jump with a wallet-aware server", () => {
  test("shows Climb disabled, with a reason, until a wallet is signed in", async ({ page }) => {
    await installServer(page, { wallets: true });
    await openGame(page);

    const climb = page.locator("#attract-go");
    const gate = page.locator("#climb-gate");
    await expect(climb).toBeVisible();
    await expect(climb).toBeDisabled();
    await expect(gate).toBeVisible();
    // The three things a player needs to know: a wallet is needed, it is
    // free, and reading the board is not.
    await expect(gate).toContainText("Connect a Sui wallet");
    await expect(gate).toContainText("no gas");
    // And the way to do something about it is on the same screen.
    await expect(page.locator("#wallet-connect")).toBeVisible();
  });

  test("lets the climb begin once a session exists", async ({ page }) => {
    const log = await installServer(page, { wallets: true, sessionAddress: WALLET });
    await openGame(page);

    await expect(page.locator("#attract-go")).toBeEnabled();
    await expect(page.locator("#climb-gate")).toBeHidden();
    // The address is shown, shortened, as the page has always shown one.
    await expect(page.locator("#wallet-address")).toContainText("0xabab");

    await page.locator("#attract-go").click();
    await expect.poll(() => log.opens.length, { timeout: 10_000 }).toBeGreaterThan(0);
    expect(log.opens[0]?.mode).toBe(10);
  });

  test("asks a player whose session has gone stale to connect, and loses nothing", async ({
    page,
  }) => {
    // Signed in when the page loaded, and the server has forgotten by the
    // time Climb is pressed: the one case the button cannot know about.
    const log = await installServer(page, { wallets: true, sessionAddress: WALLET });
    await openGame(page);
    await expect(page.locator("#attract-go")).toBeEnabled();

    // The server has now forgotten the session, consistently: the climb is
    // refused, and asking after the session says nobody is signed in. Both
    // halves matter - a server that refused the climb while still claiming
    // the session was good would be a broken server, not a stale one.
    await page.route("**/v1/wallet/session", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ address: null, expiresAt: null }),
      }),
    );
    await page.route("**/v1/runs/open", (route) =>
      route.fulfill({
        status: 403,
        contentType: "application/json",
        body: JSON.stringify({ rejection: "WALLET_REQUIRED" }),
      }),
    );
    await page.locator("#attract-go").click();

    // Asked to connect, told nothing was lost, and back behind the gate.
    await expect(page.locator("#attract-status")).toContainText("Connect a Sui wallet");
    await expect(page.locator("#attract-status")).toContainText("still yours");
    await expect(page.locator("#attract-go")).toBeDisabled();
    // Nothing was submitted and no climb began.
    expect(log.submissions).toHaveLength(0);
  });

  test("reads the board with no wallet at all", async ({ page }) => {
    const log = await installServer(page, { wallets: true });
    await openGame(page);
    // The leaderboard is what a visitor with no wallet came for
    // (amendment 8.1.5), and it is fetched whether or not they can climb.
    await expect.poll(() => log.boards.length, { timeout: 10_000 }).toBeGreaterThan(0);
    expect(log.boards.every((board) => board.mode === "10")).toBe(true);
  });

  test("asks for no nickname, because the wallet is the name", async ({ page }) => {
    /**
     * Amendment 8, open question 9: the board shows the wallet's SuiNS name or
     * its shortened address, and nothing typed. A nickname on a board keyed by
     * wallet would let two wallets claim one identity.
     */
    await installServer(page, { wallets: true, sessionAddress: WALLET });
    await openGame(page);
    await expect(page.locator("#nickname-block")).toBeHidden();
  });

  test("names the rows on the game's own board by wallet", async ({ page }) => {
    const row = {
      rank: 1,
      address: WALLET,
      name: "lofi.sui",
      named: true,
      metres: 4210,
      frames: 9000,
      summited: false,
      runId: "11111111-2222-4333-8444-555555555555",
      at: Date.now(),
    };
    const log = await installServer(page, {
      wallets: true,
      sessionAddress: WALLET,
      yetiBoard: { day: [row] },
    });
    await openGame(page);

    // The board behind the start screen is Yeti Jump's own, not the daily
    // board of nicknames, and the row is the wallet's name.
    await expect(page.locator("#attract-board")).toContainText("lofi.sui");
    await expect(page.locator("#attract-board")).toContainText("4210 m");
    await expect.poll(() => log.boards.length, { timeout: 10_000 }).toBeGreaterThan(0);
    /**
     * And **no Cosmic Jump board was read at all**, which is the claim: not
     * the daily board of nicknames and not the monthly points board. The
     * highlights feed under the side panel is a fourth kind of read and is
     * Yeti Jump's own - it is asked for with this climb, which is asserted
     * rather than assumed.
     */
    expect(
      log.boards.filter((board) => board.kind === "daily" || board.kind === "monthly"),
    ).toEqual([]);
    expect(log.boards.some((board) => board.kind === "yeti")).toBe(true);
    for (const feed of log.boards.filter((board) => board.kind === "highlights")) {
      expect(feed.mode, "the feed asks for the Yeti climb").toBe("10");
    }
  });

  test("offers the all-time board inside the game too", async ({ page }) => {
    /**
     * Amendment 8, open question 8: twenty rows on the landing page, and the
     * longer board inside the game. Today stays first and stays the default
     * here, because the player has just climbed and their run is on it.
     */
    const row = (metres: number, name: string) => ({
      rank: 1,
      address: WALLET,
      name,
      named: true,
      metres,
      frames: 9000,
      summited: false,
      runId: `${metres}1111-2222-4333-8444-555555555555`,
      at: Date.now(),
    });
    const log = await installServer(page, {
      wallets: true,
      sessionAddress: WALLET,
      yetiBoard: { day: [row(400, "today.sui")], all: [row(9999, "alltime.sui")] },
    });
    await openGame(page);

    const tab = page.locator("#attract-tab-alltime");
    await expect(tab).toBeVisible();
    await expect(page.locator("#attract-board")).toContainText("today.sui");

    await tab.click();
    await expect(page.locator("#attract-board")).toContainText("alltime.sui");
    await expect(tab).toHaveAttribute("aria-selected", "true");
    expect(log.boards.some((board) => board.window === "all")).toBe(true);
  });

  test("fits on a phone, gate and all", async ({ page }) => {
    await page.setViewportSize(PHONE);
    await installServer(page, { wallets: true });
    await openGame(page);
    await expect(page.locator("#climb-gate")).toBeVisible();
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  });
});

test.describe("Cosmic Jump, which needs no wallet", () => {
  test("still asks for a nickname, because its boards are keyed on the player", async ({
    page,
  }) => {
    await installServer(page, { wallets: true });
    await openGame(page, "/play");
    await expect(page.locator("#nickname-block")).toBeVisible();
  });

  test("has no all-time tab, because it has no all-time board", async ({ page }) => {
    await installServer(page, { wallets: true });
    await openGame(page, "/play");
    await expect(page.locator("#attract-tab-alltime")).toBeHidden();
    // And its two tabs are the ones it has always had.
    await expect(page.locator("#attract-tab-daily")).toBeVisible();
    await expect(page.locator("#attract-tab-monthly")).toBeVisible();
  });

  test("climbs with the wallet routes present and nothing signed in", async ({ page }) => {
    const log = await installServer(page, { wallets: true });
    await openGame(page, "/play");

    // No gate, no disabled button, and no line about wallets: amendment 8
    // changes nothing here (ground rule 3).
    await expect(page.locator("#attract-go")).toBeEnabled();
    await expect(page.locator("#climb-gate")).toBeHidden();

    await page.locator("#attract-go").click();
    await expect.poll(() => log.opens.length, { timeout: 10_000 }).toBeGreaterThan(0);
    // The classic climb is opened as no climb at all, as it always was.
    expect(log.opens[0]?.mode).toBeUndefined();
  });
});

test.describe("a server that cannot sign anybody in", () => {
  test("gates nothing, because it refuses nothing", async ({ page }) => {
    // No `wallets`, so the session routes answer 404 - a server built before
    // Y1. The page has to agree with it (§8.1.3).
    const log = await installServer(page);
    await openGame(page);
    await expect(page.locator("#attract-go")).toBeEnabled();
    await expect(page.locator("#climb-gate")).toBeHidden();
    // And the wallet block is hidden outright, as it was before Y1.
    await expect(page.locator("#wallet")).toBeHidden();

    await page.locator("#attract-go").click();
    await expect.poll(() => log.opens.length, { timeout: 10_000 }).toBeGreaterThan(0);
  });
});
