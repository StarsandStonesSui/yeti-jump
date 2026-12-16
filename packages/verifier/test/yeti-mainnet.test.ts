/**
 * Yeti Jump's own network, the Summit reveal and the served pages (Y3,
 * amendment 8 §8.9.5 and §8.9.8).
 */
import { Ed25519Keypair } from "@mysten/sui/keypairs/ed25519";
import { describe, expect, it } from "vitest";
import { Badges } from "../src/badges.js";
import { type BadgeChain, TESTNET_BADGES, badgeChainFrom } from "../src/badgeChain.js";
import { loadConfig } from "../src/config.js";
import { Store } from "../src/db.js";
import { REVEAL_KEY, SummitReveal, revealSettingFrom } from "../src/reveal.js";
import { MAINNET_NOTICE, yetiPageTransform } from "../src/yetiPages.js";
import { YetiState } from "../src/yetiState.js";
import { yetiSignatureCheck } from "../src/wallet.js";

const MAINNET: BadgeChain = {
  ...TESTNET_BADGES,
  network: "mainnet",
  rpcUrl: "https://fullnode.mainnet.sui.io:443",
  packageId: `0x${"12".repeat(32)}`,
  registryId: `0x${"34".repeat(32)}`,
};

const env = (values: Record<string, string>): NodeJS.ProcessEnv =>
  Object.fromEntries(Object.entries(values).map(([key, value]) => [`COSMIC_JUMP_${key}`, value]));

describe("the badge contract follows Yeti Jump's network (§8.9.5)", () => {
  it("is Testnet's unless the setting says Mainnet", () => {
    expect(badgeChainFrom(env({}))?.packageId).toBe(TESTNET_BADGES.packageId);
    expect(badgeChainFrom(env({}), "testnet", MAINNET)?.packageId).toBe(TESTNET_BADGES.packageId);
  });

  it("is Mainnet's on Mainnet, read from a Mainnet node", () => {
    const chain = badgeChainFrom(env({}), "mainnet", MAINNET);
    expect(chain?.packageId).toBe(MAINNET.packageId);
    expect(chain?.registryId).toBe(MAINNET.registryId);
    expect(chain?.network).toBe("mainnet");
    expect(chain?.rpcUrl).toBe("https://fullnode.mainnet.sui.io:443");
  });

  it("is nothing on Mainnet before the Mainnet contract is recorded: never Testnet's", () => {
    expect(badgeChainFrom(env({}), "mainnet", null)).toBeNull();
  });

  it("cannot be pointed at another contract on Mainnet by a stray setting", () => {
    const stray = env({
      BADGE_PACKAGE: TESTNET_BADGES.packageId,
      BADGE_REGISTRY: TESTNET_BADGES.registryId,
      BADGE_NETWORK: "testnet",
    });
    expect(badgeChainFrom(stray, "mainnet", MAINNET)?.packageId).toBe(MAINNET.packageId);
    expect(badgeChainFrom(stray, "mainnet", null)).toBeNull();
    expect(badgeChainFrom(env({ BADGE_PACKAGE: "off" }), "mainnet", MAINNET)).toBeNull();
  });

  it("can be read from a paid node by one setting", () => {
    const chain = badgeChainFrom(env({ YETI_RPC_URL: "https://node.example" }), "mainnet", MAINNET);
    expect(chain?.rpcUrl).toBe("https://node.example");
  });
});

describe("the eligibility key follows it too", () => {
  // Production, so no local key file is read: only what is set here counts.
  const base = {
    ENV: "production",
    SERVER_SECRET: "s".repeat(40),
    INVITE_CODE: "invite",
    ADMIN_CODE: "a".repeat(30),
    DB: ":memory:",
  };
  const testKey = "1".repeat(64);
  const mainKey = "2".repeat(64);

  it("is the Mainnet key on Mainnet", () => {
    const config = loadConfig(
      env({ ...base, YETI_NETWORK: "mainnet", BADGE_SIGNING_KEY: testKey, BADGE_SIGNING_KEY_MAINNET: mainKey }),
    );
    expect(Buffer.from(config.badgeSigningSeed ?? []).toString("hex")).toBe(mainKey);
  });

  it("never falls back to the Testnet key: no Mainnet key, no mint", () => {
    const config = loadConfig(env({ ...base, YETI_NETWORK: "mainnet", BADGE_SIGNING_KEY: testKey }));
    expect(config.badgeSigningSeed).toBeNull();
  });

  it("is the Testnet key on Testnet, whatever else is set", () => {
    const config = loadConfig(env({ ...base, BADGE_SIGNING_KEY: testKey, BADGE_SIGNING_KEY_MAINNET: mainKey }));
    expect(config.yetiNetwork).toBe("testnet");
    expect(Buffer.from(config.badgeSigningSeed ?? []).toString("hex")).toBe(testKey);
  });

  it("refuses a network that is not one", () => {
    expect(() => loadConfig(env({ ...base, YETI_NETWORK: "devnet" }))).toThrow();
  });
});

describe("switching network empties the badge cache (§8.9.5)", () => {
  it("on the first start, on a change, and not otherwise, and records when", () => {
    const store = new Store(":memory:");
    const cache = (): number =>
      (store.handle.prepare("SELECT COUNT(*) AS n FROM badge_mints").get() as { n: number }).n;
    store.cacheMints("0xabc", { climber: true, summit: false }, 1);
    const state = new YetiState(store.handle);

    expect(state.startOn("testnet", 100)).toEqual({ switched: false, since: 100 });
    expect(cache()).toBe(0);
    store.cacheMints("0xabc", { climber: true, summit: false }, 2);
    expect(state.startOn("testnet", 200)).toEqual({ switched: false, since: 100 });
    expect(cache()).toBe(1);

    expect(state.startOn("mainnet", 300)).toEqual({ switched: true, since: 300 });
    expect(cache()).toBe(0);
    // Back, and forward again: the first Mainnet start is the one recorded.
    state.startOn("testnet", 400);
    expect(state.startOn("mainnet", 500)).toEqual({ switched: true, since: 300 });
  });
});

describe("the Summit reveal (§8.9.8)", () => {
  const setup = (count: (() => Promise<number>) | null, setting: "auto" | "off" = "auto") => {
    const store = new Store(":memory:");
    const state = new YetiState(store.handle);
    let now = 0;
    const reveal = new SummitReveal(state, count, setting, () => now);
    return { state, reveal, tick: (ms: number) => (now += ms) };
  };

  it("stays closed while the count is zero, and reads at most every five minutes", async () => {
    let reads = 0;
    const { reveal, tick } = setup(async () => {
      reads += 1;
      return 0;
    });
    expect(await reveal.check()).toBe(false);
    expect(await reveal.check()).toBe(false);
    expect(reads).toBe(1);
    tick(5 * 60 * 1000);
    await reveal.check();
    expect(reads).toBe(2);
  });

  it("opens at a count above zero, and stays open with the chain unreachable", async () => {
    let count = 1;
    let down = false;
    const { reveal, state, tick } = setup(async () => {
      if (down) throw new Error("down");
      return count;
    });
    expect(await reveal.check()).toBe(true);
    expect(state.get(REVEAL_KEY)).not.toBeNull();
    down = true;
    count = 0;
    tick(60 * 60 * 1000);
    expect(await reveal.check()).toBe(true);
    // And for a new process on the same database.
    const again = new SummitReveal(state, async () => 0);
    expect(again.revealed()).toBe(true);
  });

  it("never opens with no count to read: a Testnet server", async () => {
    const { reveal } = setup(null);
    expect(await reveal.check()).toBe(false);
  });

  it("is held shut by the setting, even after the latch", async () => {
    const { reveal, state } = setup(async () => 1, "off");
    expect(await reveal.check()).toBe(false);
    state.set(REVEAL_KEY, "1");
    expect(reveal.revealed()).toBe(false);
  });

  it("takes auto and off and nothing else", () => {
    expect(revealSettingFrom(undefined)).toBe("auto");
    expect(revealSettingFrom("off")).toBe("off");
    expect(() => revealSettingFrom("on")).toThrow();
  });
});

describe("the cabinet after the reveal (§8.9.8)", () => {
  const badges = new Badges("test-secret");

  it("shows nobody the Summit slot before it", () => {
    const slots = badges.cabinet({ runs: 3, summited: false, own: true, revealed: false });
    expect(slots.map((slot) => slot.slot)).toEqual(["climber"]);
  });

  it("shows everybody a locked Summit slot after it", () => {
    const slots = badges.cabinet({ runs: 3, summited: false, own: false, revealed: true });
    expect(slots.map((slot) => slot.slot)).toEqual(["climber", "summit"]);
    expect(slots[1]?.state).toBe("locked");
    expect(slots[1]?.progress).toBeUndefined();
  });

  it("still keeps a summit nobody has minted to the wallet itself", () => {
    const stranger = badges.cabinet({ runs: 3, summited: true, own: false, revealed: true });
    expect(stranger[1]?.state).toBe("locked");
    const own = badges.cabinet({ runs: 3, summited: true, own: true, revealed: true });
    expect(own[1]?.state).toBe("earned");
  });
});

describe("the served Yeti pages", () => {
  const badges = new Badges("test-secret");
  const page = `<!doctype html><html><head><title>t</title></head><body>
<!-- yeti:notice --><p class="testnet-note">Yeti Jump is on Sui Testnet.</p><!-- /yeti:notice -->
<!-- yeti:badges --></body></html>`;
  const transform = (network: "testnet" | "mainnet", revealed: boolean) =>
    yetiPageTransform({
      network,
      revealed: () => revealed,
      summit: () => badges.summitDescription(),
      climber: () => badges.climberDescription(),
    });

  it("carry the network", () => {
    expect(transform("testnet", false)(page, "landing")).toContain(
      '<meta name="cosmic-jump:yeti-network" content="testnet" />',
    );
    expect(transform("mainnet", false)(page, "play")).toContain(
      '<meta name="cosmic-jump:yeti-network" content="mainnet" />',
    );
  });

  it("keep the Testnet notice on Testnet and carry the Mainnet one on Mainnet", () => {
    expect(transform("testnet", false)(page, "landing")).toContain("Yeti Jump is on Sui Testnet.");
    const mainnet = transform("mainnet", false)(page, "player");
    expect(mainnet).not.toContain("Yeti Jump is on Sui Testnet.");
    expect(mainnet).toContain(MAINNET_NOTICE);
    expect(mainnet).toContain("Yeti Jump is live on Sui Mainnet.");
  });

  it("say nothing of the Summit badge until the reveal, and describe it after", () => {
    const name = badges.summitDescription().name;
    expect(transform("mainnet", false)(page, "landing")).not.toContain(name);
    const after = transform("mainnet", true)(page, "landing");
    expect(after).toContain(name);
    expect(after).toContain(badges.summitDescription().how);
    // Only on the landing page.
    expect(transform("mainnet", true)(page, "player")).not.toContain(name);
  });
});

describe("the Yeti sign-in's check (open question 22)", () => {
  it("checks an ordinary wallet's signature with no node at all", async () => {
    // An address no node is listening at: the check must not need one.
    const check = yetiSignatureCheck("mainnet", "https://127.0.0.1:1");
    const keypair = new Ed25519Keypair();
    const message = new TextEncoder().encode("Yeti Jump - sign in");
    const { signature } = await keypair.signPersonalMessage(message);
    expect(await check(message, signature, keypair.toSuiAddress())).toBe(true);
    expect(await check(message, signature, new Ed25519Keypair().toSuiAddress())).toBe(false);
    expect(await check(new TextEncoder().encode("other"), signature, keypair.toSuiAddress())).toBe(false);
    expect(await check(message, "not a signature", keypair.toSuiAddress())).toBe(false);
  });
});
