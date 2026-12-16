/**
 * Milestone 3's acceptance criteria, as tests.
 *
 * Everything here goes through the HTTP surface, because that is the path a
 * browser takes and the only one worth claiming anything about.
 */
import { Column, PlatformType, PowerUp } from "@cosmic-jump/core";
import type { ChunkKeys, OpenRunResponse, SubmitRunResponse } from "@cosmic-jump/shared";
import { describe, expect, it } from "vitest";
import { autoTape } from "../../core/test/helpers.js";
import { buildServer } from "../src/server.js";
import { MIN_SUBMISSION_GAP_MS } from "../src/service.js";
import {
  ARMOURY_BANDS,
  DENSE_BANDS,
  FIRE_BANDS,
  FetchedChunks,
  PLATFORM_BANDS,
  TEST_SUMMIT_METRES,
  enemyArrivals,
  harness,
  honestTape,
  playOverHttp,
} from "./helpers.js";

process.env.COSMIC_JUMP_LOG_LEVEL = "silent";

/** A run each, so the per-address rate limits are not what is under test. */
const addressFor = (index: number): string => `10.${1 + (index >> 16)}.${(index >> 8) & 255}.${index & 255}`;

describe("a hundred runs through the HTTP path", () => {
  it("replay with no score mismatch at all", async () => {
    const h = harness();
    const app = buildServer(h.service);

    const verdicts: SubmitRunResponse[] = [];
    for (let index = 0; index < 100; index += 1) {
      const ip = addressFor(index);
      const played = await playOverHttp(app, h, { ip, maxFrames: 2500 });
      h.clock.advance(MIN_SUBMISSION_GAP_MS);
      const response = await app.inject({
        method: "POST",
        url: `/v1/runs/${played.runId}/submit`,
        payload: { tape: played.tape, nickname: `Climber${index % 1000}` },
        remoteAddress: ip,
      });
      expect(response.statusCode, `run ${index}`).toBe(200);
      verdicts.push(response.json() as SubmitRunResponse);
    }

    const mismatches = verdicts.filter((verdict) => verdict.rejection === "SCORE_MISMATCH");
    expect(mismatches).toHaveLength(0);
    expect(verdicts.every((verdict) => verdict.accepted)).toBe(true);

    // The stored side agrees: a hundred accepted runs, every one signed.
    const stored = h.store.allRuns();
    expect(stored).toHaveLength(100);
    expect(stored.filter((run) => run.rejection !== null)).toHaveLength(0);
    expect(stored.every((run) => /^[0-9a-f]{128}$/.test(run.signature))).toBe(true);
    expect(stored.every((run) => /^[0-9a-f]{64}$/.test(run.seedHash))).toBe(true);

    // And they really were climbs, not a hundred instant deaths.
    const climbed = verdicts.filter((verdict) => verdict.metres > 50);
    expect(climbed.length).toBeGreaterThan(80);

    // Honest play is not flagged for pace.
    expect(verdicts.filter((verdict) => verdict.flags.includes("PACE_MISMATCH"))).toHaveLength(0);
  }, 120_000);
});

describe("a client that fetches the whole column up front", () => {
  it("is flagged PACE_MISMATCH, and still scored", async () => {
    const h = harness();
    const app = buildServer(h.service);

    const opened = (
      await app.inject({ method: "POST", url: "/v1/runs/open", payload: {} })
    ).json() as OpenRunResponse;

    // No climbing, no waiting: take every key the server will give out.
    //
    // **It will not give out many any more.** Phase 2 recorded this as a
    // known leak and 4.1.6 v1.2 closed it: an empty tape puts the player on
    // row 0, so the walk stops at the prefetch and the summit stays where it
    // was. This test used to prove the leak was at least flagged; it now
    // proves the leak is shut.
    const held = new FetchedChunks();
    for (const chunk of opened.chunks) held.add(chunk);
    let refused = 0;
    for (let index = opened.chunks.length; index < 400; index += 1) {
      const response = await app.inject({
        method: "POST",
        url: `/v1/runs/${opened.runId}/chunks/${index}`,
        payload: {},
      });
      if (response.statusCode !== 200) {
        refused += 1;
        break;
      }
      held.add(response.json() as ChunkKeys);
    }
    expect(refused, "walking the route without climbing is refused").toBe(1);
    expect(held.count, "and the whole column is not handed over").toBeLessThan(10);

    const steer = autoTape(held, 3000);
    h.clock.advance(MIN_SUBMISSION_GAP_MS);
    const verdict = (
      await app.inject({
        method: "POST",
        url: `/v1/runs/${opened.runId}/submit`,
        payload: { tape: honestTape(held, steer), nickname: "Greedy" },
      })
    ).json() as SubmitRunResponse;

    // Still scored, and the refusal is recorded with the run (4.1.6).
    expect(verdict.accepted).toBe(true);
    const stored = h.store.allRuns()[0];
    expect(stored?.signals.chunksRefused).toBeGreaterThan(0);
    expect(stored?.rejection).toBeNull();
  }, 60_000);
});

describe("a hundred runs with enemies in the column", () => {
  it("replay with no score mismatch at all, and some of them are struck", async () => {
    // The shipped table puts no enemy below a thousand metres and no test
    // climb reaches that, so this harness turns them on from the bottom.
    // Without it this test would pass whether contact replayed or not.
    const h = harness(TEST_SUMMIT_METRES, DENSE_BANDS);
    const app = buildServer(h.service);

    const verdicts: SubmitRunResponse[] = [];
    for (let index = 0; index < 100; index += 1) {
      const ip = addressFor(index);
      const played = await playOverHttp(app, h, { ip, maxFrames: 2500 });
      h.clock.advance(MIN_SUBMISSION_GAP_MS);
      const response = await app.inject({
        method: "POST",
        url: `/v1/runs/${played.runId}/submit`,
        payload: { tape: played.tape, nickname: `Climber${index % 1000}` },
        remoteAddress: ip,
      });
      expect(response.statusCode, `run ${index}`).toBe(200);
      verdicts.push(response.json() as SubmitRunResponse);
    }

    expect(verdicts.filter((verdict) => verdict.rejection === "SCORE_MISMATCH")).toHaveLength(0);
    expect(verdicts.every((verdict) => verdict.accepted)).toBe(true);

    // The runs really did meet enemies: the replay agreed about that too.
    const struck = verdicts.filter((verdict) => verdict.struck);
    expect(struck.length, "a column full of enemies should stop some climbs").toBeGreaterThan(20);

    const stored = h.store.allRuns();
    expect(stored).toHaveLength(100);
    expect(stored.filter((run) => run.struck).length).toBe(struck.length);
  }, 180_000);
});

describe("a hundred runs over the new platform types", () => {
  it("replay with no score mismatch at all, and some of them land on thorns", async () => {
    // Phase 3D milestone 3's acceptance criterion. Against a table that has
    // all three types from the bottom, because the shipped one puts the
    // first of them a thousand metres up and no test climb reaches it.
    //
    // What it is really asking is whether the verifier needs to know about
    // any of this. It does not: the route is unchanged, the band parameters
    // travel with the chunk as they always have, and the three new rates
    // ride along with them.
    const h = harness(TEST_SUMMIT_METRES, PLATFORM_BANDS);
    const app = buildServer(h.service);

    const verdicts: SubmitRunResponse[] = [];
    const seen = { angled: 0, thorny: 0, solid: 0 };
    for (let index = 0; index < 100; index += 1) {
      const ip = addressFor(index);
      const played = await playOverHttp(app, h, { ip, maxFrames: 2500 });

      // What the column this run was played on actually contained, built
      // from the very chunks the server handed over. Without it a hundred
      // runs could replay perfectly over a column with none of the three
      // types in it and this test would say nothing at all.
      const column = new Column(played.source);
      for (let row = 0; row <= 200 && column.ensureRow(row); row += 1) {
        if (row > column.topIndex) break;
        const { type, angled } = column.rowAt(row);
        if (angled !== 0) seen.angled += 1;
        if (type === PlatformType.THORNY) seen.thorny += 1;
        if (type === PlatformType.SOLID) seen.solid += 1;
      }

      h.clock.advance(MIN_SUBMISSION_GAP_MS);
      const response = await app.inject({
        method: "POST",
        url: `/v1/runs/${played.runId}/submit`,
        payload: { tape: played.tape, nickname: `Climber${index % 1000}` },
        remoteAddress: ip,
      });
      expect(response.statusCode, `run ${index}`).toBe(200);
      verdicts.push(response.json() as SubmitRunResponse);
    }

    expect(verdicts.filter((verdict) => verdict.rejection === "SCORE_MISMATCH")).toHaveLength(0);
    expect(verdicts.every((verdict) => verdict.accepted)).toBe(true);

    const stored = h.store.allRuns();
    expect(stored).toHaveLength(100);
    // No chunk was refused: the bound is the player's real height, and
    // nothing about the new types moves it.
    expect(stored.every((run) => (run.signals.chunksRefused ?? 0) === 0)).toBe(true);

    // And the columns really carried all three, in quantity: 185 angled,
    // 91 thorny and 29 solid over the hundred, with the thresholds set well
    // under those. Solid is the sparse one on purpose - a half-step is only
    // made solid when it is clear of the rung below (4.4.3), and a moving
    // rung sweeps 170 px of a 360 px world, so a table with band 10 mix
    // refuses about half of them.
    expect(seen.angled, "angled rungs").toBeGreaterThan(80);
    expect(seen.thorny, "thorny half-steps").toBeGreaterThan(40);
    expect(seen.solid, "solid half-steps").toBeGreaterThan(12);

    // A thorny landing, where one happened, is recorded as neither of the
    // other two endings. The autopilot climbs the rungs and mostly ignores
    // the half-steps, so this is a handful of runs rather than most of them
    // - which is itself worth knowing about thorny platforms.
    expect(stored.every((run) => !(run.thorny && (run.struck || run.summited)))).toBe(true);
  }, 180_000);
});

describe("a hundred runs with firing", () => {
  it("replay with no score mismatch at all, and the kills are recorded", async () => {
    // Milestone 3's acceptance criterion. Against the dense table, because the
    // shipped one puts nothing to shoot below a thousand metres - a hundred
    // runs that never met an enemy would replay perfectly and prove nothing
    // about replaying a shot.
    const h = harness(TEST_SUMMIT_METRES, DENSE_BANDS);
    const app = buildServer(h.service);

    const verdicts: SubmitRunResponse[] = [];
    for (let index = 0; index < 100; index += 1) {
      const ip = addressFor(index);
      // Every faction in turn - SEVEN since amendment 4 v1.9 added Milly, so
      // a Baguette tape goes through the HTTP path like every other weapon -
      // and three shapes of fire input: held down,
      // pressed in bursts, and never pressed at all. A hundred runs that all
      // held fire would miss a cooldown that only misbehaves from cold.
      const faction = 1 + (index % 7);
      const shape = index % 3;
      const played = await playOverHttp(app, h, {
        ip,
        maxFrames: 2500,
        factionId: faction,
        fire: (steer) => {
          const track = new Int8Array(steer.length);
          if (shape === 0) track.fill(1);
          else if (shape === 1) {
            for (let i = 0; i < track.length; i += 1) track[i] = Math.floor(i / 31) % 3 === 0 ? 1 : 0;
          }
          return track;
        },
      });
      h.clock.advance(MIN_SUBMISSION_GAP_MS);
      const response = await app.inject({
        method: "POST",
        url: `/v1/runs/${played.runId}/submit`,
        payload: {
          tape: played.tape,
          nickname: `Climber${index % 1000}`,
          characterId: "ninja_frog",
        },
        remoteAddress: ip,
      });
      expect(response.statusCode, `run ${index}`).toBe(200);
      verdicts.push(response.json() as SubmitRunResponse);
    }

    expect(verdicts.filter((verdict) => verdict.rejection === "SCORE_MISMATCH")).toHaveLength(0);
    expect(verdicts.every((verdict) => verdict.accepted)).toBe(true);

    const stored = h.store.allRuns();
    expect(stored).toHaveLength(100);

    // The runs really did fire, and the replay counted it. Two thirds of them
    // were given a fire track, so a figure far below that would mean the
    // stream was being dropped somewhere between the tape and the replay.
    const armed = stored.filter((run) => run.shotsFired > 0);
    expect(armed.length, "runs that fired at least one shot").toBeGreaterThan(50);

    // And some of them killed something, which is the part that could not
    // happen before this prompt.
    const kills = stored.reduce(
      (sum, run) => sum + run.defeated.reduce((a, b) => a + b, 0),
      0,
    );
    expect(kills, "a hundred armed climbs should defeat something").toBeGreaterThan(10);
    // Stored by type, four entries, none negative.
    for (const run of stored) {
      expect(run.defeated).toHaveLength(4);
      for (const count of run.defeated) expect(count).toBeGreaterThanOrEqual(0);
    }

    // The costume came through too, and every run is still signed.
    expect(stored.every((run) => run.characterId === "ninja_frog")).toBe(true);
    expect(stored.every((run) => /^[0-9a-f]{128}$/.test(run.signature))).toBe(true);
  }, 240_000);
});

describe("a bot that fires the instant each enemy appears", () => {
  it("is flagged FIRE_REACTION, and still scored", async () => {
    // Recorded, not enforced (spec 6.2), proved where it matters: through the
    // service, on a run that is accepted, ranked and signed while carrying the
    // flag. `signals.test.ts` covers what trips it and what does not.
    const h = harness(TEST_SUMMIT_METRES, FIRE_BANDS);
    const app = buildServer(h.service);

    const played = await playOverHttp(app, h, {
      maxFrames: 2500,
      factionId: 1,
      fire: (steer, source) => {
        // Hold fire - or the climber dies at the first squid - and release for
        // a single frame before each enemy arrives, so the next frame is a
        // press landing exactly as it comes into view.
        const track = new Int8Array(steer.length).fill(1);
        for (const frame of enemyArrivals(source, steer, 1)) {
          if (frame - 1 >= 0 && frame - 1 < track.length) track[frame - 1] = 0;
        }
        return track;
      },
    });

    h.clock.advance(MIN_SUBMISSION_GAP_MS);
    const verdict = (
      await app.inject({
        method: "POST",
        url: `/v1/runs/${played.runId}/submit`,
        payload: { tape: played.tape, nickname: "Scripted" },
      })
    ).json() as SubmitRunResponse;

    expect(verdict.flags).toContain("FIRE_REACTION");
    expect(verdict.accepted, "recorded, not enforced").toBe(true);

    const stored = h.store.allRuns()[0];
    expect(stored?.flags).toContain("FIRE_REACTION");
    expect(stored?.signals.fireReactions).toBeGreaterThanOrEqual(5);
    expect(stored?.rejection).toBeNull();
    expect(stored?.signature).toMatch(/^[0-9a-f]{128}$/);
  }, 60_000);
});

describe("a hundred runs with the power-up slots and the two new weapons", () => {
  it("replay with no score mismatch at all, and no chunk refused", async () => {
    // Phase 3E milestone 2's acceptance criterion, and the same question
    // 3D's asked: does the verifier need to know about any of this? It does
    // not. The route is unchanged, every pickup rate travels with the chunk
    // as it always has, and the two new kinds ride along in the same seven
    // cumulative weights the client is already handed.
    //
    // Against `ARMOURY_BANDS`, which carries pickups **and** enemies: the
    // Crossbow has to be picked up to replay a bolt, and the Tiny Witch
    // fires only while an enemy is in view (4.5.7), so a table with one and
    // not the other would replay a hundred runs and prove nothing about her.
    const h = harness(TEST_SUMMIT_METRES, ARMOURY_BANDS);
    const app = buildServer(h.service);

    const verdicts: SubmitRunResponse[] = [];
    // What the columns actually carried, built from the chunks the server
    // handed over - without it a hundred runs could replay perfectly over a
    // column with no Crossbow in it.
    const placed = new Array(8).fill(0) as number[];
    for (let index = 0; index < 100; index += 1) {
      const ip = addressFor(index);
      // Every faction in turn, Milly included (v1.9), and fire held for two
      // thirds of them, so the weapon a pickup displaced and the weapon it
      // did not are both replayed - and so a Monk holding a Crossbow is
      // among the hundred.
      const faction = 1 + (index % 7);
      const shape = index % 3;
      const played = await playOverHttp(app, h, {
        ip,
        maxFrames: 2500,
        factionId: faction,
        fire: (steer) => {
          const track = new Int8Array(steer.length);
          if (shape === 0) track.fill(1);
          else if (shape === 1) {
            for (let i = 0; i < track.length; i += 1) {
              track[i] = Math.floor(i / 29) % 3 === 0 ? 1 : 0;
            }
          }
          return track;
        },
      });

      const column = new Column(played.source);
      for (let row = 0; row <= 200 && column.ensureRow(row); row += 1) {
        if (row > column.topIndex) break;
        const { pickup } = column.rowAt(row);
        if (pickup !== PowerUp.NONE) placed[pickup] = (placed[pickup] as number) + 1;
      }

      h.clock.advance(MIN_SUBMISSION_GAP_MS);
      const response = await app.inject({
        method: "POST",
        url: `/v1/runs/${played.runId}/submit`,
        payload: { tape: played.tape, nickname: `Climber${index % 1000}` },
        remoteAddress: ip,
      });
      expect(response.statusCode, `run ${index}`).toBe(200);
      verdicts.push(response.json() as SubmitRunResponse);
    }

    expect(verdicts.filter((verdict) => verdict.rejection === "SCORE_MISMATCH")).toHaveLength(0);
    expect(verdicts.every((verdict) => verdict.accepted)).toBe(true);

    const stored = h.store.allRuns();
    expect(stored).toHaveLength(100);
    // No chunk refused: the bound is the player's real height, and nothing
    // about a slot or a weapon pickup moves it. A Rocket raises it, which is
    // 3C's own exemption and is exercised here too.
    expect(stored.every((run) => (run.signals.chunksRefused ?? 0) === 0)).toBe(true);
    expect(stored.every((run) => /^[0-9a-f]{128}$/.test(run.signature))).toBe(true);

    // The columns carried all seven kinds, in quantity, or the hundred runs
    // above tested the route and not the pickups.
    for (const [id, name] of [
      [PowerUp.SPRING_SHOES, "Spring Shoes"],
      [PowerUp.BUBBLE, "Bubbles"],
      [PowerUp.HALO, "Halos"],
      [PowerUp.RAY_GUN, "Ray Guns"],
      [PowerUp.ROCKET, "Rockets"],
      [PowerUp.CROSSBOW, "Crossbows"],
      [PowerUp.TINY_WITCH, "Tiny Witches"],
    ] as const) {
      expect(placed[id], `${name} placed`).toBeGreaterThan(20);
    }

    // And the runs took them. `pickupsTaken` is stored per run, so this is
    // the replay's own count rather than anything the client claimed.
    const taken = stored.reduce(
      (sum, run) => sum + run.pickedUp.reduce((a, b) => a + b, 0),
      0,
    );
    expect(taken, "a hundred climbs through a column of pickups").toBeGreaterThan(50);
  }, 240_000);
});

describe("the Milly faction through the HTTP path (v1.9)", () => {
  it("replays with no score mismatch, and the baguettes are counted", async () => {
    // 3I milestone 1's own acceptance criterion, stated on its own rather
    // than left to one index in seven of the hundred-run tests above: a tape
    // carrying faction 7 opens a run, walks the chunk route, submits, and is
    // replayed by the server from the tape alone.
    //
    // Against the dense table, because the shipped one puts nothing to shoot
    // below a thousand metres and a climb that met no enemy would prove the
    // route and nothing about the weapon.
    const h = harness(TEST_SUMMIT_METRES, DENSE_BANDS);
    const app = buildServer(h.service);

    const verdicts: SubmitRunResponse[] = [];
    for (let index = 0; index < 8; index += 1) {
      const ip = addressFor(index);
      const played = await playOverHttp(app, h, {
        ip,
        maxFrames: 2500,
        factionId: 7,
        fire: (steer) => new Int8Array(steer.length).fill(1),
      });
      h.clock.advance(MIN_SUBMISSION_GAP_MS);
      const response = await app.inject({
        method: "POST",
        url: `/v1/runs/${played.runId}/submit`,
        payload: { tape: played.tape, nickname: `Millhouse${index}`, characterId: "millhouse" },
        remoteAddress: ip,
      });
      expect(response.statusCode, `run ${index}`).toBe(200);
      verdicts.push(response.json() as SubmitRunResponse);
    }

    expect(verdicts.filter((v) => v.rejection === "SCORE_MISMATCH")).toHaveLength(0);
    expect(verdicts.every((v) => v.accepted)).toBe(true);

    const stored = h.store.allRuns();
    expect(stored).toHaveLength(8);
    expect(stored.every((run) => run.rejection === null)).toBe(true);
    expect(stored.every((run) => run.characterId === "millhouse")).toBe(true);
    // Baguettes really left the hand, and really hit something: without this,
    // eight honest climbs that never fired would pass the same assertions.
    const shots = stored.reduce((sum, run) => sum + run.shotsFired, 0);
    expect(shots, "baguettes thrown over eight climbs").toBeGreaterThan(0);
    const kills = stored.reduce(
      (sum, run) => sum + run.defeated.reduce((a, b) => a + b, 0),
      0,
    );
    expect(kills, "enemies defeated with a baguette").toBeGreaterThan(0);
  }, 120_000);
});
