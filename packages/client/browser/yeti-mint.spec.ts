import { type Page, expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { BADGE_DEPLOYMENTS } from "@cosmic-jump/shared";
import { installServer } from "./server.js";

/**
 * The Mint button, against a mocked wallet (amendment 8 §8.8.10 and §8.8.13,
 * Y2 milestone 5).
 *
 * **Why mocked.** A browser in a test suite has no wallet extension, so a
 * spec that needed a real one would be a spec nobody ever ran - and the mint
 * flow has five outcomes a player can hit, four of which are failures. The
 * fake is hung on `window.__cosmicJumpWallet`, which `yeti-mint.ts` reads in
 * the production build as well as the dev one - for the same reason
 * `main.ts`'s `__cosmicJump` handle is in both, since the criterion is that
 * the suite passes against the artefact that is published. The **real** mints
 * are proved against Sui Testnet in the same milestone, with their digests
 * written down.
 *
 * **The fake holds no contract and no badge.** Everything the page shows
 * about a badge - its name, its picture, the line under it and the target of
 * the transaction - comes from the fake *server*, exactly as it comes from
 * the real one. Nothing in this file names the secret badge, and nothing in
 * it could leak into the bundle if it did.
 */

const ADDRESS = `0x${"1".repeat(63)}2`;
const ART = `/v1/yeti/badge/${"ab".repeat(16)}`;

/**
 * The Testnet badge package's own mint, because the page refuses any other
 * (Y3, the wallet-safety review's finding 3). Nothing is signed for real: the
 * wallet below is a fake.
 */
const TESTNET = BADGE_DEPLOYMENTS.testnet as { packageId: string; registryId: string };
const TARGET = `${TESTNET.packageId}::yeti_climber::mint_yeti_climber`;

const EARNED = {
  slot: "climber",
  name: "Yeti Climber",
  state: "earned",
  art: ART,
  how: "Ten verified Yeti Jump climbs.",
  progress: { have: 10, need: 10 },
  minted: false,
  mintable: true,
  mintNote: "Earned, and ready to mint.",
};

const MINTED = {
  ...EARNED,
  minted: true,
  mintable: false,
  mintNote: "Minted, and in this wallet.",
};

const NOTE = {
  ok: true,
  expiresAt: Date.now() + 300_000,
  network: "testnet",
  call: {
    target: TARGET,
    arguments: [
      { kind: "object", value: TESTNET.registryId },
      { kind: "vector_u8", value: "ab".repeat(64) },
      { kind: "u64", value: String(Date.now() + 300_000) },
      { kind: "object", value: "0x6" },
    ],
  },
};

/**
 * How the fake wallet behaves on this page.
 *
 * It is installed **before** any module runs, so the page's own
 * `import("./yeti-mint.js")` picks it up whichever entry point loaded it.
 */
type Behaviour =
  | "succeeds"
  | "fails"
  | "already"
  | "cancels"
  | "wrongNetwork"
  | "noGas"
  | "wrongAccount";

const installWallet = async (page: Page, behaviour: Behaviour): Promise<void> => {
  await page.addInitScript(
    ({ how, address }: { how: string; address: string }) => {
      (window as unknown as { __mintBehaviour: string }).__mintBehaviour = how;
      (window as unknown as { __mintAccount: string }).__mintAccount =
        how === "wrongAccount" ? `0x${"9".repeat(64)}` : address;
    },
    { how: behaviour, address: ADDRESS },
  );
  await page.addInitScript(() => {
    const how = (window as unknown as { __mintBehaviour: string }).__mintBehaviour;
    const account = (window as unknown as { __mintAccount: string }).__mintAccount;
    const calls: unknown[] = [];
    (window as unknown as { __mintCalls: unknown[] }).__mintCalls = calls;
    const chains = how === "wrongNetwork" ? ["sui:mainnet"] : ["sui:testnet"];
    const kit = {
      connectWallet: () => Promise.resolve(null),
      signAndExecuteTransaction: (args: unknown) => {
        calls.push(args);
        if (how === "cancels") return Promise.reject(new Error("User rejected the request"));
        if (how === "noGas") {
          return Promise.reject(new Error("Insufficient gas: no SUI to pay for this"));
        }
        if (how === "already") {
          return Promise.resolve({
            $kind: "FailedTransaction",
            FailedTransaction: {
              digest: "d",
              status: { success: false, error: "MoveAbort 'EAlreadyMinted': This wallet has already minted this badge" },
            },
          });
        }
        if (how === "fails") {
          return Promise.resolve({
            $kind: "FailedTransaction",
            FailedTransaction: { digest: "d", status: { success: false, error: "something went wrong" } },
          });
        }
        return Promise.resolve({ $kind: "Transaction", Transaction: { digest: "ok", status: { success: true } } });
      },
      stores: {
        $wallets: { get: () => [{ name: "A test wallet" }] },
        $connection: {
          get: () => ({ isConnected: true, account: { address: account, chains } }),
        },
      },
    };
    // The name `yeti-mint.ts` reads, in the dev build and the production
    // build alike. Set before any module runs, so the page finds it whichever
    // entry point loaded the mint flow.
    (window as unknown as { __cosmicJumpWallet: unknown }).__cosmicJumpWallet = kit;
  });
};

/** Opens the profile with the badge earned, and the fake wallet in place. */
const openProfile = async (
  page: Page,
  behaviour: Behaviour,
  options: { note?: unknown; trophies?: unknown[]; after?: Record<string, unknown> } = {},
): Promise<void> => {
  await installWallet(page, behaviour);
  await installServer(page, {
    wallets: true,
    sessionAddress: ADDRESS,
    yetiProfile: { runs: 10, top: [], trophies: options.trophies ?? [EARNED] },
    yetiMintNote: (options.note ?? NOTE) as Record<string, unknown>,
    ...(options.after === undefined ? {} : { yetiProfileAfterMint: options.after }),
  });
  await page.goto(`/yeti/player/${ADDRESS}`);
};

const status = (page: Page) => page.locator(".trophy-mint-status");

test.describe("the Mint button on a profile", () => {
  test("is there for a badge the wallet has earned, and mints it", async ({ page }) => {
    await openProfile(page, "succeeds", { after: { trophies: [MINTED] } });

    const mint = page.locator(".trophy-mint");
    await expect(mint).toHaveCount(1);
    await expect(mint).toHaveText("Mint");
    await expect(page.locator(".trophy-mint-note")).toHaveText("Earned, and ready to mint.");

    await mint.click();

    // It re-read the cabinet from the chain rather than guessing, and the
    // chain's answer is what the slot now says. (The "Minted." status line is
    // deliberately not asserted: the redraw replaces it, and a test that
    // raced the redraw would be a flaky test about nothing.)
    await expect(page.locator(".trophy-mint-note")).toHaveText("Minted, and in this wallet.");
    await expect(page.locator(".trophy-mint")).toHaveCount(0);

    // The page replayed exactly the call the server described, once.
    const calls = await page.evaluate(() => (window as unknown as { __mintCalls: unknown[] }).__mintCalls);
    expect(calls).toHaveLength(1);
  });

  test("is absent for a badge the wallet has not earned", async ({ page }) => {
    await openProfile(page, "succeeds", {
      trophies: [
        {
          slot: "climber",
          name: "Yeti Climber",
          state: "locked",
          art: ART,
          how: "Ten verified Yeti Jump climbs.",
          progress: { have: 7, need: 10 },
        },
      ],
    });
    await expect(page.locator(".trophy-mint")).toHaveCount(0);
    await expect(page.locator(".trophy")).toHaveCount(1);
  });

  test("says the climb is being verified when the server will not sign", async ({ page }) => {
    await openProfile(page, "succeeds", { note: { ok: false, reason: "PENDING" } });
    await page.locator(".trophy-mint").click();
    await expect(status(page)).toContainText("still being verified");
    // And never a verdict.
    await expect(status(page)).not.toContainText("bot");
    await expect(status(page)).not.toContainText("review");
  });

  test("names the network to switch to when the wallet is on the wrong one", async ({ page }) => {
    await openProfile(page, "wrongNetwork");
    await page.locator(".trophy-mint").click();
    await expect(status(page)).toContainText("Switch it to Sui Testnet");
    // Nothing was signed.
    const calls = await page.evaluate(() => (window as unknown as { __mintCalls: unknown[] }).__mintCalls);
    expect(calls).toHaveLength(0);
  });

  test("asks no wallet to sign a call to any other package", async ({ page }) => {
    const elsewhere = {
      ...NOTE,
      call: { ...NOTE.call, target: `0x${"ab".repeat(32)}::yeti_climber::mint_yeti_climber` },
    };
    await openProfile(page, "succeeds", { note: elsewhere });
    await page.locator(".trophy-mint").click();
    await expect(status(page)).toContainText("did not look right");
    const calls = await page.evaluate(() => (window as unknown as { __mintCalls: unknown[] }).__mintCalls);
    expect(calls).toHaveLength(0);
  });

  test("asks no wallet to sign a call that passes another object", async ({ page }) => {
    const [, signature, expiry, clock] = NOTE.call.arguments;
    const swapped = {
      ...NOTE,
      call: {
        ...NOTE.call,
        arguments: [{ kind: "object", value: `0x${"cd".repeat(32)}` }, signature, expiry, clock],
      },
    };
    await openProfile(page, "succeeds", { note: swapped });
    await page.locator(".trophy-mint").click();
    await expect(status(page)).toContainText("did not look right");
    const calls = await page.evaluate(() => (window as unknown as { __mintCalls: unknown[] }).__mintCalls);
    expect(calls).toHaveLength(0);
  });

  test("asks no wallet to sign when its account is not the signed-in one", async ({ page }) => {
    await openProfile(page, "wrongAccount");
    await page.locator(".trophy-mint").click();
    await expect(status(page)).toContainText("not the one you signed in with");
    const calls = await page.evaluate(() => (window as unknown as { __mintCalls: unknown[] }).__mintCalls);
    expect(calls).toHaveLength(0);
  });

  test("names the chain it is signing for", async ({ page }) => {
    await openProfile(page, "succeeds", { after: { trophies: [MINTED] } });
    await page.locator(".trophy-mint").click();
    await expect(page.locator(".trophy-mint-note")).toHaveText("Minted, and in this wallet.");
    const calls = await page.evaluate(
      () => (window as unknown as { __mintCalls: { chain?: string }[] }).__mintCalls,
    );
    expect(calls[0]?.chain).toBe("sui:testnet");
  });

  test("points at the faucet when there is no gas", async ({ page }) => {
    await openProfile(page, "noGas");
    await page.locator(".trophy-mint").click();
    await expect(status(page)).toContainText("Testnet SUI");
    await expect(status(page).locator("a")).toHaveAttribute("href", /faucet/);
  });

  test("is gentle when the player cancels in their wallet", async ({ page }) => {
    await openProfile(page, "cancels");
    await page.locator(".trophy-mint").click();
    await expect(status(page)).toContainText("That was cancelled");
    await expect(status(page)).toContainText("still yours to mint");
    // The button comes back, because nothing happened.
    await expect(page.locator(".trophy-mint")).toBeEnabled();
  });

  test("says nothing was charged when the mint fails", async ({ page }) => {
    await openProfile(page, "fails");
    await page.locator(".trophy-mint").click();
    await expect(status(page)).toContainText("did not go through");
    await expect(status(page)).toContainText("Nothing was charged");
    await expect(page.locator(".trophy-mint")).toBeEnabled();
  });

  test("says so when the badge is already minted", async ({ page }) => {
    await openProfile(page, "already", { after: { trophies: [MINTED] } });
    await page.locator(".trophy-mint").click();
    await expect(page.locator(".trophy-mint-note")).toHaveText("Minted, and in this wallet.");
  });

  /**
   * One press, one signature. A second press while the wallet is open would
   * ask the server for a second note and the player for a second signature,
   * for a badge the contract allows once.
   */
  test("asks for one signature however many times it is pressed", async ({ page }) => {
    await openProfile(page, "cancels");
    const mint = page.locator(".trophy-mint");
    // Three presses in a row, with no waiting between them.
    await mint.dispatchEvent("click");
    await mint.dispatchEvent("click");
    await mint.dispatchEvent("click");
    await expect(status(page)).toContainText("That was cancelled");
    const calls = await page.evaluate(() => (window as unknown as { __mintCalls: unknown[] }).__mintCalls);
    expect(calls).toHaveLength(1);
  });

  test("has no accessibility violations with the button on the page", async ({ page }) => {
    await openProfile(page, "succeeds");
    const results = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
      .analyze();
    expect(results.violations).toEqual([]);
  });

  test("works at phone width", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openProfile(page, "succeeds", { after: { trophies: [MINTED] } });
    const mint = page.locator(".trophy-mint");
    await expect(mint).toBeVisible();
    const box = await mint.boundingBox();
    expect(box?.width ?? 0).toBeLessThanOrEqual(390);
    await mint.click();
    await expect(page.locator(".trophy-mint-note")).toHaveText("Minted, and in this wallet.");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  });
});
