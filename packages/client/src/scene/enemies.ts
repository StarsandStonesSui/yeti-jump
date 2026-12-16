/**
 * Drawing enemies (Phase 3A).
 *
 * Display only, like everything else under `scene/`. It reads the row, the
 * frame and - for a robot - when it armed, and draws. Nothing here writes a
 * simulation field, and the boxes it draws come from the same functions
 * `contact.ts` uses, so what is seen is what can hit you.
 *
 * No enemy art exists yet, so every enemy is drawn procedurally until its
 * frames arrive, which is the art-optional rule bands and platforms already
 * follow. A placeholder has to read as danger at phone size, so each is a
 * dark silhouette with one bold red accent and nothing else competing.
 */
import {
  type Column,
  EnemyType,
  type Row,
  ROBOT_WINDUP,
  RobotPhase,
  SQUID_REACH,
  bodyOf,
  enemyBody,
  robotGloveShown,
  robotPhase,
  squidDirection,
  squidReach,
  squidTentacle,
} from "@cosmic-jump/core";
import { PALETTE } from "../theme.js";
import { type FrameCache, drawFrame } from "./frames.js";

/** The one colour every enemy shares, so danger reads before shape does. */
export const DANGER = "#E03E2F";
const SHELL = "#17131A";
const SHELL_LIGHT = "#2C2634";
const EYE = "#F2E9DE";

export interface EnemyFrames {
  readonly scale: number;
  readonly enemies: readonly { readonly id: string; readonly frames: Readonly<Record<string, string>> }[];
}

/**
 * The folder each enemy's art lives in, indexed by type.
 *
 * A table rather than a name derived from the enum, because the enum is a
 * simulation fact and the folder is an art fact: `PUG_HELMET` is
 * `pug_helmet` today and nothing stops the artist's folder being renamed.
 */
export const ENEMY_ART_ID: readonly string[] = ["pug", "squid", "robot", "pug_helmet"];

/**
 * The frame a **hurt or defeated** enemy shows, which the live-state chooser
 * below does not cover.
 *
 * Every enemy has `hit`; the two Pugs call their last frame `defeated` and
 * the Robot and Squid call theirs `destroyed`, which is the artist's naming
 * and not worth normalising away - it is one lookup either way.
 */
export const defeatFrameFor = (type: EnemyType): string =>
  type === EnemyType.PUG || type === EnemyType.PUG_HELMET ? "defeated" : "destroyed";

/** Which drawn frame an enemy is showing, from its state. */
export const frameNameFor = (
  type: EnemyType,
  phase: RobotPhase,
  tentacleOut: boolean,
  options: { reaching?: boolean; hurt?: boolean } = {},
): string => {
  // Hurt beats everything: a hit is the one thing the player has to see, and
  // an enemy that kept its idle frame through a volley would read as immune.
  if (options.hurt === true) return "hit";

  if (type === EnemyType.ROBOT) {
    // `windup` for the whole punch, not just the wind-up. See DECISIONS.md,
    // "The Robot's arm, and the rule the Squid already followed".
    //
    // **A body frame never draws anything outside the body box**, because the
    // body box is the part of the enemy that can hit you; everything beyond
    // it is the reach, and the reach is its own frame drawn along its own
    // hazard box. `windup` holds the fist cocked at the body's edge, which is
    // exactly the stub the Squid's `extended` provides for its tentacle.
    //
    // `punch` draws the arm already thrown, inside the 42x45 body box, and so
    // cannot be used for a glove that reaches 28 px beyond it: it would be a
    // second arm, drawn where nothing can hit, beside the one that can. That
    // is the bug this replaced. If `punch` is ever redrawn to stay inside the
    // box, this returns it again for EXTEND, HOLD and RETRACT and nothing
    // else changes.
    if (phase !== RobotPhase.IDLE && phase !== RobotPhase.COOLDOWN) return "windup";
    return "idle";
  }
  if (type === EnemyType.SQUID) {
    // Three frames, not two: the tentacle going out and coming back is
    // `reach`, and `extended` is the hold at full stretch. The simulation
    // already distinguishes them - `squidReach` ramps over SQUID_RAMP frames
    // either side - so the art can too.
    if (options.reaching === true) return "reach";
    return tentacleOut ? "extended" : "idle";
  }
  // Both Pugs stand still, so their second frame is idle business: a yawn,
  // on a slow cycle keyed to the row so neighbours are not in lockstep.
  if (options.reaching === true) return "yawn";
  return "idle";
};

/**
 * Whether a Pug is mid-yawn, from the row and the frame alone.
 *
 * Pure of the simulation, like everything else here: a yawn is 40 frames in
 * every 360, offset by the row so two Pugs on screen are never in step. The
 * stride is the Squid's, for the same reason it was chosen there - coprime
 * with the cycle, and different from the platforms' own.
 */
export const pugYawning = (rowIndex: number, frame: number): boolean => {
  const phase = (frame + rowIndex * 53) % 360;
  return (phase < 0 ? phase + 360 : phase) < 40;
};

const rounded = (
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): void => {
  const r = Math.min(radius, width / 2, height / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + width, y, x + width, y + height, r);
  ctx.arcTo(x + width, y + height, x, y + height, r);
  ctx.arcTo(x, y + height, x, y, r);
  ctx.arcTo(x, y, x + width, y, r);
  ctx.closePath();
  ctx.fill();
};

/**
 * One enemy's body, drawn procedurally. Each is a dark silhouette with one
 * red mark: the robot's visor, the squid's eye, the pug's collar. At 26 px
 * across on a phone that red is the only thing that has to carry, and it is
 * the same red on all of them so it reads as "this hurts" rather than as four
 * separate things to learn.
 */
export const drawEnemyBody = (
  ctx: CanvasRenderingContext2D,
  type: EnemyType,
  x: number,
  y: number,
  width: number,
  height: number,
  winding: boolean,
): void => {
  // Ears and antennae before the body, so the body covers their roots.
  if (type === EnemyType.PUG || type === EnemyType.PUG_HELMET) {
    ctx.fillStyle = SHELL;
    const ear = Math.max(3, width * 0.22);
    rounded(ctx, x + 1, y - ear * 0.6, ear, ear, ear / 2);
    rounded(ctx, x + width - ear - 1, y - ear * 0.6, ear, ear, ear / 2);
  }
  if (type === EnemyType.ROBOT) {
    ctx.fillStyle = SHELL_LIGHT;
    ctx.fillRect(x + width / 2 - 1, y - 4, 2, 5);
    ctx.fillStyle = DANGER;
    ctx.fillRect(x + width / 2 - 2, y - 6, 4, 3);
  }

  ctx.fillStyle = SHELL;
  rounded(ctx, x, y, width, height, type === EnemyType.SQUID ? width / 2 : 4);

  if (type === EnemyType.ROBOT) {
    // A visor across the head, which flares while the punch winds up.
    ctx.fillStyle = SHELL_LIGHT;
    ctx.fillRect(x + 2, y + height * 0.42, width - 4, height * 0.2);
    ctx.fillStyle = DANGER;
    const visor = winding ? height * 0.2 : height * 0.12;
    ctx.fillRect(x + 4, y + height * 0.2, width - 8, visor);
    return;
  }

  if (type === EnemyType.SQUID) {
    // A round head with a single red eye, and three legs under it.
    ctx.fillStyle = DANGER;
    ctx.beginPath();
    ctx.arc(x + width / 2, y + height * 0.38, Math.max(2, width * 0.16), 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = SHELL;
    for (let leg = 0; leg < 3; leg += 1) {
      ctx.fillRect(x + 3 + leg * ((width - 6) / 3), y + height * 0.72, Math.max(2, width / 7), height * 0.28);
    }
    return;
  }

  // Both pugs: a blunt body with a red collar, and a bolt across the helmet.
  // Wider than it is tall, with ears, so it is not the robot at a glance.
  ctx.fillStyle = DANGER;
  ctx.fillRect(x, y + height * 0.56, width, Math.max(2, height * 0.18));
  ctx.fillStyle = EYE;
  ctx.fillRect(x + width * 0.22, y + height * 0.3, Math.max(1, width * 0.1), Math.max(1, height * 0.1));
  ctx.fillRect(x + width * 0.66, y + height * 0.3, Math.max(1, width * 0.1), Math.max(1, height * 0.1));
  if (type === EnemyType.PUG_HELMET) {
    ctx.fillStyle = SHELL_LIGHT;
    ctx.fillRect(x - 1, y, width + 2, Math.max(2, height * 0.22));
    ctx.fillStyle = DANGER;
    ctx.fillRect(x + width / 2 - 1, y, 2, Math.max(2, height * 0.22));
  }
};

/**
 * Draws into a box, mirrored about that box's own centre line when `facing`
 * is -1. See DECISIONS.md, "The Robot's arm".
 *
 * **The box does not move.** `squidTentacle` and `robotGlove` already put a
 * leftward reach on the left of the body; mirroring the position as well
 * would put it back on the right. What is mirrored is the picture inside the
 * box, so a drawing made reaching right reads correctly reaching left.
 *
 * Enemy art is drawn facing right, like weapon and platform art, and for the
 * same reason: one drawing rather than two to keep in step. The Robot is the
 * one that needs it at run time - it punches towards the player, so the same
 * robot swings both ways within one climb - but the Squid needs it too, since
 * a squid on the right-hand half reaches left for its whole life.
 */
export const facingBox = (
  ctx: CanvasRenderingContext2D,
  left: number,
  width: number,
  facing: -1 | 1,
  draw: () => void,
): void => {
  if (facing === 1) {
    draw();
    return;
  }
  ctx.save();
  // x maps to (2 * left + width) - x, which fixes the box and flips what is
  // inside it: `left` lands on `left + width` and the far end lands on `left`.
  ctx.translate(left * 2 + width, 0);
  ctx.scale(-1, 1);
  draw();
  ctx.restore();
};

/** The squid's tentacle and the robot's glove, which are their own shapes. */
export const drawReach = (
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  live: boolean,
): void => {
  ctx.fillStyle = live ? DANGER : SHELL_LIGHT;
  rounded(ctx, x, y, Math.max(1, width), height, height / 2);
  if (live) {
    ctx.fillStyle = PALETTE.bit;
    ctx.fillRect(x + width - Math.min(3, width), y + height * 0.3, Math.min(3, width), height * 0.4);
  }
};

export interface EnemyDraw {
  readonly row: Row;
  readonly frame: number;
  readonly column: Column;
  readonly worldTop: number;
  /** Still art for a player who asked for it. */
  readonly reducedMotion?: boolean;
  /** Delivered art, or absent to draw the procedural placeholders. */
  readonly art?: FrameCache;
}

/**
 * How long an enemy's defeat is drawn before it stops being drawn at all
 * (Phase 3B). Render-only: the simulation stopped caring about the enemy on
 * the frame it was defeated, and a replay shows the same thing because the
 * frame of defeat is in the `Column` either way.
 */
export const DEFEAT_FRAMES = 18;

/**
 * Draws one row's enemy, if it has one, wrapped around the cylinder the same
 * way platforms are.
 */
export const drawRowEnemy = (
  ctx: CanvasRenderingContext2D,
  { row, frame, column, worldTop, reducedMotion = false, art }: EnemyDraw,
  worldWidth: number,
): void => {
  if (row.enemy === null) return;
  const body = enemyBody(row);
  if (body === null) return;

  // Defeated (Phase 3B). It plays its defeat for a few frames and is then
  // gone: the simulation already treats it as absent, so this is the only
  // place that knows it was ever there.
  const defeatedAt = column.enemyDefeated(row.index);
  if (defeatedAt !== undefined) {
    const since = frame - defeatedAt;
    if (since < 0 || since >= DEFEAT_FRAMES) return;
    drawDefeat(ctx, row, body, since, worldTop, worldWidth, reducedMotion, art);
    return;
  }

  // A living enemy that has taken damage is drawn progressively paler, and
  // flashes white on the frames just after a hit.
  //
  // Wear rather than a flash alone, because the Column records how much
  // damage an enemy has taken but not the frame it last took it - so a flash
  // on its own would need per-hit state the simulation has no use for. Wear
  // is also steadier to read: a Pug being whittled down by Ninja Stars shows
  // its progress continuously rather than in five moments nobody times.
  const hurt = enemyWear(column, row.index, bodyOf(row.enemy.type).hitPoints);

  const armed = row.enemy.type === EnemyType.ROBOT ? column.robotArmed(row.index) : undefined;
  const age = armed === undefined ? -1 : frame - armed.frame;
  const phase = robotPhase(age);
  const glove = armed === undefined ? null : robotGloveShown(row, age, armed.direction);
  const tentacle = squidTentacle(row, frame);

  // Which frame this enemy is showing, from its state alone - the same
  // decisions the placeholders already make, named so the art can follow them.
  const type = row.enemy.type;
  const artId = ENEMY_ART_ID[type] as string;
  const reach = squidReach(row.index, frame);
  const reaching =
    row.enemy.type === EnemyType.SQUID
      ? reach > 0 && reach < SQUID_REACH
      : pugYawning(row.index, frame);
  const bodyFrame = frameNameFor(row.enemy.type, phase, tentacle !== null, {
    reaching,
    hurt: hurt > 0,
  });

  // Which way this enemy is reaching, and so which way its art faces. A Squid
  // faces the way it sweeps for its whole life; a Robot faces the punch it is
  // in the middle of, and stands square the rest of the time. Pugs reach for
  // nothing and are never mirrored.
  const punching = phase !== RobotPhase.IDLE && phase !== RobotPhase.COOLDOWN;
  const facing: -1 | 1 =
    row.enemy.type === EnemyType.SQUID
      ? squidDirection(row.enemy.side)
      : armed !== undefined && punching
        ? armed.direction
        : 1;

  for (const offset of [-worldWidth, 0, worldWidth]) {
    const bodyX = body.left + offset;
    if (bodyX > worldWidth || bodyX + body.width < 0) {
      // The reach can still be on screen when the body is not.
      if (glove === null && tentacle === null) continue;
    }
    // Both reaches are drawn the same way: along the hazard box itself,
    // stretched to the current reach, so the drawn arm and the arm that can
    // hit are the same arm at every frame of the ramp. A reach sprite drawn
    // at its own length would be right only at full stretch.
    //
    // Under the body, so a fist that has not left the body yet is covered by
    // it rather than laid across it.
    if (glove !== null) {
      const left = glove.left + offset;
      const top = glove.top - worldTop;
      const fist = art?.frame(artId, "glove") ?? null;
      facingBox(ctx, left, glove.width, facing, () => {
        if (fist !== null) drawFrame(ctx, fist, left, top, glove.width, glove.height);
        else {
          drawReach(
            ctx,
            left,
            top,
            glove.width,
            glove.height,
            phase === RobotPhase.EXTEND || phase === RobotPhase.HOLD,
          );
        }
      });
    }
    if (tentacle !== null) {
      const left = tentacle.left + offset;
      const top = tentacle.top - worldTop;
      const arm = art?.frame(artId, "tentacle") ?? null;
      facingBox(ctx, left, tentacle.width, facing, () => {
        if (arm !== null) drawFrame(ctx, arm, left, top, tentacle.width, tentacle.height);
        else drawReach(ctx, left, top, tentacle.width, tentacle.height, true);
      });
    }
    // Delivered art if this exact frame has arrived, the placeholder if not.
    // The fallback is per frame rather than per enemy, so a Pug with only an
    // idle drawn shows its art standing still and its placeholder when hit.
    //
    // Either way it is drawn into `body`, which IS the collision box, so the
    // silhouette on screen is the thing that can kill you.
    const drawn = art?.frame(artId, bodyFrame) ?? null;
    facingBox(ctx, bodyX, body.width, facing, () => {
      if (drawn !== null) {
        drawFrame(ctx, drawn, bodyX, body.top - worldTop, body.width, body.height);
      } else {
        drawEnemyBody(
          ctx,
          type,
          bodyX,
          body.top - worldTop,
          body.width,
          body.height,
          age >= 0 && age < ROBOT_WINDUP,
        );
      }
    });

    // Damage over the top, so a hurt enemy reads at a glance without the
    // silhouette changing shape and becoming a different enemy.
    if (hurt > 0) {
      ctx.globalAlpha = hurt * 0.45;
      ctx.fillStyle = EYE;
      rounded(
        ctx,
        bodyX,
        body.top - worldTop,
        body.width,
        body.height,
        row.enemy.type === EnemyType.SQUID ? body.width / 2 : 4,
      );
      ctx.globalAlpha = 1;
    }
  }
};

/**
 * A defeated enemy: the silhouette falling away, with a ring of the shared
 * danger colour leaving it.
 *
 * Reduced motion holds it still and fades it instead, which is the same
 * information - something died here, just now - without the movement.
 */
const drawDefeat = (
  ctx: CanvasRenderingContext2D,
  row: Row,
  body: { left: number; top: number; width: number; height: number },
  since: number,
  worldTop: number,
  worldWidth: number,
  reducedMotion: boolean,
  art?: FrameCache,
): void => {
  if (row.enemy === null) return;
  const fade = 1 - since / DEFEAT_FRAMES;
  const drop = reducedMotion ? 0 : since * 1.4;
  const spread = reducedMotion ? 10 : 4 + since * 1.5;

  for (const offset of [-worldWidth, 0, worldWidth]) {
    const bodyX = body.left + offset;
    if (bodyX > worldWidth + spread || bodyX + body.width + spread < 0) continue;
    const top = body.top - worldTop + drop;

    ctx.globalAlpha = fade * 0.8;
    const gone = art?.frame(ENEMY_ART_ID[row.enemy.type] as string, defeatFrameFor(row.enemy.type)) ?? null;
    if (gone !== null) drawFrame(ctx, gone, bodyX, top, body.width, body.height);
    else drawEnemyBody(ctx, row.enemy.type, bodyX, top, body.width, body.height, false);

    ctx.globalAlpha = fade;
    ctx.strokeStyle = DANGER;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(bodyX + body.width / 2, body.top - worldTop + body.height / 2, spread, 0, Math.PI * 2);
    ctx.stroke();
    ctx.globalAlpha = 1;
  }
};

/** How battered a living enemy looks, 0 to 1, from the damage it has taken. */
export const enemyWear = (column: Column, index: number, hitPoints: number): number => {
  const taken = column.damageTaken(index);
  if (taken <= 0 || hitPoints <= 0) return 0;
  // Capped just below 1: a full-strength white wash would hide the shape
  // entirely, and an enemy at one hit point is still an enemy to read.
  return Math.min(0.85, taken / hitPoints);
};
