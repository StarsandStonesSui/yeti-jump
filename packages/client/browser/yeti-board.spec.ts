import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import AxeBuilder from "@axe-core/playwright";
import { type Page, type TestInfo, expect, test } from "@playwright/test";
import { installServer } from "./server.js";

/**
 * The leaderboard on the Yeti landing page (amendment 8.4, Y1 milestone 3).
 *
 * What is held here is the milestone's acceptance criteria in the browser:
 * `/yeti` shows the board **with no wallet connected**, the three tabs are in
 * the owner's order with All time first, each name links to that wallet's
 * profile, an empty board says so rather than showing nothing, Connect wallet
 * is in the header, and there are no accessibility violations on a desktop or
 * on a phone.
 *
 * The rows come from the fake verifier, so nothing here reads a chain or a
 * database: what is being tested is the page.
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

const NAMED = `0x${"1".repeat(63)}2`;
const UNNAMED = `0x${"3".repeat(63)}4`;

/** Two rows: one wallet with a SuiNS name, one with none (amendment 8.3). */
const ROWS = [
  {
    rank: 1,
    address: NAMED,
    name: "lofi.sui",
    named: true,
    metres: 4210,
    frames: 9000,
    summited: true,
    runId: "11111111-2222-4333-8444-555555555555",
    at: Date.UTC(2026, 10, 24, 1, 0, 0),
  },
  {
    rank: 2,
    address: UNNAMED,
    name: "0x3333…3334",
    named: false,
    metres: 1870,
    frames: 6000,
    summited: false,
    runId: "22222222-3333-4444-8555-666666666666",
    at: Date.UTC(2026, 10, 25, 1, 0, 0),
  },
];

/** A server with the board filled in, and with the session routes. */
const ready = async (page: Page, rows: Record<string, readonly unknown[]> = {}): Promise<void> => {
  await installServer(page, { wallets: true, yetiBoard: rows });
  await page.goto("/yeti");
  // The script swaps the no-JavaScript line for the board itself.
  await expect(page.locator("#board-live")).toBeVisible();
};

test.describe("the Yeti leaderboard on the landing page", () => {
  test("shows the board with no wallet connected", async ({ page }, info) => {
    await page.setViewportSize(DESKTOP);
    await ready(page, { all: ROWS });

    // Nothing was signed in: this is what a visitor with no wallet sees.
    await expect(page.locator("#wallet-linked")).toBeHidden();

    const rows = page.locator("#board-rows-all tr");
    await expect(rows).toHaveCount(2);
    await expect(rows.first()).toContainText("lofi.sui");
    await expect(rows.first()).toContainText("4210 m");
    // mm:ss.ss of 9000 frames at 60 Hz.
    await expect(rows.first()).toContainText("02:30.00");
    await expect(rows.nth(1)).toContainText("0x3333…3334");

    await expect(page.locator("#board-fallback")).toBeHidden();
    await shoot(page, info, "yeti-board-desktop");
  });

  test("has the three tabs in the owner's order, All time first", async ({ page }) => {
    await ready(page, { all: ROWS });
    const tabs = page.locator('#board-tabs [role="tab"]');
    await expect(tabs).toHaveText([/All time/, /This month/, /Today/]);
    await expect(tabs.first()).toHaveAttribute("aria-selected", "true");
    await expect(page.locator("#board-panel-all")).toBeVisible();
    await expect(page.locator("#board-panel-month")).toBeHidden();
  });

  test("switches boards when a tab is pressed", async ({ page }) => {
    await ready(page, { all: ROWS, month: [ROWS[1]] });

    await page.locator("#board-tab-month").click();
    await expect(page.locator("#board-panel-month")).toBeVisible();
    await expect(page.locator("#board-panel-all")).toBeHidden();
    await expect(page.locator("#board-rows-month tr")).toHaveCount(1);
    await expect(page.locator("#board-tab-month")).toHaveAttribute("aria-selected", "true");
    await expect(page.locator("#board-tab-all")).toHaveAttribute("aria-selected", "false");
  });

  test("says so when a board is empty, which is what the blank slate looks like", async ({
    page,
  }) => {
    await ready(page, {});
    await expect(page.locator("#board-rows-all tr")).toHaveCount(0);
    await expect(page.locator("#board-note-all")).toContainText("No climbs yet");
    // And the way in is still right there.
    await expect(page.locator('a[href="/yeti/play"]').first()).toBeVisible();
  });

  test("links every name to that wallet's profile", async ({ page }) => {
    await ready(page, { all: ROWS });
    const first = page.locator("#board-rows-all a").first();
    await expect(first).toHaveAttribute("href", `/yeti/player/${NAMED}`);
    // The full address is there to be sure by, even where a name is shown.
    await expect(first).toHaveAttribute("title", NAMED);
  });

  test("offers Connect wallet in the header, sharing the game's session", async ({ page }) => {
    await ready(page, { all: ROWS });
    const connect = page.locator("#wallet-connect");
    await expect(connect).toBeVisible();
    await expect(connect).toHaveText(/Connect wallet/);

    // A session already signed in on this device is recognised by the landing
    // page, because it is the game's own session under one name in storage.
    await installServer(page, { wallets: true, sessionAddress: NAMED, yetiBoard: { all: ROWS } });
    await page.goto("/yeti");
    await expect(page.locator("#wallet-address")).toHaveText("0x1111…1112");
    await expect(page.locator("#my-profile")).toHaveAttribute(
      "href",
      `/yeti/player/${NAMED}`,
    );
  });

  test("hides the wallet button on a server that cannot sign anybody in", async ({ page }) => {
    // A server built before Y1, and the suite's own fake by default: it has no
    // session routes, so the header says nothing about wallets (§8.1.3).
    await installServer(page, { yetiBoard: { all: ROWS } });
    await page.goto("/yeti");
    await expect(page.locator("#board-live")).toBeVisible();
    await expect(page.locator("#wallet")).toBeHidden();
  });

  test("has no accessibility violations with the board on it", async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    await ready(page, { all: ROWS });
    const results = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
      .analyze();
    expect(results.violations).toEqual([]);
  });

  test("reads on a phone, with nothing hanging off the side", async ({ page }, info) => {
    await page.setViewportSize(PHONE);
    await ready(page, { all: ROWS });
    await expect(page.locator("#board-rows-all tr")).toHaveCount(2);

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(1);
    await shoot(page, info, "yeti-board-phone");
  });
});
