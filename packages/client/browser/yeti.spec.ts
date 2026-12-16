import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import AxeBuilder from "@axe-core/playwright";
import { type Page, type TestInfo, expect, test } from "@playwright/test";
import { installServer } from "./server.js";

/**
 * Yeti Jump (amendment 6): the CLAY Hackathon section of the site.
 *
 * What is held here is the amendment's acceptance criteria, in the browser
 * where they can be seen: the section has a landing page of its own with its
 * own name and colours, its Play button reaches a game dressed as Yeti Jump,
 * Lofi is the only climber offered there, runs are opened in the Yeti Jump
 * climb and its board is asked for by that climb - and, the other half of the
 * promise, **none of this is true of Cosmic Jump**, which still has its seven
 * climbers, its climb picker and its own board.
 */

const SHOTS = join(dirname(fileURLToPath(import.meta.url)), "../../../artifacts/yeti-screens");

/**
 * A screenshot in the test output, and a copy the owner can open.
 *
 * A full-page shot is taken of a page whose pictures are lazy, and a lazy
 * picture below the fold can still be decoding when the shutter falls - which
 * puts an empty card in the artifact the owner is being shown. So every image
 * is made eager and waited for first. It changes nothing about the page the
 * tests assert on; it is the difference between a photograph and a promise.
 */
const shoot = async (page: Page, info: TestInfo, name: string, fullPage = true): Promise<void> => {
  if (fullPage) {
    await page.evaluate(async () => {
      for (const image of document.querySelectorAll("img")) image.loading = "eager";
      await Promise.all(
        [...document.querySelectorAll("img")].map((image) =>
          image.complete ? null : image.decode().catch(() => null),
        ),
      );
    });
  }
  const body = await page.screenshot({ fullPage });
  await info.attach(name, { body, contentType: "image/png" });
  mkdirSync(SHOTS, { recursive: true });
  writeFileSync(join(SHOTS, `${name}.png`), body);
};

const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1440, height: 900 };

interface CharacterManifest {
  characters: { id: string; name: string; faction: number; climbs?: number[] }[];
}

const manifest = JSON.parse(
  readFileSync(new URL("../public/player/characters.json", import.meta.url), "utf8"),
) as CharacterManifest;

/** Yeti Jump's cast, read off the manifest rather than counted out here. */
const YETI_CLIMB = 10;
const yetiCast = manifest.characters.filter((c) => c.climbs?.includes(YETI_CLIMB));
/** Cosmic Jump's: a faction, and no climb of its own. */
const cosmicCast = manifest.characters.filter((c) => c.faction > 0 && c.climbs === undefined);

/** The game page, ready to look at: the manifest has arrived and a cast is up. */
const ready = async (page: Page, url: string): Promise<void> => {
  await installServer(page);
  await page.goto(url);
  await page.waitForFunction(() => Boolean((window as never as { __cosmicJump?: unknown }).__cosmicJump));
  await page.waitForFunction(() => {
    const { renderer } = (window as never as {
      __cosmicJump: { renderer: { playerSprite: { characters: readonly unknown[] } } };
    }).__cosmicJump;
    return renderer.playerSprite.characters.length > 0;
  });
};

test.describe("the Yeti Jump landing page", () => {
  test("loads on a phone, under its own name", async ({ page }, info) => {
    await page.setViewportSize(PHONE);
    await page.goto("/yeti");

    // The title is the wordmark itself, as it is on the main page.
    await expect(page.locator("h1 img")).toHaveAttribute("alt", "Yeti Jump");
    for (const id of ["top", "lofi", "how", "board", "hackathon"]) {
      await expect(page.locator(`#${id}`), id).toHaveCount(1);
    }

    // Nothing hangs off the side of a phone.
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);

    await page.waitForLoadState("networkidle");
    await shoot(page, info, "yeti-landing-phone");
  });

  test("loads on a desktop screen", async ({ page }, info) => {
    await page.setViewportSize(DESKTOP);
    await page.goto("/yeti");
    await page.waitForLoadState("networkidle");
    await shoot(page, info, "yeti-landing-desktop");
  });

  test("says what it is: the collab, the climber and the separate board", async ({ page }) => {
    await page.goto("/yeti");
    const text = ((await page.locator("body").textContent()) ?? "").toLowerCase();
    for (const line of [
      "clay hackathon",
      "lofi the yeti",
      "snowball",
      "its own table",
      // The section is open to anyone (amendment 6, decision E), and the page
      // has to say so: a visitor who expects to be asked for a code is a
      // visitor who does not press Play.
      "no invite code needed",
    ]) {
      expect(text, line).toContain(line);
    }

    // Ground rule 4, which holds on every page of the site: no promise about
    // money anywhere. Whole words only.
    for (const word of [
      "earn",
      "earnings",
      "invest",
      "investment",
      "returns",
      "rewards",
      "profit",
      "apy",
      "yield",
      "airdrop",
    ]) {
      expect(new RegExp(`\\b${word}\\b`).test(text), word).toBe(false);
    }
  });

  /** The owner's answer to open question 16, on the landing page too. */
  test("says plainly that Yeti Jump is on Sui Testnet", async ({ page }) => {
    await page.goto("/yeti");
    const note = page.locator(".testnet-note");
    await expect(note).toBeVisible();
    await expect(note).toContainText("Sui Testnet");
    await expect(note).toContainText("test badges");
  });

  test("is in its own colours, not Cosmic Jump's", async ({ page }) => {
    await page.goto("/yeti");
    const accent = await page.evaluate(() =>
      getComputedStyle(document.documentElement).getPropertyValue("--gold").trim(),
    );
    expect(accent).toBe("#6fd3ff");
  });

  test("every Play button reaches the Yeti Jump game", async ({ page }) => {
    await page.goto("/yeti");
    const plays = page.locator('a[href="/yeti/play"]');
    await expect(plays).toHaveCount(2);

    await plays.last().click();
    await expect(page).toHaveURL(/\/yeti\/play$/);
    await expect(page.locator("#stage")).toHaveCount(1);
  });

  test("has no accessibility violations", async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    await page.goto("/yeti");
    const results = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
      .analyze();
    expect(results.violations).toEqual([]);
  });

  test("is linked from the main site, and links back", async ({ page }) => {
    await page.goto("/");
    const link = page.locator('a[href="/yeti"]').last();
    await expect(link).toBeVisible();
    await link.click();
    await expect(page).toHaveURL(/\/yeti$/);
    // And back again, so a visitor is never stranded in the section.
    await page.locator('a[href="/"]').first().click();
    await expect(page).toHaveURL(/\/$/);
    await expect(page.locator("h1 img")).toHaveAttribute("alt", "Cosmic Jump");
  });

  test("links to its public source code, and Cosmic Jump's page does not", async ({ page }) => {
    // Y4, question 30: one small link, in the footer, to the public repository.
    await page.goto("/yeti");
    const source = page.locator("footer [data-source-link]");
    await expect(source).toHaveCount(1);
    await expect(source).toHaveText("Source code");
    await expect(source).toHaveAttribute("href", "https://github.com/StarsandStonesSui/yeti-jump");
    await page.goto("/");
    await expect(page.locator("[data-source-link]")).toHaveCount(0);
  });
});

test.describe("the Yeti Jump game", () => {
  test("is the same page, dressed as the section it is in", async ({ page }) => {
    await ready(page, "/yeti/play");
    await expect(page).toHaveTitle("Yeti Jump");
    await expect(page.locator("body")).toHaveAttribute("data-edition", "yeti");
    await expect(page.locator("#attract .wordmark")).toHaveAttribute(
      "src",
      "/brand/yeti/logo-bounce.svg",
    );
    // One climb, so no picker: the same rule the character picker follows.
    await expect(page.locator("#climb-list")).toBeHidden();
    // And the game itself is there, not a page about it.
    await expect(page.locator("#view")).toHaveCount(1);
  });

  test("is screenshotted on a phone, start screen and all", async ({ page }, info) => {
    await page.setViewportSize(PHONE);
    await ready(page, "/yeti/play");
    // The board arrives after the manifest; waiting for it keeps the picture
    // from catching a half-drawn screen.
    await page.waitForLoadState("networkidle");
    await shoot(page, info, "yeti-start-phone", false);
  });

  test("offers Lofi, and only Lofi", async ({ page }) => {
    await ready(page, "/yeti/play");
    expect(yetiCast.map((c) => c.id)).toEqual(["lofi_the_yeti"]);
    const ids = await page.evaluate(
      () =>
        (
          window as never as {
            __cosmicJump: { renderer: { playerSprite: { characters: { id: string }[] } } };
          }
        ).__cosmicJump.renderer.playerSprite.characters.map((c) => c.id),
    );
    expect(ids).toEqual(["lofi_the_yeti"]);
    // A choice of one is not a choice, so the picker is hidden - which is
    // what the main game already does when only one character is delivered.
    await expect(page.locator("#characters")).toBeHidden();
  });

  test("opens its runs in the Yeti Jump climb, and reads that board", async ({ page }) => {
    const log = await installServer(page);
    await page.goto("/yeti/play");
    await page.waitForFunction(() => Boolean((window as never as { __cosmicJump?: unknown }).__cosmicJump));

    // The board is fetched for the section's own climb as soon as the start
    // screen is up: the two sections are different contests.
    await expect.poll(() => log.boards.length, { timeout: 10_000 }).toBeGreaterThan(0);
    expect(log.boards.every((board) => board.mode === String(YETI_CLIMB))).toBe(true);

    await page.locator("#attract-go").click();
    await expect.poll(() => log.opens.length, { timeout: 10_000 }).toBeGreaterThan(0);
    expect(log.opens[0]?.mode).toBe(YETI_CLIMB);
  });

  test("shows Lofi climbing, with the snowball in his hand", async ({ page }, info) => {
    await page.setViewportSize(PHONE);
    await ready(page, "/yeti/play");
    await page.locator("#attract-go").click();
    // Past "Tap to begin" and into the climb.
    await expect(page.locator("body")).toHaveAttribute("data-screen", "ready", { timeout: 15_000 });
    await page.locator("#stage").click();
    await expect(page.locator("body")).toHaveAttribute("data-screen", "climbing", {
      timeout: 15_000,
    });
    // Long enough to be well off the start platform and drawn in a pose.
    await page.waitForTimeout(2500);
    // Read field by field: a getter does not survive being serialised out
    // of the page, so asking for the whole object would hand back undefined.
    const state = await page.evaluate(() => {
      const app = (
        window as never as {
          __cosmicJump: {
            game: { state: { weapon: number; outcome: string } };
            renderer: { playerSprite: { characterId: string } };
          };
        }
      ).__cosmicJump;
      return {
        weapon: app.game.state.weapon,
        outcome: app.game.state.outcome,
        character: app.renderer.playerSprite.characterId,
      };
    });
    // Faction 8's weapon is the Snowball, which is weapon 11.
    expect(state.weapon).toBe(11);
    expect(state.character).toBe("lofi_the_yeti");
    await shoot(page, info, "yeti-in-game-phone", false);
  });
});

test.describe("Cosmic Jump, which is unchanged", () => {
  test("still offers its own climbers, and not Lofi", async ({ page }) => {
    await ready(page, "/play");
    const ids = await page.evaluate(
      () =>
        (
          window as never as {
            __cosmicJump: { renderer: { playerSprite: { characters: { id: string }[] } } };
          }
        ).__cosmicJump.renderer.playerSprite.characters.map((c) => c.id),
    );
    expect(ids).toEqual(cosmicCast.map((c) => c.id));
    expect(ids).not.toContain("lofi_the_yeti");
    expect(ids.length).toBeGreaterThan(1);
  });

  test("still shows its climb picker, in its own colours", async ({ page }) => {
    await ready(page, "/play");
    await expect(page).toHaveTitle("Cosmic Jump");
    await expect(page.locator("body")).toHaveAttribute("data-edition", "cosmic");
    await expect(page.locator("#climb-list")).toBeVisible();
    await expect(page.locator("#attract .wordmark")).toHaveAttribute(
      "src",
      "/brand/logo-bounce.svg",
    );
    const accent = await page.evaluate(() =>
      getComputedStyle(document.body).getPropertyValue("--gold").trim(),
    );
    expect(accent).toBe("#ffc24b");
  });

  test("still opens its runs in the first climb", async ({ page }) => {
    const log = await installServer(page);
    await page.goto("/play");
    await page.waitForFunction(() => Boolean((window as never as { __cosmicJump?: unknown }).__cosmicJump));
    await page.locator("#attract-go").click();
    await expect.poll(() => log.opens.length, { timeout: 10_000 }).toBeGreaterThan(0);
    expect(log.opens[0]?.mode ?? 0).toBe(0);
  });
});

test.describe("the gate, with Yeti Jump open (amendment 6, decision E)", () => {
  const CODE = "climb-together-2026";

  /** The page has booted far enough to have asked the server anything. */
  const loaded = async (page: Page): Promise<void> => {
    await page.waitForFunction(() => Boolean((window as never as { __cosmicJump?: unknown }).__cosmicJump));
  };

  test("never asks a Yeti Jump visitor for a code", async ({ page }, info) => {
    await installServer(page, { invite: CODE });
    await page.goto("/yeti/play");
    await loaded(page);

    // No gate screen, and the start screen is there to be used.
    await expect(page.locator("#invite")).toBeHidden();
    await expect(page.locator("#attract")).toBeVisible();
    await expect(page.locator("#attract-go")).toBeEnabled();
    // Nothing was stored either: there is no code to remember.
    expect(await page.evaluate(() => localStorage.getItem("cosmic-jump:invite"))).toBeNull();

    await page.setViewportSize(PHONE);
    await shoot(page, info, "yeti-no-code-phone", false);
  });

  test("still asks a Cosmic Jump visitor for one", async ({ page }) => {
    // The other half: opening the hackathon section must not open the rest.
    await installServer(page, { invite: CODE });
    await page.goto("/play");
    await loaded(page);
    await expect(page.locator("#invite")).toBeVisible();
    await expect(page.locator("#attract")).toBeHidden();
  });

  test("lets a visitor with no code climb and submit", async ({ page }) => {
    const log = await installServer(page, { invite: CODE });
    await page.goto("/yeti/play");
    await loaded(page);

    await page.locator("#attract-go").click();
    await expect.poll(() => log.opens.length, { timeout: 10_000 }).toBeGreaterThan(0);
    expect(log.opens[0]?.mode).toBe(10);
    // The board behind the start screen was fetched too, with no code.
    expect(log.boards.length).toBeGreaterThan(0);
    // And the client never offered a code, because it has none.
    expect(log.inviteAttempts).toEqual([]);
  });

  test("is not confused by a stale code left over from the beta", async ({ page }) => {
    await installServer(page, { invite: CODE });
    await page.goto("/yeti/play");
    await page.evaluate(() => {
      localStorage.setItem("cosmic-jump:invite", "last-years-code");
    });
    await page.reload();
    await loaded(page);
    // The climb is open, so a wrong code in the browser changes nothing.
    await expect(page.locator("#invite")).toBeHidden();
    await expect(page.locator("#attract")).toBeVisible();
  });
});

test.describe("a browser holding a manifest from before Yeti Jump", () => {
  /**
   * The fault the owner hit on the day Yeti Jump went live.
   *
   * `characters.json` was served with an hour's caching, so a player who had
   * opened the game in the hour before the deploy answered from a copy
   * recorded before Lofi existed. It carried no cast for climb 10, and the
   * client filled the hole from the whole list - putting the Secret Agent and
   * his pistol in the hackathon section, with faction 5 on its way to Yeti
   * Jump's leaderboard.
   *
   * Both halves are fixed: the manifest is no longer cached that way
   * (`static.test.ts`), and the client no longer crosses climbs to fill a
   * hole. This drives the second half through the real page, because that is
   * where it went wrong.
   */
  const STALE = readFileSync(
    new URL("./fixtures/characters-before-amendment-6.json", import.meta.url),
    "utf8",
  );

  const withStaleManifest = async (page: Page, url: string) => {
    await installServer(page);
    await page.route("**/player/characters.json", (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: STALE }),
    );
    await page.goto(url);
    await page.waitForFunction(() =>
      Boolean((window as never as { __cosmicJump?: unknown }).__cosmicJump),
    );
    await page.waitForTimeout(1500);
    return page.evaluate(() => {
      const app = (
        window as never as {
          __cosmicJump: {
            renderer: {
              playerSprite: { characters: { id: string }[]; characterId: string; faction: number };
            };
          };
        }
      ).__cosmicJump;
      return {
        roster: app.renderer.playerSprite.characters.map((c) => c.id),
        showing: app.renderer.playerSprite.characterId,
        faction: app.renderer.playerSprite.faction,
      };
    });
  };

  test("draws nobody in Yeti Jump rather than somebody else's climber", async ({ page }) => {
    const seen = await withStaleManifest(page, "/yeti/play");
    expect(seen.roster).toEqual([]);
    // The bug, as one line: this was "agent_human" with faction 5.
    expect(seen.showing).toBe("");
    expect(seen.faction).toBe(0);
  });

  test("leaves Cosmic Jump working on that same manifest", async ({ page }) => {
    // The old manifest is Cosmic Jump's own, so nothing about it should change:
    // a stale copy of your own cast is still your cast.
    const seen = await withStaleManifest(page, "/play");
    expect(seen.roster.length).toBeGreaterThan(1);
    expect(seen.showing).not.toBe("");
    expect(seen.faction).toBeGreaterThan(0);
  });
});
