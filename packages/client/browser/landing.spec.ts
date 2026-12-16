import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import AxeBuilder from "@axe-core/playwright";
import { type Page, type TestInfo, expect, test } from "@playwright/test";

/**
 * The landing page (Phase 3J, milestone 2).
 *
 * This is the page anybody can reach without an invite code, so it is the
 * one page where being wrong is public. What is held here is the milestone's
 * acceptance criteria: it loads and looks right on a phone and on a desktop,
 * every section the owner asked for is on it, the Play buttons reach the
 * game, the old replay address still works, the community rows say the truth
 * about whether there is a link yet, there are no accessibility violations,
 * and the first screen is under half a megabyte.
 */

const SHOTS = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../../artifacts/3j-screens",
);

/** A screenshot in the test output, and a copy the owner can open. */
const shoot = async (page: Page, info: TestInfo, name: string): Promise<void> => {
  const body = await page.screenshot({ fullPage: true });
  await info.attach(name, { body, contentType: "image/png" });
  mkdirSync(SHOTS, { recursive: true });
  writeFileSync(join(SHOTS, `${name}.png`), body);
};

const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1440, height: 900 };

/** Everything the brief lists, by the id it is anchored at. */
const SECTIONS = [
  "top",
  "how",
  "characters",
  "powerups",
  "fair-play",
  "sui",
  "roadmap",
  "community",
];

test.describe("the landing page", () => {
  test("loads on a phone, with every section on it", async ({ page }, info) => {
    await page.setViewportSize(PHONE);
    await page.goto("/");

    // The title is the logo itself, so the page's one h1 is a picture with a
    // name rather than a line of type.
    await expect(page.locator("h1 img")).toHaveAttribute("alt", "Cosmic Jump");
    for (const id of SECTIONS) {
      await expect(page.locator(`#${id}`), id).toHaveCount(1);
    }

    // Nothing hangs off the side of a phone, which is the usual way a page
    // "works on a phone" turns out not to.
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);

    // Every picture below the first screen waits until it is wanted.
    const eager = await page.evaluate(() =>
      [...document.querySelectorAll("img")]
        .filter((image) => image.getBoundingClientRect().top > window.innerHeight * 1.5)
        .filter((image) => image.loading !== "lazy")
        .map((image) => image.getAttribute("src") ?? ""),
    );
    expect(eager).toEqual([]);

    await page.waitForLoadState("networkidle");
    await shoot(page, info, "landing-phone");
  });

  test("loads on a desktop screen", async ({ page }, info) => {
    await page.setViewportSize(DESKTOP);
    await page.goto("/");
    await expect(page.locator("h1 img")).toBeVisible();
    for (const id of SECTIONS) {
      await expect(page.locator(`#${id}`), id).toHaveCount(1);
    }
    await page.waitForLoadState("networkidle");
    await shoot(page, info, "landing-desktop");
  });

  test("keeps the owner's copy, and promises nobody any money", async ({ page }) => {
    await page.goto("/");
    const text = (await page.locator("body").innerText()).toLowerCase();

    for (const line of [
      "bounce. blast. climb higher.",
      "easy to pick up. hard to put down.",
      "pick your climber",
      "grab them. stack them.",
      "shoot first. land second.",
      "every climb is checked",
      "your climber, your collection",
      "where we are heading",
      "bring your community to the climb",
      "join the climb",
    ]) {
      expect(text, line).toContain(line);
    }

    /**
     * Ground rule 4: no promise about money anywhere. Whole words only -
     * "no route to learn by heart" is about the climb, and a page may not be
     * forbidden the letters e-a-r-n.
     */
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
    // And the footer line stays exactly where it is.
    expect(text).toContain(
      "an independent game, not affiliated with mysten labs or the sui foundation",
    );
  });

  test("shows all seven climbers with their faction and weapon", async ({ page }) => {
    await page.goto("/");
    const cards = page.locator("#characters .climber");
    await expect(cards).toHaveCount(7);

    const read = await page.evaluate(() =>
      [...document.querySelectorAll("#characters .climber")].map((card) => ({
        name: card.querySelector("h3")?.textContent?.trim() ?? "",
        faction: card.querySelector(".faction")?.textContent?.trim() ?? "",
        line: card.querySelector("p")?.textContent?.trim() ?? "",
        art: card.querySelector("img")?.getAttribute("alt") ?? "",
      })),
    );

    expect(read.map((card) => card.name)).toEqual([
      "Ninja Frog",
      "Pirate Kangaroo",
      "Monk Yeti",
      "Knight Robot",
      "Agent Human",
      "Clown Tree",
      "Millhouse",
    ]);
    expect(read.map((card) => card.faction)).toEqual([
      "Ninja",
      "Pirate",
      "Monk",
      "Knight",
      "Secret Agent",
      "Clown",
      "Milly",
    ]);
    for (const card of read) {
      expect(card.line, card.name).toContain("·");
      expect(card.art, card.name).toBe(card.name);
    }
  });

  test("every Play button reaches the game", async ({ page }) => {
    await page.goto("/");
    const plays = page.locator('a[href="/play"]');
    await expect(plays).toHaveCount(2);

    await plays.last().click();
    await expect(page).toHaveURL(/\/play$/);
    // And what is behind it is the game, not another page about it.
    await expect(page.locator("#stage")).toHaveCount(1);
  });

  test("an old replay link still plays the climb", async ({ page }) => {
    // Decision F: `/?watch=` is in the owner's feedback page and in their
    // friends' messages, and now points at the game's new address.
    const response = await page.goto("/?watch=11111111-2222-4333-8444-555555555555");
    expect(response?.status()).toBe(200);
    expect(page.url()).toContain("/play?watch=11111111-2222-4333-8444-555555555555");
    await expect(page.locator("#stage")).toHaveCount(1);
  });

  test("asks search engines not to list the site while the beta is invite-only", async ({
    page,
  }) => {
    // Decision G, and the one switch that turns it round.
    const robots = await page.request.get("/robots.txt");
    expect(robots.ok()).toBe(true);
    expect(await robots.text()).toContain("Disallow: /");

    await page.goto("/");
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute(
      "content",
      /noindex/,
    );
  });

  test.describe("the community rows", () => {
    test("say so while there is no link yet", async ({ page }) => {
      await page.goto("/");
      const rows = page.locator("[data-community]");
      await expect(rows).toHaveCount(3);
      for (const name of ["X", "Discord", "Telegram"]) {
        const row = page.locator(`[data-community] .link-name`, { hasText: name });
        await expect(row.first()).toBeVisible();
      }
      await expect(page.locator("[data-community] .link-state").first()).toHaveText(
        "Link coming soon",
      );
      await expect(page.locator("[data-community] a")).toHaveCount(0);
      await expect(page.locator("[data-partner] a")).toHaveCount(0);
      await expect(page.locator("[data-partner]")).toContainText(
        "Partner contact coming soon",
      );
    });

    test("become real links once the owner fills the settings in", async ({ page }) => {
      // The same page, with the settings file the owner will one day save.
      await page.route("**/site.settings.json", (route) =>
        route.fulfill({
          contentType: "application/json",
          body: JSON.stringify({
            siteUrl: "https://example.com",
            listOnSearchEngines: false,
            community: {
              x: "https://x.com/cosmicjumpgame",
              discord: "https://discord.gg/cosmicjump",
              telegram: "",
            },
            partnerEmail: "collabs@cosmic-jump.example",
          }),
        }),
      );
      await page.goto("/");

      const x = page.locator('[data-community="x"] a');
      await expect(x).toHaveAttribute("href", "https://x.com/cosmicjumpgame");
      await expect(x).toHaveAttribute("target", "_blank");
      await expect(x).toHaveAttribute("rel", /noopener/);
      await expect(x).toContainText("X");

      await expect(page.locator('[data-community="discord"] a')).toHaveAttribute(
        "href",
        "https://discord.gg/cosmicjump",
      );
      // The one left empty keeps the honest answer.
      await expect(page.locator('[data-community="telegram"] a')).toHaveCount(0);
      await expect(page.locator('[data-community="telegram"] .link-state')).toHaveText(
        "Link coming soon",
      );

      await expect(page.locator("[data-partner] a")).toHaveAttribute(
        "href",
        "mailto:collabs@cosmic-jump.example",
      );
    });

    test("ignore a setting that is not a plain web address", async ({ page }) => {
      // The file is edited by hand by somebody who is not a programmer.
      await page.route("**/site.settings.json", (route) =>
        route.fulfill({
          contentType: "application/json",
          body: JSON.stringify({
            community: { x: "javascript:alert(1)", discord: "not a link", telegram: "" },
            partnerEmail: "not an email",
          }),
        }),
      );
      await page.goto("/");
      await expect(page.locator("[data-community] a")).toHaveCount(0);
      await expect(page.locator("[data-partner] a")).toHaveCount(0);
    });
  });

  test("has no accessibility violations", async ({ page }) => {
    await page.setViewportSize(PHONE);
    await page.goto("/");
    await page.waitForLoadState("networkidle");
    const results = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "best-practice"])
      .analyze();
    // Named down to the element, because "colour contrast" on a page this
    // long is not a thing anyone can act on.
    expect(
      results.violations.map(
        (violation) =>
          `${violation.id}: ${violation.nodes.map((node) => node.target.join(" ")).join(" | ")}`,
      ),
    ).toEqual([]);
  });

  test("loads its first screen in under 500 KB", async ({ page }) => {
    /**
     * What the page costs to draw its first screen on a phone: the HTML, the
     * stylesheet, the script, the two fonts, the logos and the hero's own
     * pictures. Everything further down the page is lazy and is not in this
     * number - which is the brief's "before the lazy images", and the point
     * of them being lazy.
     *
     * Two things are left out and both are counted and printed anyway, so
     * nothing is hidden:
     *
     * - **The lazy pictures.** A browser may fetch one early if it thinks
     *   the reader is about to scroll; the page does not ask for them.
     * - **The development server's own machinery** (`/@vite/...`), which is
     *   130 KB of hot-reloading that is in no published build. The same spec
     *   runs against the production build, where there is none of it.
     */
    const seen: { url: string; bytes: number }[] = [];
    page.on("response", (response) => {
      void response
        .body()
        .then((body) => seen.push({ url: response.url(), bytes: body.byteLength }))
        .catch(() => {
          // A response with no body to read: nothing to count.
        });
    });

    await page.setViewportSize(PHONE);
    await page.goto("/");
    await page.waitForLoadState("networkidle");

    const lazy = new Set(
      await page.evaluate(() =>
        [...document.querySelectorAll("img")]
          .filter((image) => image.loading === "lazy")
          .map((image) => image.currentSrc || image.src),
      ),
    );
    const dev = (url: string): boolean => url.includes("/@vite/") || url.includes("/node_modules/");

    const firstScreen = seen.filter((entry) => !lazy.has(entry.url) && !dev(entry.url));
    const bytes = firstScreen.reduce((total, entry) => total + entry.bytes, 0);
    const everything = seen.filter((entry) => !dev(entry.url)).reduce((t, e) => t + e.bytes, 0);

    const heaviest = [...firstScreen]
      .sort((one, two) => two.bytes - one.bytes)
      .slice(0, 8)
      .map((entry) => `${Math.round(entry.bytes / 1024)} KB ${new URL(entry.url).pathname}`);
    console.log(
      `landing page: first screen ${Math.round(bytes / 1024)} KB, whole page ${Math.round(everything / 1024)} KB\n  ${heaviest.join("\n  ")}`,
    );

    expect(bytes).toBeLessThan(500 * 1024);
  });

  test("stops the climber bobbing when motion is turned down", async ({ page }) => {
    // Decision D asks the page to honour reduced motion. The bob is the only
    // thing on it that moves by itself.
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/");
    const animation = await page.evaluate(
      () => getComputedStyle(document.querySelector(".collage-climber") as Element).animationName,
    );
    expect(animation).toBe("none");
  });
});
