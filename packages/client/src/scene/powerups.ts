/**
 * Drawing power-ups (amendment 4.5, Phase 3C milestone 4).
 *
 * Display only, like everything else under `scene/`. It reads the row, the
 * `SimState` and the render-only event memory below, and draws; nothing here
 * writes a simulation field.
 *
 * **Every box drawn is the box the simulation uses.** A pickup is drawn across
 * `PICKUP_W` by `PICKUP_H` at `pickupLeft`/`pickupTop`, which is the whole top
 * of its rung, because that is what collects it - amendment 4.5 asks for this
 * in so many words ("a rung carrying a pickup is lit across its whole top, not
 * only under the icon"), and an icon drawn alone would teach a 20 px target
 * where a 62 px one exists.
 *
 * **Art is optional frame by frame**, the same rule bands, platforms, enemies
 * and weapons follow. The Ray Gun is the one pickup whose frames live in the
 * **weapon** manifest rather than the power-up one, because it is the eighth
 * weapon as well as an ability (4.5.5); `frameOf` routes it there so no caller
 * has to remember.
 *
 * **Reduced motion** keeps every shape and drops only the movement: the glint
 * holds instead of cycling, the Rocket's flame holds one frame instead of three,
 * the Halo does not bob and the winged platform does not fly in - it is simply
 * there for its window. Nothing is removed, because a pickup a player cannot
 * see is a pickup they cannot take.
 */
import {
  BUBBLE_GRACE_FRAMES,
  type Column,
  PICKUP_H,
  PICKUP_W,
  PLAYER_HALF_H,
  PLAYER_HALF_W,
  PlatformType,
  PowerUp,
  type Row,
  type SimState,
  WORLD_W,
  isWeaponPickup,
  pickupDuration,
  pickupLeft,
  pickupTop,
  rocketing,
  springHeld,
} from "@cosmic-jump/core";
import { PALETTE, withAlpha } from "../theme.js";
import { type FrameCache, drawFrame } from "./frames.js";

/**
 * The art folder each pickup's frames live in, indexed by `PowerUp`.
 *
 * A table rather than a name derived from the enum, for the reason the enemies'
 * one gives: the enum is a simulation fact and the folder is an art fact.
 */
export const POWERUP_ART_ID: readonly string[] = [
  "",
  "spring_shoes",
  "bubble",
  "halo",
  "ray_gun",
  "rocket",
  "crossbow",
  "tiny_witch",
];

/**
 * One colour per pickup, for the placeholders and for the light on the rung.
 *
 * Each one is the colour its delivered art is drawn in, so a run with art
 * half-decoded does not change hue as frames arrive. They are deliberately far
 * apart in hue: at 20 px on a phone, which pickup a rung carries has to be
 * readable before the icon is.
 */
const TINT: readonly string[] = [
  PALETTE.cut,
  "#9BE564", // Spring Shoes: lime
  "#6FD6F2", // Bubble: cyan
  "#FFD15C", // Halo: gold, the Monk's own
  "#5CE8A0", // Ray Gun: green, the ring's colour (decision G)
  "#FF8A4C", // Rocket: flame orange
  "#C8A27A", // Crossbow: wood and horn
  "#B98AE8", // Tiny Witch: violet
];

/**
 * The icon, drawn inside the lit bar. Smaller than the box, on purpose.
 *
 * **27 px, half again on the 18 it was** (amendment 4 v1.5, decision D):
 * pickups were not visible enough, and the collision box grew with the art,
 * so the two still agree. `PICKUP_W` and `PICKUP_H` grew in core; this is the
 * drawing that goes inside them.
 */
const ICON_PX = 27;
/** The glint's cycle: on for a sixth of it, so it reads as a catch of light. */
const GLINT_PERIOD = 96;
const GLINT_FRAMES = 16;

/** How long a render-only effect lasts, in simulation frames. */
const POP_FRAMES = 14;
const SMOKE_FRAMES = 24;
const WINGS_FRAMES = 30;

const seamOffsets: readonly number[] = [-WORLD_W, 0, WORLD_W];

/**
 * Whether a pickup is mid-glint, from the row and the frame alone.
 *
 * Pure of the simulation, like the Pug's yawn it is modelled on, and offset by
 * the row on the same 53-row stride so two pickups on screen never catch the
 * light together.
 */
export const pickupGlinting = (rowIndex: number, frame: number): boolean => {
  const phase = (frame + rowIndex * 53) % GLINT_PERIOD;
  return (phase < 0 ? phase + GLINT_PERIOD : phase) < GLINT_FRAMES;
};

export interface PowerUpArt {
  readonly powerups?: FrameCache;
  /** The Ray Gun's frames are here, not in the power-up manifest (4.5.5). */
  readonly weapons?: FrameCache;
}

/** One frame of one pickup's art, from whichever manifest carries it. */
export const frameOf = (
  art: PowerUpArt | undefined,
  pickup: PowerUp,
  name: string,
): ImageBitmap | null => {
  const id = POWERUP_ART_ID[pickup];
  if (id === undefined || id === "") return null;
  // The three weapon pickups' frames live in the **weapon** manifest with the
  // faction weapons', because what each of them is, is a weapon; the pickup is
  // how you get it, not what it does (4.5.5, 4.5.6, 4.5.7).
  const cache = isWeaponPickup(pickup) ? art?.weapons : art?.powerups;
  return cache?.frame(id, name) ?? null;
};

// --- Placeholders ------------------------------------------------------------

/**
 * One pickup, drawn procedurally into a box.
 *
 * Each is a silhouette in its own tint and nothing else competing: a shoe with
 * a coil under it, a ring, a halo, a barrel with a muzzle, a bow on a stock, a
 * hat over a broom, a cone with fins. At this size they have to be told apart
 * by outline rather than by detail - which is why the two added in v1.5 are
 * two strokes each rather than a drawing.
 */
export const drawPickupGlyph = (
  ctx: CanvasRenderingContext2D,
  pickup: PowerUp,
  x: number,
  y: number,
  size: number,
): void => {
  const tint = TINT[pickup] ?? PALETTE.cut;
  const cx = x + size / 2;
  const cy = y + size / 2;
  ctx.fillStyle = tint;
  ctx.strokeStyle = tint;
  ctx.lineWidth = Math.max(1.5, size / 9);

  if (pickup === PowerUp.SPRING_SHOES) {
    ctx.fillRect(x + size * 0.1, y + size * 0.2, size * 0.8, size * 0.3);
    ctx.beginPath();
    for (let coil = 0; coil < 3; coil += 1) {
      const top = y + size * (0.55 + coil * 0.14);
      ctx.moveTo(x + size * 0.2, top);
      ctx.lineTo(x + size * 0.8, top);
    }
    ctx.stroke();
    return;
  }

  if (pickup === PowerUp.BUBBLE) {
    ctx.beginPath();
    ctx.arc(cx, cy, size * 0.42, 0, Math.PI * 2);
    ctx.stroke();
    ctx.globalAlpha = 0.3;
    ctx.beginPath();
    ctx.arc(cx - size * 0.13, cy - size * 0.15, size * 0.12, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 1;
    return;
  }

  if (pickup === PowerUp.HALO) {
    ctx.beginPath();
    ctx.ellipse(cx, cy, size * 0.44, size * 0.2, 0, 0, Math.PI * 2);
    ctx.stroke();
    return;
  }

  if (pickup === PowerUp.RAY_GUN) {
    ctx.fillRect(x + size * 0.14, y + size * 0.38, size * 0.5, size * 0.24);
    ctx.fillRect(x + size * 0.2, y + size * 0.62, size * 0.18, size * 0.26);
    ctx.beginPath();
    ctx.arc(x + size * 0.74, cy, size * 0.18, 0, Math.PI * 2);
    ctx.stroke();
    return;
  }

  if (pickup === PowerUp.CROSSBOW) {
    // A bow across a stock: two strokes that read at 27 px, and nothing else.
    ctx.beginPath();
    ctx.moveTo(x + size * 0.24, y + size * 0.14);
    ctx.quadraticCurveTo(x + size * 0.58, cy, x + size * 0.24, y + size * 0.86);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(x + size * 0.14, cy);
    ctx.lineTo(x + size * 0.9, cy);
    ctx.stroke();
    return;
  }

  if (pickup === PowerUp.TINY_WITCH) {
    // A hat over a broom: a triangle and a line, which is the silhouette the
    // delivered art reads as at this size.
    ctx.beginPath();
    ctx.moveTo(cx, y + size * 0.06);
    ctx.lineTo(cx + size * 0.26, y + size * 0.46);
    ctx.lineTo(cx - size * 0.26, y + size * 0.46);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(x + size * 0.1, y + size * 0.86);
    ctx.lineTo(x + size * 0.9, y + size * 0.6);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(x + size * 0.86, y + size * 0.5);
    ctx.lineTo(x + size * 0.96, y + size * 0.72);
    ctx.stroke();
    return;
  }

  // The Rocket: a cone with two fins and nothing in the middle.
  ctx.beginPath();
  ctx.moveTo(cx, y + size * 0.08);
  ctx.lineTo(cx + size * 0.24, y + size * 0.74);
  ctx.lineTo(cx - size * 0.24, y + size * 0.74);
  ctx.closePath();
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(cx - size * 0.24, y + size * 0.56);
  ctx.lineTo(cx - size * 0.44, y + size * 0.9);
  ctx.lineTo(cx - size * 0.1, y + size * 0.84);
  ctx.closePath();
  ctx.moveTo(cx + size * 0.24, y + size * 0.56);
  ctx.lineTo(cx + size * 0.44, y + size * 0.9);
  ctx.lineTo(cx + size * 0.1, y + size * 0.84);
  ctx.closePath();
  ctx.fill();
};

// --- The pickup on its rung --------------------------------------------------

export interface PickupDraw {
  readonly row: Row;
  readonly index: number;
  readonly column: Column;
  readonly frame: number;
  readonly worldTop: number;
  readonly reducedMotion: boolean;
  readonly art?: PowerUpArt;
}

/**
 * One rung's pickup, if it has one and it has not been taken.
 *
 * The lit bar comes first and it is the whole of `PICKUP_W`: that is the box
 * that collects, and amendment 4.5 is explicit that it has to be visible. The
 * icon sits on top of it, centred, at a size that reads rather than at the box's
 * own - which is the one place under `scene/` where the art is **not** drawn
 * into the collision box, and the reason is that the box is 62 px of rung and
 * the thing standing on it is a shoe.
 */
export const drawRowPickup = (
  ctx: CanvasRenderingContext2D,
  draw: PickupDraw,
  worldWidth: number,
): void => {
  const { row, index, column, frame, worldTop, reducedMotion, art } = draw;
  if (row.pickup === PowerUp.NONE) return;
  if (row.type === PlatformType.SUMMIT) return;
  if (column.isCollected(index)) return;

  // On a moving rung the pickup rides with the platform (decision C), so its x
  // comes from the same function the collision test uses rather than from the
  // row's resting place.
  const baseLeft = pickupLeft(column.platformX(row, frame));
  const top = pickupTop(row.y) - worldTop;
  const tint = TINT[row.pickup] ?? PALETTE.cut;
  const glint = !reducedMotion && pickupGlinting(index, frame);

  // Two frames, as the brief asks: the glint frame where one was delivered and
  // the plain pickup otherwise. Only the Spring Shoes arrived with a second
  // frame, so for the rest the second frame is the lit bar brightening, which
  // is the same information in the place the player is already looking.
  const named = glint ? "pickup_glint" : "pickup";
  const bitmap = frameOf(art, row.pickup, named) ?? frameOf(art, row.pickup, "pickup");

  for (const offset of seamOffsets) {
    const left = baseLeft + offset;
    if (left > worldWidth || left + PICKUP_W < 0) continue;

    // The light on the rung. Brightest at the surface and gone by the top of
    // the box, so it reads as the rung carrying something rather than as a
    // block sitting on it.
    const lift = ctx.createLinearGradient(0, top, 0, top + PICKUP_H);
    lift.addColorStop(0, withAlpha(tint, 0));
    lift.addColorStop(1, withAlpha(tint, glint ? 0.42 : 0.26));
    ctx.fillStyle = lift;
    ctx.fillRect(left, top, PICKUP_W, PICKUP_H);

    const iconLeft = left + (PICKUP_W - ICON_PX) / 2;
    const iconTop = top + PICKUP_H - ICON_PX - 1;
    if (bitmap !== null) drawFrame(ctx, bitmap, iconLeft, iconTop, ICON_PX, ICON_PX);
    else drawPickupGlyph(ctx, row.pickup, iconLeft, iconTop, ICON_PX);

    // The glint itself, for the four pickups with no second frame of their own.
    if (glint && (bitmap === null || !hasGlintFrame(art, row.pickup))) {
      ctx.globalAlpha = 0.75;
      ctx.fillStyle = PALETTE.bit;
      const sparkX = left + PICKUP_W / 2 + ICON_PX * 0.42;
      const sparkY = iconTop + 2;
      ctx.fillRect(sparkX - 3, sparkY, 7, 1);
      ctx.fillRect(sparkX, sparkY - 3, 1, 7);
      ctx.globalAlpha = 1;
    }
  }
};

const hasGlintFrame = (art: PowerUpArt | undefined, pickup: PowerUp): boolean => {
  const id = POWERUP_ART_ID[pickup];
  if (id === undefined || id === "") return false;
  const cache = isWeaponPickup(pickup) ? art?.weapons : art?.powerups;
  return cache?.has(id, "pickup_glint") ?? false;
};

// --- Render-only event memory ------------------------------------------------

/**
 * When the three things a player cannot see from one frame of state last
 * happened: a Bubble popping, a Halo rescuing, a Rocket running out.
 *
 * Each is an **event**, and `SimState` records only what is true now - a popped
 * Bubble is an absent ability, a spent Halo is a zero. So the render layer
 * watches the state go past and remembers the frame each transition happened
 * on, exactly as the debris in `render.ts` watches the destroyed set.
 *
 * Nothing here is ever read by the simulation, and nothing it stores could be:
 * it is derived from state the simulation already had, and a replay watching
 * the same frames go past builds the same memory.
 */
export class AbilityWatch {
  private frame = -1;
  private bubble: 0 | 1 = 0;
  private grace = 0;
  private halo: 0 | 1 = 0;
  private burning = false;

  /** The frame a Bubble last popped on, or -1. */
  poppedAt = -1;
  /** The frame a Halo last rescued on, or -1. */
  rescuedAt = -1;
  /** The frame a Rocket's burst last ended on, or -1. */
  rocketEndedAt = -1;

  /**
   * Called once per **drawn** frame, which may be more or fewer than once per
   * simulation frame. A transition is noticed by comparing with the last state
   * seen rather than by counting, so drawing twice on one frame notices
   * nothing twice and skipping a frame still notices what changed across it.
   */
  observe(state: SimState): void {
    // A frame that went backwards is a new run, or a re-armed one.
    if (state.frame < this.frame) this.forget();
    this.frame = state.frame;

    if (state.bubbleGrace > this.grace && this.bubble === 1) {
      this.poppedAt = state.frame;
    }
    if (this.halo === 1 && state.halo === 0) this.rescuedAt = state.frame;
    const burning = rocketing(state);
    if (this.burning && !burning) this.rocketEndedAt = state.frame;

    this.bubble = state.bubble;
    this.grace = state.bubbleGrace;
    this.halo = state.halo;
    this.burning = burning;
  }

  forget(): void {
    this.frame = -1;
    this.bubble = 0;
    this.grace = 0;
    this.halo = 0;
    this.burning = false;
    this.poppedAt = -1;
    this.rescuedAt = -1;
    this.rocketEndedAt = -1;
  }

  /** Frames since an event, or -1 when it has not happened or is stale. */
  private since(at: number, window: number, frame: number): number {
    if (at < 0) return -1;
    const age = frame - at;
    return age >= 0 && age < window ? age : -1;
  }

  popAge(frame: number): number {
    return this.since(this.poppedAt, POP_FRAMES, frame);
  }

  rescueAge(frame: number): number {
    return this.since(this.rescuedAt, WINGS_FRAMES, frame);
  }

  smokeAge(frame: number): number {
    return this.since(this.rocketEndedAt, SMOKE_FRAMES, frame);
  }
}

// --- What the climber is wearing ---------------------------------------------

/**
 * The ability on the climber: shoes under the feet, a halo over the head, a
 * shield around them, a rocket behind them.
 *
 * Drawn around the player's own collision box, so everything is placed from the
 * box's edges rather than from a sprite's size - the same rule the character
 * art follows, and for the same reason: a climber may be any shape.
 *
 * Called **after** the climber, so the shoes, the shield, the halo and the pop
 * are in front of them. The Rocket's body goes behind, in `drawAbilityBehind`,
 * because the brief asks for it there and because a climber drawn behind their
 * own rocket is a climber you cannot see.
 */
export const drawWornAbility = (
  ctx: CanvasRenderingContext2D,
  state: SimState,
  x: number,
  y: number,
  squash: number,
  reducedMotion: boolean,
  watch: AbilityWatch,
  art?: PowerUpArt,
  /**
   * How far the chosen character's art reaches above the collision box, in
   * world pixels. Only the Halo uses it (decision I); zero is the collision
   * box's own top, which is where everything was placed before.
   */
  artRise = 0,
): void => {
  const frame = state.frame;

  if (springHeld(state)) {
    // Under the feet, and squashed on the frames just after a landing. The
    // squash is the renderer's own landing pulse, so the shoes compress on
    // exactly the frames the climber does.
    const squashed = squash > 0.35;
    const worn =
      frameOf(art, PowerUp.SPRING_SHOES, squashed ? "worn_squash" : "worn") ??
      frameOf(art, PowerUp.SPRING_SHOES, "worn");
    const height = squashed ? 7 : 10;
    const width = PLAYER_HALF_W * 1.7;
    const left = x - width / 2;
    const top = y + PLAYER_HALF_H - height + 1;
    atSeams(x, width, (at) => {
      const atLeft = left + (at - x);
      if (worn !== null) drawFrame(ctx, worn, atLeft, top, width, height);
      else {
        ctx.fillStyle = TINT[PowerUp.SPRING_SHOES] as string;
        ctx.fillRect(atLeft, top, width, height);
        ctx.fillStyle = withAlpha(PALETTE.void, 0.45);
        for (let coil = 0; coil < 2; coil += 1) {
          ctx.fillRect(atLeft + 1, top + 2 + coil * 3, width - 2, 1);
        }
      }
    });
  }

  const smoke = watch.smokeAge(frame);
  if (smoke >= 0) drawSmoke(ctx, x, y, smoke, reducedMotion, art);

  if (state.bubble === 1) drawShield(ctx, x, y, frame, reducedMotion, art);

  const pop = watch.popAge(frame);
  if (pop >= 0) drawPop(ctx, x, y, pop, reducedMotion, art);

  if (state.halo === 1) drawHalo(ctx, x, y, frame, reducedMotion, artRise, art);

  if (state.weaponPickup === PowerUp.RAY_GUN) drawRayGunHeld(ctx, state, x, y, art);
};

/**
 * What goes **behind** the climber: the Rocket's body and its flame.
 *
 * A separate call rather than a flag, because the draw order is the whole of
 * the difference and a boolean in the middle of a render pass hides it.
 */
export const drawAbilityBehind = (
  ctx: CanvasRenderingContext2D,
  state: SimState,
  x: number,
  y: number,
  reducedMotion: boolean,
  art?: PowerUpArt,
): void => {
  if (rocketing(state)) drawRocket(ctx, state, x, y, reducedMotion, art);
};

/** The three positions a thing of `width` can be drawn at around the cylinder. */
const atSeams = (x: number, width: number, draw: (x: number) => void): void => {
  for (const offset of seamOffsets) {
    const at = x + offset;
    if (at + width / 2 < 0 || at - width / 2 > WORLD_W) continue;
    draw(at);
  }
};

const drawRocket = (
  ctx: CanvasRenderingContext2D,
  state: SimState,
  x: number,
  y: number,
  reducedMotion: boolean,
  art?: PowerUpArt,
): void => {
  /**
   * Behind the climber, and **hanging below them**, which is the one thing the
   * placement had to get right.
   *
   * "Behind the player" is a draw order, and on its own it is not enough: a
   * rocket the size of the collision box, centred on it, is drawn entirely
   * underneath a character sprite that is half as big again - so a Rocket
   * looked exactly like no Rocket, and the only thing on screen that said one
   * was burning was the flame below the feet. It is sized and hung so that its
   * tail clears the boots, which is where a player looks for it anyway.
   */
  const width = PLAYER_HALF_W * 1.8;
  const height = PLAYER_HALF_H * 1.9;
  const worn = frameOf(art, PowerUp.ROCKET, "worn");
  // Three frames of flame, or one held still. The cycle is six frames, which
  // is ten a second: fast enough to read as burning, slow enough to see.
  const which = reducedMotion ? 2 : 1 + (Math.floor(state.frame / 6) % 3);
  const flame = frameOf(art, PowerUp.ROCKET, `flame_${which}`);
  const flameH = reducedMotion ? 12 : 10 + (state.frame % 6);
  const top = y - height * 0.2;
  const flameTop = top + height - 2;

  atSeams(x, Math.max(width, 20), (at) => {
    const left = at - width / 2;
    if (worn !== null) drawFrame(ctx, worn, left, top, width, height);
    else {
      ctx.fillStyle = TINT[PowerUp.ROCKET] as string;
      ctx.fillRect(left, top, width, height);
    }

    if (flame !== null) drawFrame(ctx, flame, left, flameTop, width, flameH);
    else {
      const burn = ctx.createLinearGradient(0, flameTop, 0, flameTop + flameH);
      burn.addColorStop(0, withAlpha(TINT[PowerUp.ROCKET] as string, 0.9));
      burn.addColorStop(1, withAlpha(PALETTE.cut, 0));
      ctx.fillStyle = burn;
      ctx.beginPath();
      ctx.moveTo(left, flameTop);
      ctx.lineTo(left + width, flameTop);
      ctx.lineTo(at, flameTop + flameH);
      ctx.closePath();
      ctx.fill();
    }
  });
};

/** The puff where a burst ended. Reduced motion holds it and fades it instead. */
const drawSmoke = (
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  age: number,
  reducedMotion: boolean,
  art?: PowerUpArt,
): void => {
  const fade = 1 - age / SMOKE_FRAMES;
  const spread = reducedMotion ? 14 : 8 + age * 0.8;
  const puff = frameOf(art, PowerUp.ROCKET, "smoke");
  atSeams(x, spread * 2, (at) => {
    ctx.globalAlpha = fade * 0.8;
    if (puff !== null) {
      drawFrame(ctx, puff, at - spread, y - spread + PLAYER_HALF_H, spread * 2, spread * 2);
    } else {
      ctx.fillStyle = PALETTE.bit;
      ctx.beginPath();
      ctx.arc(at, y + PLAYER_HALF_H, spread, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  });
};

/**
 * The Bubble's shield, around the whole climber.
 *
 * It keeps its real alpha, which is the one art decision the pipeline is
 * forbidden from undoing: `powerups/bubble` carries no `solidify` sidecar
 * because the shield is drawn over the single thing on screen the player is
 * tracking, and an opaque one would hide it (DECISIONS.md, milestone 1).
 */
const drawShield = (
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  frame: number,
  reducedMotion: boolean,
  art?: PowerUpArt,
): void => {
  const radius = PLAYER_HALF_H + 7;
  const shimmer = reducedMotion ? 1 : 0.9 + Math.sin(frame * 0.09) * 0.1;
  const shield = frameOf(art, PowerUp.BUBBLE, "shield");
  atSeams(x, radius * 2, (at) => {
    if (shield !== null) {
      ctx.globalAlpha = shimmer;
      drawFrame(ctx, shield, at - radius, y - radius, radius * 2, radius * 2);
      ctx.globalAlpha = 1;
      return;
    }
    ctx.strokeStyle = TINT[PowerUp.BUBBLE] as string;
    ctx.globalAlpha = 0.7 * shimmer;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(at, y, radius, 0, Math.PI * 2);
    ctx.stroke();
    ctx.globalAlpha = 0.14 * shimmer;
    ctx.fillStyle = TINT[PowerUp.BUBBLE] as string;
    ctx.fill();
    ctx.globalAlpha = 1;
  });
};

/**
 * The two pop frames, and the thirty frames of grace they stand for.
 *
 * The grace window (decision H) is the part a player has to be able to read:
 * for half a second after a pop, enemy contact does nothing, and a player who
 * cannot see that has been given half a second they do not know they have. So
 * the pop is drawn large and the ring holds through the window.
 */
const drawPop = (
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  age: number,
  reducedMotion: boolean,
  art?: PowerUpArt,
): void => {
  const half = age < POP_FRAMES / 2;
  const burst = frameOf(art, PowerUp.BUBBLE, half ? "pop_1" : "pop_2");
  const spread = reducedMotion ? PLAYER_HALF_H + 12 : PLAYER_HALF_H + 7 + age * 1.1;
  const fade = 1 - age / POP_FRAMES;
  atSeams(x, spread * 2, (at) => {
    ctx.globalAlpha = fade;
    if (burst !== null) {
      drawFrame(ctx, burst, at - spread, y - spread, spread * 2, spread * 2);
    } else {
      ctx.strokeStyle = TINT[PowerUp.BUBBLE] as string;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(at, y, spread, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  });
};

/**
 * Clear air between the top of the character's art and the bottom of the halo,
 * in world pixels (decision I).
 *
 * Three, plus the bob's own 1.5 px of travel, so the gap never closes on the
 * frames the halo dips. It is a gap rather than an overlap because the halo is
 * worn, not drawn on: a ring resting on the hair reads as a hat.
 */
const HALO_CLEARANCE = 3;

/**
 * Over the head. It bobs, unless that is the one thing we must not do.
 *
 * **Placed from the top of the character's drawn art, not from the collision
 * box** (amendment 4 v1.4, decision I). `artRise` is how far the art reaches
 * above the box, per character, measured by the asset pipeline and carried in
 * the character manifest. Zero is the old behaviour, and is what a character
 * with no measured art top still gets: every character overhangs the box by a
 * different amount, so a halo hung from the box cut the top off some heads and
 * floated well clear of others.
 */
const drawHalo = (
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  frame: number,
  reducedMotion: boolean,
  artRise: number,
  art?: PowerUpArt,
): void => {
  const width = PLAYER_HALF_W * 1.5;
  const height = 8;
  const bob = reducedMotion ? 0 : Math.sin(frame * 0.07) * 1.5;
  const top = y - PLAYER_HALF_H - artRise - height - HALO_CLEARANCE + bob;
  const worn = frameOf(art, PowerUp.HALO, "worn");
  atSeams(x, width, (at) => {
    const left = at - width / 2;
    if (worn !== null) drawFrame(ctx, worn, left, top, width, height);
    else {
      ctx.strokeStyle = TINT[PowerUp.HALO] as string;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.ellipse(at, top + height / 2, width / 2, height / 2, 0, 0, Math.PI * 2);
      ctx.stroke();
    }
  });
};

/**
 * The winged platform that flies in to catch the player (4.5.2).
 *
 * **Render-only**, which the amendment says twice, and it means it the way the
 * break chunks mean it: the simulation has already put the climber back on the
 * recorded bounce point and rebased the camera, and this is drawn under their
 * feet afterwards. Nothing the simulation reads is touched.
 *
 * `rescue_up` and `rescue_down` are read as **a wingbeat**, alternating every
 * six frames, rather than as two phases of an arrival. Two phases over thirty
 * frames would show each drawing once and read as a jump cut; a wingbeat over
 * the same thirty frames is a platform flying, which is what it is.
 */
export const drawHaloWings = (
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  age: number,
  reducedMotion: boolean,
  art?: PowerUpArt,
): void => {
  const width = PICKUP_W;
  const height = 22;
  // Flies up into place over the first third, then holds and fades.
  const arrival = reducedMotion ? 1 : Math.min(1, (age + 1) / (WINGS_FRAMES / 3));
  const fade = 1 - Math.max(0, (age - WINGS_FRAMES / 2) / (WINGS_FRAMES / 2));
  const top = y + PLAYER_HALF_H - height / 2 + (1 - arrival) * 28;
  const beat = reducedMotion || Math.floor(age / 6) % 2 === 0 ? "rescue_up" : "rescue_down";
  const wings = frameOf(art, PowerUp.HALO, beat) ?? frameOf(art, PowerUp.HALO, "rescue_up");

  atSeams(x, width, (at) => {
    const left = at - width / 2;
    ctx.globalAlpha = fade;
    if (wings !== null) drawFrame(ctx, wings, left, top, width, height);
    else {
      ctx.fillStyle = TINT[PowerUp.HALO] as string;
      ctx.fillRect(left + width * 0.2, top + height * 0.4, width * 0.6, height * 0.3);
      const flap = reducedMotion ? 0 : (Math.floor(age / 6) % 2) * 4;
      ctx.beginPath();
      ctx.moveTo(left + width * 0.2, top + height * 0.5);
      ctx.lineTo(left, top + height * 0.1 + flap);
      ctx.lineTo(left + width * 0.22, top + height * 0.74);
      ctx.closePath();
      ctx.moveTo(left + width * 0.8, top + height * 0.5);
      ctx.lineTo(left + width, top + height * 0.1 + flap);
      ctx.lineTo(left + width * 0.78, top + height * 0.74);
      ctx.closePath();
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  });
};

/**
 * The Ray Gun in the climber's hands, in the attack pose.
 *
 * Its own action, not the faction weapon's: `rayAction` is a separate field
 * because the faction's cooldown keeps counting while the ray is held (4.5.5),
 * so `action` is describing something else entirely.
 */
const drawRayGunHeld = (
  ctx: CanvasRenderingContext2D,
  state: SimState,
  x: number,
  y: number,
  art?: PowerUpArt,
): void => {
  const held = frameOf(art, PowerUp.RAY_GUN, "held");
  const width = PLAYER_HALF_W;
  const height = PLAYER_HALF_W * 0.8;
  const top = y - 6;
  atSeams(x, PLAYER_HALF_W * 3, (at) => {
    const left = state.facing >= 0 ? at + PLAYER_HALF_W - 4 : at - PLAYER_HALF_W - width + 4;
    if (held !== null) drawFrame(ctx, held, left, top, width, height);
    else drawPickupGlyph(ctx, PowerUp.RAY_GUN, left, top, width);
  });
};

// --- The HUD (decision F, rebuilt for v1.5's decision H) ---------------------

/**
 * Where the first slot's icon sits: under the altitude readout, and now under
 * the weapon icon as well.
 *
 * It was 72, which was clear of the readout and of a weapon icon drawn over
 * the readout. Item 6 of the desktop panels brief moved that icon out from
 * under the number and into the column below it, so this row moves down to
 * stay clear of it: the weapon's cooldown bar ends at y 90, and each ring here
 * is drawn 3 px outside its 28 px box, so 98 leaves five clear pixels between
 * them. Nothing else on the HUD is in this corner.
 */
const HUD_X = 16;
const HUD_Y = 98;
const HUD_BOX = 28;
const HUD_GAP = 8;

/**
 * The order the slots are drawn in, left to right (v1.5, decision H).
 *
 * **A fixed order, and the one the decision names**: Spring Shoes, Bubble,
 * Rocket, Halo, then the weapon slot. Fixed rather than "in the order they
 * were taken", because a HUD whose icons move is a HUD a player has to read
 * rather than glance at - and with four slots fillable in any combination,
 * "glance" is the only thing worth having.
 *
 * The weapon slot is appended by `drawAbilityHud` rather than listed here,
 * because what fills it is one of three pickups rather than a fixed one.
 */
const HUD_ORDER: readonly PowerUp[] = [
  PowerUp.SPRING_SHOES,
  PowerUp.BUBBLE,
  PowerUp.ROCKET,
  PowerUp.HALO,
];

/** What a slot holds as a fraction of full, or null where it has no ring. */
const slotShare = (state: SimState, pickup: PowerUp): number | null => {
  const total = pickupDuration(pickup);
  if (total <= 0) return null;
  if (pickup === PowerUp.SPRING_SHOES) {
    // `springLeft` is -1 for bare feet and counts down to 0 on the last
    // boosted rise, so the ring shows the count rather than the sentinel.
    // Zero draws an empty ring, which is the truth: one rise left.
    return Math.max(0, Math.min(1, Math.max(0, state.springLeft) / total));
  }
  if (pickup === PowerUp.ROCKET) {
    return Math.max(0, Math.min(1, state.rocketLeft / total));
  }
  if (pickup === PowerUp.BUBBLE) {
    // The Bubble's thirty seconds (v1.7, decision C), which is what gave it a
    // ring at all: before the clock there was one charge and no fraction to
    // drain, and a power-up that can run out with no readout is a power-up
    // that vanishes for no reason the player can see.
    //
    // **Null rather than zero once it is gone**, because the place is kept
    // for the grace window after a pop and the grace window draws a ring of
    // its own: an empty clock ring under it would read as a second,
    // mysterious reading rather than as the end of the first.
    return state.bubbleLeft > 0 ? Math.max(0, Math.min(1, state.bubbleLeft / total)) : null;
  }
  // A Halo is one charge, so it has no fraction to drain and draws no ring -
  // which is what decision H's "where it has one" allows for.
  return null;
};

/** Whether a slot is filled at all. */
const slotHeld = (state: SimState, pickup: PowerUp): boolean => {
  if (pickup === PowerUp.SPRING_SHOES) return springHeld(state);
  if (pickup === PowerUp.BUBBLE) return state.bubble === 1;
  if (pickup === PowerUp.ROCKET) return rocketing(state);
  if (pickup === PowerUp.HALO) return state.halo === 1;
  return false;
};

/**
 * One icon per power-up held, in a fixed order, each with its own draining
 * ring where it has one, plus one icon for the weapon slot with its ring
 * (v1.5, decision H).
 *
 * **No numbers**: the altitude readout stays the only one on screen, so what
 * is left of a power-up is an arc rather than a count. The units differ per
 * slot and the ring hides that on purpose - bounces for the Spring Shoes,
 * frames for the Rocket and for every weapon pickup - because "how much is
 * left" is the only question the player is asking.
 *
 * **Icons keep the size they had**, 28 px, which decision D says in so many
 * words: only the pickup waiting on its rung grew.
 *
 * Empty slots are **skipped rather than outlined**, so the row is as long as
 * what the player is carrying. That costs the fixed order some of its value -
 * the Halo sits third when no Rocket is held - and it is still the better
 * trade: an outline for something you do not have is a thing to learn for
 * nothing, and with five places the row would usually be mostly empty.
 */
export const drawAbilityHud = (
  ctx: CanvasRenderingContext2D,
  state: SimState,
  art?: PowerUpArt,
): void => {
  let left = HUD_X;
  const place = (pickup: PowerUp, share: number | null): void => {
    drawHudIcon(ctx, pickup, left, HUD_Y, art);
    if (share !== null) {
      drawDrainRing(
        ctx,
        left + HUD_BOX / 2,
        HUD_Y + HUD_BOX / 2,
        HUD_BOX / 2 + 3,
        share,
        TINT[pickup] as string,
      );
    }
    // The grace window after a pop is a real half-second of safety (v1.3,
    // decision H), so it is shown in the Bubble's own place and its own
    // colour - which is now the place the Bubble *was*, since the pop emptied
    // the slot and the row closed up behind it.
    if (pickup === PowerUp.BUBBLE && state.bubbleGrace > 0) {
      drawDrainRing(
        ctx,
        left + HUD_BOX / 2,
        HUD_Y + HUD_BOX / 2,
        HUD_BOX / 2 + 3,
        state.bubbleGrace / BUBBLE_GRACE_FRAMES,
        TINT[PowerUp.BUBBLE] as string,
      );
    }
    left += HUD_BOX + HUD_GAP;
  };

  for (const pickup of HUD_ORDER) {
    // A popped Bubble keeps its place for as long as its grace window runs,
    // because the window is the thing worth showing.
    const grace = pickup === PowerUp.BUBBLE && state.bubbleGrace > 0;
    if (!slotHeld(state, pickup) && !grace) continue;
    place(pickup, slotShare(state, pickup));
  }

  // The weapon slot, last, with its duration as a ring. It is the **pickup**
  // rather than the active weapon, so a Tiny Witch shows as a Tiny Witch
  // while the faction weapon goes on being the one in the hand - and the
  // faction weapon has its own readout, `drawWeaponHud`, with a cooldown bar
  // rather than a ring so the two cannot be mistaken for each other.
  if (state.weaponPickup !== PowerUp.NONE) {
    const total = pickupDuration(state.weaponPickup);
    place(
      state.weaponPickup,
      total > 0 ? Math.max(0, Math.min(1, state.weaponLeft / total)) : null,
    );
  }
};

const drawHudIcon = (
  ctx: CanvasRenderingContext2D,
  pickup: PowerUp,
  x: number,
  y: number,
  art?: PowerUpArt,
): void => {
  const icon = frameOf(art, pickup, "icon");
  ctx.globalAlpha = 0.9;
  if (icon !== null) drawFrame(ctx, icon, x, y, HUD_BOX, HUD_BOX);
  else drawPickupGlyph(ctx, pickup, x, y, HUD_BOX);
  ctx.globalAlpha = 1;
};

/** The arc, draining clockwise from the top. Nothing written, only drawn. */
const drawDrainRing = (
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  share: number,
  colour: string,
): void => {
  ctx.lineWidth = 2;
  ctx.strokeStyle = withAlpha(colour, 0.22);
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.stroke();
  if (share <= 0) return;
  ctx.strokeStyle = colour;
  ctx.beginPath();
  ctx.arc(cx, cy, radius, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * share);
  ctx.stroke();
};
