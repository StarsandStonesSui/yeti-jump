/**
 * Public profiles, the trophy cabinet, and the badge that is a secret
 * (amendment 8.5 and §8.7, Y1 milestone 4).
 *
 * The milestone's acceptance criteria, in order: a wallet with runs, a wallet
 * with none, a wallet with a summit and one without, and an address that has
 * never played; and the one that matters most - **the Summit badge's name and
 * art are absent from every answer to a wallet that has not summited**, and
 * from anything the site serves to a player.
 *
 * Nothing here is on-chain and nothing here touches the network: the names
 * resolver is `addressesOnly`, as it is in every other test.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Mode } from "@cosmic-jump/core";
import type { YetiProfileResponse } from "@cosmic-jump/shared";
import { Ed25519Keypair } from "@mysten/sui/keypairs/ed25519";
import type { FastifyInstance } from "fastify";
import { beforeEach, describe, expect, it } from "vitest";
import { Badges, CLIMBER_RUNS } from "../src/badges.js";
import { TESTNET_BADGES } from "../src/badgeChain.js";
import type { SubmittedRun } from "../src/db.js";
import { buildServer } from "../src/server.js";
import { Service } from "../src/service.js";
import { type Harness, harness } from "./helpers.js";

process.env.COSMIC_JUMP_LOG_LEVEL = "silent";

/**
 * The secret, as this test knows it: read from the verifier's own module.
 *
 * The test has to name the badge to be able to look for it, and this is the
 * one file in the repository outside the verifier that does. It is a **test**,
 * which is never built, never bundled and never served - and it reads the name
 * from `Badges` rather than writing it down, so a rename cannot leave the
 * check looking for a string that no longer exists.
 */
const summitBadge = (): { name: string; art: string } => {
  const badges = new Badges("test-secret");
  const trophy = badges
    .cabinet({ runs: 1, summited: true, own: true })
    .find((slot) => slot.slot !== "climber");
  if (trophy === undefined) throw new Error("the summit slot is missing from the cabinet");
  return { name: trophy.name, art: trophy.art };
};

const ADDRESS = new Ed25519Keypair().toSuiAddress();
const OTHER = new Ed25519Keypair().toSuiAddress();
const NEVER_PLAYED = new Ed25519Keypair().toSuiAddress();

interface Fixture {
  h: Harness;
  app: FastifyInstance;
  badges: Badges;
}

const build = (): Fixture => {
  const h = harness();
  const badges = new Badges("test-secret");
  const service = new Service(h.store, h.runs, h.signer, h.clock.now, undefined, { badges });
  return { h: { ...h, service }, app: buildServer(service), badges };
};

let fixture: Fixture;
beforeEach(() => {
  fixture = build();
});

/** A stored Yeti run for a wallet, without climbing one. */
const place = (
  address: string,
  metres: number,
  overrides: Partial<SubmittedRun> = {},
): SubmittedRun => {
  const id = `${address}-${metres}-${Math.random()}`;
  const run: SubmittedRun = {
    id,
    day: "2026-11-25",
    nickname: "",
    metres,
    frames: metres * 2,
    tape: "",
    tapeHash: id,
    traceHash: 1,
    claimedMetres: metres,
    claimedFrames: metres * 2,
    clientBuild: "test",
    flags: [],
    signals: {},
    rulesVersion: 13,
    summited: false,
    struck: false,
    thorny: false,
    burned: false,
    mode: Mode.YETI,
    ip: "10.0.0.1",
    createdAt: fixture.h.clock.now(),
    rejection: null,
    openRunId: id,
    seedHash: id,
    signature: "",
    playerToken: "a".repeat(32),
    walletAddress: address,
    characterId: "lofi-the-yeti",
    verdict: "clean",
    verdictScore: 0,
    decision: "",
    decidedAt: 0,
    shotsFired: 0,
    defeated: [],
    pickedUp: [],
    haloRescues: 0,
    haloDefeats: 0,
    bubblePops: 0,
    latency: {},
    playtest: true,
    ...overrides,
  };
  fixture.h.store.insertRun(run);
  return run;
};

const profileOf = async (address: string): Promise<YetiProfileResponse> => {
  const response = await fixture.app.inject({ method: "GET", url: `/v1/yeti/profile/${address}` });
  expect(response.statusCode).toBe(200);
  return response.json() as YetiProfileResponse;
};

describe("a wallet's public profile", () => {
  it("shows the wallet's best five climbs, highest first", async () => {
    for (const metres of [100, 900, 400, 1500, 250, 60]) place(ADDRESS, metres);
    const profile = await profileOf(ADDRESS);

    expect(profile.top.map((run) => run.metres)).toEqual([1500, 900, 400, 250, 100]);
    expect(profile.top[0]?.characterId).toBe("lofi-the-yeti");
    expect(profile.top[0]?.runId).not.toBe("");
    expect(profile.runs).toBe(6);
  });

  it("shows the shortened address when the wallet has no name", async () => {
    place(ADDRESS, 100);
    const profile = await profileOf(ADDRESS);
    expect(profile.named).toBe(false);
    expect(profile.name).toBe(`${ADDRESS.slice(0, 6)}…${ADDRESS.slice(-4)}`);
    // The full address is always there as well: a name is for recognising,
    // the address is for being sure (§8.5).
    expect(profile.address).toBe(ADDRESS);
  });

  it("gives a wallet that has never played a page, not a 404", async () => {
    const profile = await profileOf(NEVER_PLAYED);
    expect(profile.runs).toBe(0);
    expect(profile.top).toEqual([]);
    expect(profile.summited).toBe(false);
    // The locked Yeti Climber slot, with nothing done towards it yet.
    expect(profile.trophies).toHaveLength(1);
    expect(profile.trophies[0]?.state).toBe("locked");
    expect(profile.trophies[0]?.progress).toEqual({ have: 0, need: CLIMBER_RUNS });
  });

  it("counts only this wallet's verified runs", async () => {
    place(ADDRESS, 100);
    place(ADDRESS, 200, { rejection: "SCORE_MISMATCH" });
    place(OTHER, 900);
    const profile = await profileOf(ADDRESS);
    expect(profile.runs).toBe(1);
    expect(profile.top).toHaveLength(1);
  });

  it("refuses something that is not an address, and says so differently", async () => {
    const response = await fixture.app.inject({ method: "GET", url: "/v1/yeti/profile/lofi" });
    expect(response.statusCode).toBe(400);
  });

  it("is public: no session, no code, nothing of the reader's", async () => {
    place(ADDRESS, 100);
    const response = await fixture.app.inject({
      method: "GET",
      url: `/v1/yeti/profile/${ADDRESS}`,
    });
    expect(response.statusCode).toBe(200);
    const body = response.body;
    // What a profile deliberately does not carry (§8.5).
    for (const leak of ["10.0.0.1", "a".repeat(32), "verdict", "signals", "SCORE_MISMATCH"]) {
      expect(body).not.toContain(leak);
    }
  });
});

describe("the trophy cabinet", () => {
  it("shows the Yeti Climber slot locked, with the progress towards it", async () => {
    for (let i = 0; i < 7; i += 1) place(ADDRESS, 100 + i);
    const profile = await profileOf(ADDRESS);
    const climber = profile.trophies[0];
    expect(climber?.state).toBe("locked");
    expect(climber?.progress).toEqual({ have: 7, need: 10 });
    // It is the badge that tells a new player there is something to earn, so
    // it says how it is earned (§8.7.3).
    expect(climber?.how).not.toBe("");
  });

  it("earns the Yeti Climber slot at ten verified runs", async () => {
    for (let i = 0; i < CLIMBER_RUNS; i += 1) place(ADDRESS, 100 + i);
    const profile = await profileOf(ADDRESS);
    expect(profile.trophies[0]?.state).toBe("earned");
    expect(profile.trophies[0]?.mintNote).toBeDefined();
  });

  it("serves a badge's picture from its own opaque address", async () => {
    const profile = await profileOf(NEVER_PLAYED);
    const art = profile.trophies[0]?.art ?? "";
    expect(art).toMatch(/^\/v1\/yeti\/badge\/[0-9a-f]{32}$/);

    const response = await fixture.app.inject({ method: "GET", url: art });
    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toContain("image");
  });

  it("serves the owner's own art, where the step has been run", async () => {
    /**
     * `pnpm badges:art` processes `assets/raw/badges` into
     * `packages/verifier/badges`, which is committed and is **inside the
     * verifier**: the raw art is not in the Docker image, and the served
     * client must never hold these files (§8.7.1). WebP is what a page gets.
     */
    const profile = await profileOf(NEVER_PLAYED);
    const response = await fixture.app.inject({
      method: "GET",
      url: profile.trophies[0]?.art ?? "",
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toBe("image/webp");
    // A real picture, not the placeholder drawing.
    expect(response.rawPayload.byteLength).toBeGreaterThan(20_000);
  });

  it("answers an address that is not a badge's with 404", async () => {
    const response = await fixture.app.inject({
      method: "GET",
      url: `/v1/yeti/badge/${"0".repeat(32)}`,
    });
    expect(response.statusCode).toBe(404);
  });
});

describe("the Summit badge is a secret", () => {
  it("appears for the wallet that earned it, asking as itself", async () => {
    place(ADDRESS, 5000, { summited: true });
    const profile = await fixture.h.service.yetiProfile(ADDRESS, ADDRESS);
    expect(profile.summited).toBe(true);
    expect(profile.trophies).toHaveLength(2);
    expect(profile.trophies[1]?.state).toBe("earned");
    expect(profile.trophies[1]?.name).toBe(summitBadge().name);
    // And the congratulations panel's words, for the summit screen (§8.7.4).
    expect(profile.reveal?.trophy.name).toBe(summitBadge().name);
    expect(profile.reveal?.lines.length).toBeGreaterThan(0);
  });

  it("does not appear to anybody else, until Y2's mint makes it public", async () => {
    /**
     * The owner's answer to open question 10, 25 November 2026, which is
     * stricter than amendment 8.5: the reveal belongs to the mint. Minting
     * arrives in Y2, so in Y1 a summited wallet's **public** page says
     * nothing - not to a visitor, and not to another signed-in player.
     */
    place(ADDRESS, 5000, { summited: true });

    const stranger = await fixture.h.service.yetiProfile(ADDRESS, OTHER);
    expect(stranger.summited).toBe(true);
    expect(stranger.trophies).toHaveLength(1);
    expect(stranger.reveal).toBeUndefined();

    const response = await fixture.app.inject({
      method: "GET",
      url: `/v1/yeti/profile/${ADDRESS}`,
    });
    expect(response.body).not.toContain(summitBadge().name);
    expect(response.body).not.toContain(summitBadge().art);
  });

  it("is absent from the answer for a wallet that has not summited", async () => {
    for (let i = 0; i < 12; i += 1) place(ADDRESS, 100 + i);
    const response = await fixture.app.inject({
      method: "GET",
      url: `/v1/yeti/profile/${ADDRESS}`,
    });
    const profile = response.json() as YetiProfileResponse;

    // Not hidden, not disabled, not "???": one slot, and it is the Climber.
    expect(profile.trophies).toHaveLength(1);
    expect(profile.trophies[0]?.slot).toBe("climber");
    // An absent key says nothing; a null one says there is something.
    expect("reveal" in profile).toBe(false);
    expect(Object.keys(profile)).not.toContain("summitBadge");

    const { name, art } = summitBadge();
    expect(response.body).not.toContain(name);
    expect(response.body).not.toContain(art);
  });

  it("is absent from a summited wallet's board row and from the boards", async () => {
    place(ADDRESS, 5000, { summited: true });
    const board = await fixture.app.inject({ method: "GET", url: "/v1/yeti/leaderboard" });
    // A crown on a board row is not a badge: the summit is public, the badge
    // is not (§8.7.1).
    expect(board.body).toContain("summited");
    expect(board.body).not.toContain(summitBadge().name);
  });

  it("is not reachable by guessing the art's address", async () => {
    // The address is derived from the server's secret, so a server with a
    // different secret serves the same picture at a different address, and
    // neither can be worked out from the other.
    const mine = new Badges("test-secret")
      .cabinet({ runs: 0, summited: true, own: true })
      .find((slot) => slot.slot !== "climber")?.art;
    const theirs = new Badges("another-secret")
      .cabinet({ runs: 0, summited: true, own: true })
      .find((slot) => slot.slot !== "climber")?.art;
    expect(mine).not.toBe(theirs);

    const response = await fixture.app.inject({ method: "GET", url: theirs ?? "" });
    expect(response.statusCode).toBe(404);
  });
});

/**
 * The bundle, and everything else a player can download.
 *
 * `pnpm check:bundle` guards the band table; this guards the badge. It reads
 * the client's **source**, which is what the bundle is built from, and the
 * built `dist` as well when there is one, because the acceptance criterion is
 * about the production bundle and a source check alone would pass a build made
 * from something else.
 */
const here = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(here, "../../..");

const filesUnder = (dir: string, extensions: Set<string>): string[] => {
  let found: string[] = [];
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return found;
  }
  for (const entry of entries) {
    if (entry === "node_modules" || entry.startsWith(".")) continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) found = found.concat(filesUnder(full, extensions));
    else if (extensions.has(extname(full).toLowerCase())) found.push(full);
  }
  return found;
};

/**
 * Everything the Summit badge must not be called anywhere a player can reach
 * (amendment 8 §8.7.1, extended by Y2 milestone 5).
 *
 * Y1 guarded the badge's **name** and its **art file**. Y2 adds the four
 * things the contract gave it: its Move type, its module, its mint function
 * and its Walrus address. They are read from the verifier's own modules
 * rather than written down here, so a rename cannot leave this test looking
 * for a string that no longer exists.
 *
 * `packageId` and `registryId` are deliberately **not** on the list. They
 * are one package and one shared object on a public chain, and §8.7.2 already
 * accepts that the type's existence is public from the moment its Display is
 * published. What this test is for is the promise that can be kept: no player
 * learns of the badge **from the game**.
 */
const summitWords = (): string[] => {
  const { name } = summitBadge();
  const slot = TESTNET_BADGES.slots.summit;
  const walrus = JSON.parse(
    readFileSync(join(ROOT, "tools/badges/testnet-blobs.json"), "utf8"),
  ) as { blobs: { slot: string; blobId: string }[] };
  const blob = walrus.blobs.find((entry) => entry.slot === "summit")?.blobId;
  return [
    name,
    "yeti-summit-badge",
    slot.type,
    slot.module,
    slot.mint,
    ...(blob === undefined ? [] : [blob]),
  ];
};

describe("nothing a player downloads mentions the Summit badge", () => {
  const { name } = summitBadge();
  const artFile = "yeti-summit-badge";

  /**
   * The Y2 half: the client's source and its build carry none of the six
   * words, not merely the two Y1 guarded.
   */
  it("carries none of its type, module, function or Walrus address", () => {
    const words = summitWords();
    expect(words.length).toBe(6);
    const sources = [
      ...filesUnder(join(ROOT, "packages/client/src"), new Set([".ts", ".css", ".html"])),
      ...filesUnder(join(ROOT, "packages/shared/src"), new Set([".ts"])),
      ...filesUnder(join(ROOT, "packages/client/dist"), new Set([".js", ".mjs", ".css", ".html", ".json", ".map"])),
      join(ROOT, "packages/client/index.html"),
      join(ROOT, "packages/client/play.html"),
      join(ROOT, "packages/client/yeti.html"),
      join(ROOT, "packages/client/player.html"),
    ];
    const guilty: string[] = [];
    for (const file of sources) {
      let text: string;
      try {
        text = readFileSync(file, "utf8");
      } catch {
        continue;
      }
      for (const word of words) {
        if (text.includes(word)) guilty.push(`${file}: ${word}`);
      }
    }
    expect(guilty).toEqual([]);
  });

  it("is not in the client's source, which is what the bundle is built from", () => {
    const sources = [
      ...filesUnder(join(ROOT, "packages/client/src"), new Set([".ts", ".css", ".html"])),
      ...filesUnder(join(ROOT, "packages/shared/src"), new Set([".ts"])),
      join(ROOT, "packages/client/index.html"),
      join(ROOT, "packages/client/play.html"),
      join(ROOT, "packages/client/yeti.html"),
      join(ROOT, "packages/client/player.html"),
    ];
    const guilty: string[] = [];
    for (const file of sources) {
      let text: string;
      try {
        text = readFileSync(file, "utf8");
      } catch {
        continue;
      }
      if (text.includes(name) || text.includes(artFile)) guilty.push(file);
    }
    expect(guilty).toEqual([]);
  });

  it("is not in the production bundle, where one has been built", () => {
    const dist = join(ROOT, "packages/client/dist");
    const files = filesUnder(dist, new Set([".js", ".mjs", ".css", ".html", ".json", ".map"]));
    // No build on this machine is not a pass in disguise: the source check
    // above runs either way, and the publish builds from that source.
    const guilty = files.filter((file) => {
      const text = readFileSync(file, "utf8");
      return text.includes(name) || text.includes(artFile);
    });
    expect(guilty).toEqual([]);
  });

  it("has no art the asset pipeline could publish", () => {
    // The processed badge must land outside `packages/client/public`, or the
    // pipeline would publish it by doing exactly what it is for (§8.7.1).
    const published = filesUnder(join(ROOT, "packages/client/public"), new Set([".png", ".webp", ".svg", ".jpg"]));
    expect(published.filter((file) => file.includes(artFile))).toEqual([]);
  });
});
