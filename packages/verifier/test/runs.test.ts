import { PREFETCH_CHUNKS, RULES_VERSION } from "@cosmic-jump/core";
import { beforeEach, describe, expect, it } from "vitest";
import { MASTER_SEED_BYTES, toHex } from "../src/keys.js";
import { type Harness, harness } from "./helpers.js";

let h: Harness;

beforeEach(() => {
  h = harness();
});

const open = (ip = "10.0.0.1", playerToken?: string) =>
  h.runs.open(ip, h.clock.now(), playerToken);

describe("opening a run", () => {
  it("hands back a run id, the rules it will be scored under, and the first chunks", async () => {
    const opened = await open();
    expect(opened.runId).toMatch(/^[0-9a-f-]{36}$/);
    expect(opened.rulesVersion).toBe(RULES_VERSION);
    expect(opened.chunks).toHaveLength(PREFETCH_CHUNKS);
    expect(opened.chunks.map((chunk) => chunk.index)).toEqual([0, 1]);
  });

  it("draws a different master seed every time, and never sends it", async () => {
    const seeds = new Set<string>();
    for (let i = 0; i < 20; i += 1) {
      const opened = await open();
      const record = await h.runs.forReplay(opened.runId);
      expect(record?.masterSeed.length).toBe(MASTER_SEED_BYTES);
      seeds.add(toHex(record?.masterSeed as Uint8Array));
      // Nothing in the response is the seed, or derived from it reversibly.
      expect(JSON.stringify(opened)).not.toContain(toHex(record?.masterSeed as Uint8Array));
    }
    expect(seeds.size).toBe(20);
  });

  it("issues a player token, and keeps the one it is given", async () => {
    const first = await open();
    expect(first.playerToken).toMatch(/^[0-9a-f]{32}$/);

    const second = await open("10.0.0.2", first.playerToken);
    expect(second.playerToken).toBe(first.playerToken);

    // Two players who present nothing are two players.
    const third = await open("10.0.0.3");
    expect(third.playerToken).not.toBe(first.playerToken);
  });

  it("issues a fresh token rather than trusting a malformed one", async () => {
    const opened = await open("10.0.0.4", "not-a-token");
    expect(opened.playerToken).toMatch(/^[0-9a-f]{32}$/);
    expect(opened.playerToken).not.toBe("not-a-token");
  });

  it("records the opening request for each chunk it hands over", async () => {
    const opened = await open();
    const record = await h.runs.forReplay(opened.runId);
    expect([...(record?.keyRequests.keys() ?? [])].sort()).toEqual([0, 1]);
    expect(record?.openedAt).toBe(h.clock.now());
    expect(record?.submittedAt).toBeNull();
  });
});

describe("fetching a chunk", () => {
  it("derives the same keys the open response did", async () => {
    const opened = await open();
    const again = await h.runs.chunk(opened.runId, 0, h.clock.now());
    expect(again).toEqual(opened.chunks[0]);
  });

  it("keeps the time of the FIRST request, not the latest", async () => {
    const opened = await open();
    const firstAt = h.clock.now() + 5_000;
    await h.runs.chunk(opened.runId, 2, firstAt);
    await h.runs.chunk(opened.runId, 2, firstAt + 60_000);

    const record = await h.runs.forReplay(opened.runId);
    expect(record?.keyRequests.get(2)).toBe(firstAt);
  });

  it("answers nothing for a run that does not exist, or an index that is not one", async () => {
    const opened = await open();
    expect(await h.runs.chunk("no-such-run", 0, h.clock.now())).toBeNull();
    expect(await h.runs.chunk(opened.runId, -1, h.clock.now())).toBeNull();
    expect(await h.runs.chunk(opened.runId, 1.5, h.clock.now())).toBeNull();
  });

  it("stops at the summit", async () => {
    const small = harness(300);
    const opened = await small.runs.open("10.0.0.1", small.clock.now());
    const summitChunk = small.runs.columnOf(
      (await small.runs.forReplay(opened.runId)) as NonNullable<
        Awaited<ReturnType<typeof small.runs.forReplay>>
      >,
    ).summitChunk;

    expect(await small.runs.chunk(opened.runId, summitChunk, small.clock.now())).not.toBeNull();
    expect(await small.runs.chunk(opened.runId, summitChunk + 1, small.clock.now())).toBeNull();
  });
});

describe("a run is one climb", () => {
  it("remembers that it was submitted", async () => {
    const opened = await open();
    h.runs.markSubmitted(opened.runId, h.clock.now() + 1000);
    const record = await h.runs.forReplay(opened.runId);
    expect(record?.submittedAt).toBe(h.clock.now() + 1000);
  });

  it("knows nothing about a run id it never issued", async () => {
    expect(await h.runs.forReplay("made-up")).toBeNull();
  });
});

describe("opens per address", () => {
  it("counts them from a given instant, per address", async () => {
    const since = h.clock.now();
    await open("10.0.0.1");
    h.clock.advance(1000);
    await open("10.0.0.1");
    await open("10.0.0.2");

    expect(h.runs.opensSince("10.0.0.1", since)).toEqual({ count: 2, lastAt: h.clock.now() });
    expect(h.runs.opensSince("10.0.0.2", since).count).toBe(1);
    expect(h.runs.opensSince("10.0.0.1", h.clock.now() + 1).count).toBe(0);
  });
});
