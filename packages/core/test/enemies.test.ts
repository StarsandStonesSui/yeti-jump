/**
 * Enemies (amendment 4.6, Phase 3A).
 *
 * Placement, each enemy's state at known frames, and contact - including the
 * two things contact has to get right: it cannot be jumped through, and it
 * works across the seam of the cylinder.
 */
import { describe, expect, it } from "vitest";
import { ROWS_PER_CHUNK, STREAM_ENEMIES } from "../src/chunks.js";
import { Column, PlatformType, type Row } from "../src/column.js";
import { enemyBody, robotGlove, squidTentacle, touches } from "../src/contact.js";
import {
  MAX_VX_FX,
  MAX_VY_DOWN_FX,
  PLATFORM_W,
  PLAYER_HALF_H,
  PLAYER_HALF_H_FX,
  PLAYER_HALF_W,
  SPRING_VY_FX,
  WORLD_W,
} from "../src/constants.js";
import {
  ENEMY_BODIES,
  ENEMY_HALF,
  EnemyType,
  ROBOT_CYCLE,
  ROBOT_EXTEND,
  ROBOT_HOLD,
  ROBOT_REACH,
  ROBOT_RETRACT,
  ROBOT_WINDUP,
  RobotPhase,
  SQUID_CYCLE,
  SQUID_OUT,
  SQUID_REACH,
  SQUID_STRIDE,
  bodyOf,
  enemyLeft,
  enemyTop,
  robotLive,
  robotPhase,
  robotReach,
  squidPhase,
  squidReach,
} from "../src/enemies.js";
import { SCALE, toFx } from "../src/fixed.js";
import { type SimState, createState, step } from "../src/sim.js";
import { runTape } from "../src/runner.js";
import { autoTape } from "./autopilot.js";
import { seedOf } from "./helpers.js";
import { TEST_BANDS_DENSE, testSource } from "./source.js";

const COLUMNS = 200;
const ROWS = 400;

const everyRow = (count = COLUMNS, rows = ROWS, dense = false): { column: Column; row: Row }[] => {
  const out: { column: Column; row: Row }[] = [];
  for (let i = 0; i < count; i += 1) {
    const seed = seedOf(`enemy-${dense ? "dense-" : ""}${i}`);
    const column = new Column(testSource(seed, dense ? { bands: TEST_BANDS_DENSE } : {}));
    for (let index = 0; index < rows; index += 1) {
      if (!column.ensureRow(index) || index > column.topIndex) break;
      out.push({ column, row: column.rowAt(index) });
    }
  }
  return out;
};

describe("where enemies stand", () => {
  const rows = everyRow();

  it("only ever on a static platform, and never in the opening rows", () => {
    for (const { row } of rows) {
      if (row.enemy === null) continue;
      expect(row.type, `row ${row.index}`).toBe(PlatformType.STATIC);
      expect(row.index, "rows 0-5 are a clean start").toBeGreaterThan(5);
    }
  });

  it("starts gently and gets busier the higher it goes", () => {
    const perBand = new Map<number, { rows: number; enemies: number }>();
    for (const { row } of rows) {
      if (row.type !== PlatformType.STATIC || row.index <= 5) continue;
      const band = Math.max(0, Math.floor(-row.y / 5000));
      const tally = perBand.get(band) ?? { rows: 0, enemies: 0 };
      tally.rows += 1;
      if (row.enemy !== null) tally.enemies += 1;
      perBand.set(band, tally);
    }

    const rate = (band: number): number => {
      const tally = perBand.get(band);
      return tally && tally.rows > 0 ? tally.enemies / tally.rows : 0;
    };

    // Band 1 teaches: about one row in seventy, so a climber meets perhaps one
    // Pug in the whole band, while nothing else is going wrong yet.
    expect(rate(0)).toBeGreaterThan(0.005);
    expect(rate(0)).toBeLessThan(0.035);
    // And it only ever gets busier.
    expect(rate(1)).toBeGreaterThan(rate(0));
    expect(rate(2)).toBeGreaterThan(rate(1));
    expect(rate(4)).toBeGreaterThan(rate(2));
  });

  it("introduces each type a band or two after the last", () => {
    // Far enough up to reach the summit, so every band gets a say. Fewer
    // columns, because this one reads the whole climb rather than the start.
    const tall = everyRow(60, 800);
    const firstBand = new Map<EnemyType, number>();
    for (const { row } of tall) {
      if (row.enemy === null) continue;
      const band = Math.max(0, Math.floor(-row.y / 5000));
      const seen = firstBand.get(row.enemy.type);
      if (seen === undefined || band < seen) firstBand.set(row.enemy.type, band);
    }
    // The Pug is the one a climber meets first, in the band that teaches.
    expect(firstBand.get(EnemyType.PUG)).toBe(0);
    expect(firstBand.get(EnemyType.SQUID)).toBe(3);
    expect(firstBand.get(EnemyType.ROBOT)).toBe(4);
    expect(firstBand.get(EnemyType.PUG_HELMET)).toBe(6);
  });

  it("leaves a landable half at least one player wide on every row it is on", () => {
    let checked = 0;
    for (const { row } of rows) {
      if (row.enemy === null) continue;
      checked += 1;
      const body = enemyBody(row);
      expect(body).not.toBeNull();
      const left = (body as NonNullable<typeof body>).left;
      const right = left + (body as NonNullable<typeof body>).width;

      // v1.4's anchoring (decision D): the inner edge is **on** the
      // platform's centre line, and the body overhangs the outer end. No
      // body fits inside a half any more - they are all half again as big -
      // so what is checked is that none of them crosses the line.
      const centre = row.x + ENEMY_HALF;
      if (row.enemy.side === 0) {
        expect(right, `row ${row.index} inner edge`).toBe(centre);
        expect(left, `row ${row.index} overhangs outwards`).toBeLessThanOrEqual(row.x);
      } else {
        expect(left, `row ${row.index} inner edge`).toBe(centre);
        expect(right, `row ${row.index} overhangs outwards`).toBeGreaterThanOrEqual(
          row.x + PLATFORM_W,
        );
      }

      // So the other half is clear, and it is wider than the player.
      expect(ENEMY_HALF).toBeGreaterThanOrEqual(PLAYER_HALF_W * 2);
    }
    expect(checked, "no enemies found at all").toBeGreaterThan(100);
  });

  it("takes exactly three draws a row from the enemy stream, enemy or not", () => {
    const column = new Column(testSource(seedOf("enemy-alignment"), { bands: TEST_BANDS_DENSE }));
    column.ensureRow(ROWS_PER_CHUNK - 1);
    expect(column.streamDraws(STREAM_ENEMIES)).toBe(3 * ROWS_PER_CHUNK);
  });

  it("is the same column twice", () => {
    const seed = seedOf("enemy-repeatable");
    const a = new Column(testSource(seed, { bands: TEST_BANDS_DENSE }));
    const b = new Column(testSource(seed, { bands: TEST_BANDS_DENSE }));
    a.ensureRow(200);
    b.ensureRow(200);
    for (let index = 0; index <= 200 && index <= a.topIndex; index += 1) {
      expect(a.rowAt(index).enemy, `row ${index}`).toEqual(b.rowAt(index).enemy);
    }
  });
});

describe("the Robot", () => {
  it("runs wind-up, extension, hold, retract and cooldown in that order", () => {
    expect(robotPhase(-1)).toBe(RobotPhase.IDLE);
    expect(robotPhase(0)).toBe(RobotPhase.WINDUP);
    expect(robotPhase(ROBOT_WINDUP - 1)).toBe(RobotPhase.WINDUP);
    expect(robotPhase(ROBOT_WINDUP)).toBe(RobotPhase.EXTEND);
    expect(robotPhase(ROBOT_WINDUP + ROBOT_EXTEND - 1)).toBe(RobotPhase.EXTEND);
    expect(robotPhase(ROBOT_WINDUP + ROBOT_EXTEND)).toBe(RobotPhase.HOLD);
    expect(robotPhase(ROBOT_WINDUP + ROBOT_EXTEND + ROBOT_HOLD - 1)).toBe(RobotPhase.HOLD);
    expect(robotPhase(ROBOT_WINDUP + ROBOT_EXTEND + ROBOT_HOLD)).toBe(RobotPhase.RETRACT);
    expect(robotPhase(ROBOT_WINDUP + ROBOT_EXTEND + ROBOT_HOLD + ROBOT_RETRACT)).toBe(
      RobotPhase.COOLDOWN,
    );
    expect(robotPhase(ROBOT_CYCLE - 1)).toBe(RobotPhase.COOLDOWN);
    expect(robotPhase(ROBOT_CYCLE)).toBe(RobotPhase.IDLE);
  });

  it("is live only while the punch is going out or held out", () => {
    const live: number[] = [];
    for (let age = 0; age < ROBOT_CYCLE; age += 1) if (robotLive(age)) live.push(age);
    expect(live[0]).toBe(ROBOT_WINDUP);
    expect(live).toHaveLength(ROBOT_EXTEND + ROBOT_HOLD);
    // Eighteen frames of warning before anything can hurt, which is the point
    // of the wind-up: 0.3 s is readable at terminal fall speed.
    expect(ROBOT_WINDUP).toBe(18);
  });

  it("reaches out and draws back, never past its reach", () => {
    expect(robotReach(0)).toBe(0);
    expect(robotReach(ROBOT_WINDUP - 1)).toBe(0);
    expect(robotReach(ROBOT_WINDUP + ROBOT_EXTEND - 1)).toBe(ROBOT_REACH);
    expect(robotReach(ROBOT_WINDUP + ROBOT_EXTEND)).toBe(ROBOT_REACH);
    expect(robotReach(ROBOT_CYCLE - 1)).toBe(0);

    let previous = -1;
    for (let age = ROBOT_WINDUP; age < ROBOT_WINDUP + ROBOT_EXTEND; age += 1) {
      const reach = robotReach(age);
      expect(reach, `age ${age}`).toBeGreaterThan(previous);
      expect(reach).toBeLessThanOrEqual(ROBOT_REACH);
      previous = reach;
    }
  });
});

describe("the Squid", () => {
  it("is out for sixty frames of every three hundred and sixty", () => {
    let out = 0;
    for (let frame = 0; frame < SQUID_CYCLE; frame += 1) {
      if (squidReach(0, frame) > 0) out += 1;
    }
    expect(SQUID_CYCLE).toBe(360);
    expect(SQUID_OUT).toBe(60);
    expect(out).toBe(SQUID_OUT);
  });

  it("reaches one platform width at full stretch", () => {
    const peak = Math.max(...Array.from({ length: SQUID_CYCLE }, (_, f) => squidReach(0, f)));
    expect(peak).toBe(SQUID_REACH);
    expect(SQUID_REACH).toBe(PLATFORM_W);
  });

  it("puts neighbouring squids out of step, by a stride coprime with the cycle", () => {
    expect(SQUID_STRIDE).toBe(53);
    expect(SQUID_CYCLE % SQUID_STRIDE).not.toBe(0);
    // Twenty rows, twenty different phases at the same frame.
    const phases = new Set(Array.from({ length: 20 }, (_, row) => squidPhase(row, 0)));
    expect(phases.size).toBe(20);
  });

  it("has a phase that depends only on the row and the frame", () => {
    for (const row of [0, 1, 7, 113]) {
      for (const frame of [0, 59, 60, 359, 360, 1000]) {
        expect(squidPhase(row, frame)).toBe((frame + row * SQUID_STRIDE) % SQUID_CYCLE);
      }
    }
  });
});

describe("the Pugs", () => {
  it("stand still and differ only in how much they can take", () => {
    expect(bodyOf(EnemyType.PUG).hitPoints).toBe(5);
    expect(bodyOf(EnemyType.PUG_HELMET).hitPoints).toBe(8);
    expect(bodyOf(EnemyType.SQUID).hitPoints).toBe(2);
    expect(bodyOf(EnemyType.ROBOT).hitPoints).toBe(3);

    // Nothing a Pug does depends on the frame.
    const row = { index: 9, x: 40, y: -800, enemy: { type: EnemyType.PUG, side: 0 } } as Row;
    expect(squidTentacle(row, 0)).toBeNull();
    expect(squidTentacle(row, 180)).toBeNull();
    expect(robotGlove(row, 20, 1)).toBeNull();
  });

  it("is half again the size it was in Phase 3A, art and body together", () => {
    // Decision D, as the numbers the owner gave. They are in this file
    // because a body that quietly went back to 3A's size would pass every
    // other test here: nothing else states an absolute width.
    expect(ENEMY_BODIES.map((body) => [body.width, body.height])).toEqual([
      [39, 33], // Pug, from 26x22
      [42, 39], // Squid, from 28x26
      [42, 45], // Robot, from 28x30
      [39, 39], // Pug with Helmet, from 26x26
    ]);
    // And none of them fits inside a half any more, which is the whole
    // reason `enemyLeft` anchors rather than centres.
    for (const body of ENEMY_BODIES) expect(body.width).toBeGreaterThan(ENEMY_HALF);
  });

  it("anchors every body on the centre line and leaves the other half clear", () => {
    // The guarantee that replaces "fits inside its half": whatever the
    // figure, the free half is exactly 31 px, so a 28 px climber can always
    // land on it without touching the enemy (4.6).
    for (const type of [EnemyType.PUG, EnemyType.SQUID, EnemyType.ROBOT, EnemyType.PUG_HELMET]) {
      const body = bodyOf(type);
      const x = 100;
      const onLeft = enemyLeft(x, type, 0);
      expect(onLeft + body.width, `${type} on the left`).toBe(x + ENEMY_HALF);
      const onRight = enemyLeft(x, type, 1);
      expect(onRight, `${type} on the right`).toBe(x + ENEMY_HALF);
      // The landable room either way: from the centre line to the far end,
      // and a player may overhang the end as well.
      expect(x + PLATFORM_W - (x + ENEMY_HALF)).toBeGreaterThanOrEqual(PLAYER_HALF_W * 2 - 3);
    }
  });
});

/** A state parked at a chosen position, for contact tests. */
const parked = (x: number, y: number): SimState =>
  ({
    frame: 0,
    x: toFx(x),
    origin: 0,
    y: toFx(y),
    vx: 0,
    vy: 0,
    cameraY: 0,
    minY: 0,
    outcome: "climbing",
    nextRow: 0,
  }) as SimState;

const rowWith = (type: EnemyType, side: 0 | 1, x = 100, y = -500): Row =>
  ({
    index: 10,
    x,
    y,
    width: PLATFORM_W,
    type: PlatformType.STATIC,
    spring: false,
    movePeriod: 0,
    moveRange: 0,
    enemy: { type, side },
  }) as Row;

describe("contact", () => {
  it("cannot be jumped through, at any sub-pixel offset across one full pixel", () => {
    // The shape of the tunnelling test: the fastest the player ever moves is
    // a spring, 19 px a frame, against the shortest enemy, 22 px. The box is
    // 36 px tall, so the boxes before and after a frame always overlap and
    // the pair of them covers the whole step.
    const row = rowWith(EnemyType.PUG, 0);
    const body = enemyBody(row) as NonNullable<ReturnType<typeof enemyBody>>;
    const centreX = body.left + (body.width >> 1);

    const step = Math.abs(SPRING_VY_FX);
    expect(step).toBeLessThan(PLAYER_HALF_H * 2 * SCALE);
    expect(MAX_VY_DOWN_FX).toBeLessThan(PLAYER_HALF_H * 2 * SCALE);
    expect(MAX_VX_FX).toBeLessThan(PLAYER_HALF_W * 2 * SCALE);

    for (let offset = 0; offset < SCALE; offset += 1) {
      // Start below the enemy and spring up past it in one frame.
      const below = (body.top + body.height + PLAYER_HALF_H) * SCALE + offset;
      const above = below - step;
      const state = parked(centreX, 0);
      state.y = above;
      const hitAfter = touches(
        state,
        state.x,
        state.y - PLAYER_HALF_H_FX,
        state.y + PLAYER_HALF_H_FX,
        body,
      );
      const hitBefore = touches(
        state,
        state.x,
        below - PLAYER_HALF_H_FX,
        below + PLAYER_HALF_H_FX,
        body,
      );
      expect(hitBefore || hitAfter, `offset ${offset}`).toBe(true);
    }
  });

  it("reaches across the seam of the world", () => {
    // An enemy whose body runs off the right edge has to hit a player at x 2.
    const row = rowWith(EnemyType.PUG, 0, WORLD_W - 10);
    const body = enemyBody(row) as NonNullable<ReturnType<typeof enemyBody>>;
    expect(body.left + body.width).toBeGreaterThan(WORLD_W);

    const state = parked(2, body.top + 4);
    expect(
      touches(state, state.x, state.y - PLAYER_HALF_H_FX, state.y + PLAYER_HALF_H_FX, body),
    ).toBe(true);

    // And a player on the far side of the world is untouched.
    const away = parked(WORLD_W / 2, body.top + 4);
    expect(
      touches(away, away.x, away.y - PLAYER_HALF_H_FX, away.y + PLAYER_HALF_H_FX, body),
    ).toBe(false);
  });

  it("includes the squid's tentacle only while it is out", () => {
    const row = rowWith(EnemyType.SQUID, 0);
    const body = enemyBody(row) as NonNullable<ReturnType<typeof enemyBody>>;

    const outFrame = (SQUID_CYCLE - (row.index * SQUID_STRIDE) % SQUID_CYCLE + 30) % SQUID_CYCLE;
    expect(squidPhase(row.index, outFrame)).toBe(30);
    const tentacle = squidTentacle(row, outFrame);
    expect(tentacle).not.toBeNull();
    expect((tentacle as NonNullable<typeof tentacle>).width).toBe(SQUID_REACH);
    // It reaches away from the edge the squid sits on, across the free half.
    expect((tentacle as NonNullable<typeof tentacle>).left).toBe(body.left + body.width);

    const inFrame = (outFrame + SQUID_OUT + 10) % SQUID_CYCLE;
    expect(squidTentacle(row, inFrame)).toBeNull();
  });

  it("includes the robot's glove only while the punch is live", () => {
    const row = rowWith(EnemyType.ROBOT, 1);
    expect(robotGlove(row, 0, 1)).toBeNull(); // winding up
    expect(robotGlove(row, ROBOT_WINDUP, 1)).not.toBeNull();
    expect(robotGlove(row, ROBOT_WINDUP + ROBOT_EXTEND + ROBOT_HOLD, 1)).toBeNull(); // retracting
    expect(robotGlove(row, ROBOT_CYCLE, 1)).toBeNull();

    const body = enemyBody(row) as NonNullable<ReturnType<typeof enemyBody>>;
    const right = robotGlove(row, ROBOT_WINDUP + ROBOT_EXTEND, 1);
    expect((right as NonNullable<typeof right>).left).toBe(body.left + body.width);
    const left = robotGlove(row, ROBOT_WINDUP + ROBOT_EXTEND, -1);
    expect((left as NonNullable<typeof left>).left).toBe(body.left - ROBOT_REACH);
  });

  it("sits an enemy on top of its row, not inside it", () => {
    for (const type of [EnemyType.PUG, EnemyType.SQUID, EnemyType.ROBOT, EnemyType.PUG_HELMET]) {
      const row = rowWith(type, 0);
      expect(enemyTop(row.y, type) + bodyOf(type).height).toBe(row.y);
      // Side 0 now overhangs the left end rather than starting at it
      // (decision D), so what is still true is that its inner edge is the
      // centre line - checked above - and that it is not off in space.
      expect(enemyLeft(row.x, type, 0)).toBeGreaterThan(row.x - PLATFORM_W);
    }
  });
});

describe("a run that meets an enemy", () => {
  it("ends, and says it was struck rather than that it fell", () => {
    // The autopilot aims at the middle of a platform, and an enemy on one
    // half reaches into the middle, so a climber who plays well still has to
    // steer around them. On the dense table most climbs end this way.
    let struck = 0;
    let stopped = 0;
    for (let i = 0; i < 12; i += 1) {
      const seed = seedOf(`enemy-run-${i}`);
      const source = testSource(seed, { bands: TEST_BANDS_DENSE });
      const result = runTape(source, autoTape(source, 4000));
      if (result.outcome === "struck") struck += 1;
      if (result.outcome !== "climbing") stopped += 1;
    }
    expect(struck, "a climb through enemies should meet one").toBeGreaterThan(5);
    // One climb in twelve is still going when the tape runs out.
    expect(stopped).toBeGreaterThanOrEqual(11);
  });

  it("leaves the player where they were struck, not moving sideways", () => {
    const seed = seedOf("enemy-run-0");
    const column = new Column(testSource(seed, { bands: TEST_BANDS_DENSE }));
    const state = createState(column);
    const steer = autoTape(testSource(seed, { bands: TEST_BANDS_DENSE }), 4000);
    for (let frame = 0; frame < steer.length && state.outcome === "climbing"; frame += 1) {
      if (!step(state, steer[frame] as number, 0, column)) break;
    }
    expect(state.outcome).toBe("struck");
    expect(state.vx).toBe(0);
  });
});
