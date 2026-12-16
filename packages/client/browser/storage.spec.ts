import { type Page, expect, test } from "@playwright/test";
import { installServer } from "./server.js";

/**
 * The rename's storage migration (`src/storage.ts`).
 *
 * Browser storage belongs to the address and there is no account behind any of
 * it, so what a phone holds in `localStorage` is the only copy. This is the
 * test that a play-tester who opens the renamed game is the same player they
 * were: same token, so their personal bests and board history are still
 * theirs, same nickname, and no invite screen for a code they already gave.
 *
 * Driven through a real page load rather than by calling `migrateStorage`
 * directly, because the thing most likely to break it is not the function but
 * *when* it runs: a read that happened first would see an empty new key, treat
 * the device as new, and write a value the migration then refuses to
 * overwrite.
 */

const CODE = "climb-together-2026";
const TOKEN = "player-token-from-before-the-rename";

const loaded = (page: Page): Promise<unknown> =>
  page.waitForFunction(() => Boolean((window as never as { __cosmicJump?: unknown }).__cosmicJump));

/** Seed `localStorage` before a single line of the page's own code runs. */
const seed = async (page: Page, entries: Record<string, string>): Promise<void> => {
  await page.addInitScript((pairs) => {
    for (const [key, value] of Object.entries(pairs as Record<string, string>)) {
      localStorage.setItem(key, value);
    }
  }, entries);
};

const storage = (page: Page): Promise<Record<string, string>> =>
  page.evaluate(() => {
    const all: Record<string, string> = {};
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (key !== null) all[key] = localStorage.getItem(key) ?? "";
    }
    return all;
  });

test.describe("the rename's storage migration", () => {
  test("carries a pre-rename device across, and clears the old keys", async ({ page }) => {
    await installServer(page, { invite: CODE });
    // Every key the old build could have written, including the two the
    // original brief did not list and the per-climb character key, whose name
    // is not knowable in advance (amendment 6).
    await seed(page, {
      "sui-jump:player": TOKEN,
      "sui-jump:nickname": "Old Climber",
      "sui-jump:invite": CODE,
      "sui-jump:climb": "1",
      "sui-jump:character": "ninja_frog",
      "sui-jump:character:10": "lofi_the_yeti",
      "sui-jump:muted": "1",
      "sui-jump:volume": "0.25",
    });

    await page.goto("/play");
    await loaded(page);

    const after = await storage(page);

    // Every value arrived under the new name.
    expect(after["cosmic-jump:player"]).toBe(TOKEN);
    expect(after["cosmic-jump:nickname"]).toBe("Old Climber");
    expect(after["cosmic-jump:invite"]).toBe(CODE);
    expect(after["cosmic-jump:climb"]).toBe("1");
    expect(after["cosmic-jump:character"]).toBe("ninja_frog");
    expect(after["cosmic-jump:character:10"]).toBe("lofi_the_yeti");
    expect(after["cosmic-jump:muted"]).toBe("1");
    expect(after["cosmic-jump:volume"]).toBe("0.25");

    // And nothing is left under the old one, so this never runs twice.
    expect(Object.keys(after).filter((key) => key.startsWith("sui-jump:"))).toEqual([]);
  });

  test("keeps the player signed in and known, rather than starting them over", async ({ page }) => {
    // The same migration, read as the player experiences it: the invite screen
    // does not appear, and the nickname in the editor is still theirs.
    await installServer(page, { invite: CODE });
    await seed(page, {
      "sui-jump:player": TOKEN,
      "sui-jump:nickname": "Old Climber",
      "sui-jump:invite": CODE,
    });

    await page.goto("/play");
    await loaded(page);

    await expect(page.locator("#invite")).toBeHidden();
    await expect(page.locator("#attract")).toBeVisible();
    await expect(page.locator("#nickname")).toHaveValue("Old Climber");
  });

  test("never overwrites a value already stored under the new name", async ({ page }) => {
    // Nothing writes the old names any more, so a value under the new name is
    // the newer one by definition - and a stale tab writing an old key must
    // not be able to roll it back.
    await installServer(page, { invite: CODE });
    await seed(page, {
      "cosmic-jump:nickname": "Current Climber",
      "sui-jump:nickname": "Stale Climber",
      "cosmic-jump:invite": CODE,
    });

    await page.goto("/play");
    await loaded(page);

    const after = await storage(page);
    expect(after["cosmic-jump:nickname"]).toBe("Current Climber");
    // The superseded copy is still cleared away.
    expect(after["sui-jump:nickname"]).toBeUndefined();
  });

  test("does nothing, harmlessly, on a device with nothing to carry", async ({ page }) => {
    // The ordinary case for every player after the first load, and for anyone
    // who has never opened the game before.
    await installServer(page, { invite: CODE });
    await seed(page, { "cosmic-jump:invite": CODE });

    await page.goto("/play");
    await loaded(page);

    await expect(page.locator("#attract")).toBeVisible();
    const after = await storage(page);
    expect(Object.keys(after).filter((key) => key.startsWith("sui-jump:"))).toEqual([]);
  });
});
