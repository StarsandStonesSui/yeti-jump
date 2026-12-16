/**
 * Drawing weapons (amendment 4.7, Phase 3B).
 *
 * Display only, like everything else under `scene/`. It reads `SimState` and
 * the `Column` and draws; nothing here writes a simulation field, and every
 * shape it draws comes from the same functions `combat.ts` uses to decide what
 * hit what - so what is on screen is what can hit, and what can be hit.
 *
 * **Art is optional frame by frame.** Every weapon now has a mapping from its
 * delivered frames to the states that show them (Phase 3D milestone 1), and
 * any frame that has not arrived falls back to the procedural placeholder for
 * that one thing - the same rule bands, platforms and enemies all follow. The
 * mapping is written out beside each drawing function and recorded in
 * DECISIONS.md.
 *
 * **Reduced motion** is honoured by drawing the same things without the
 * animation: a muzzle flash becomes a steady mark for its window rather than a
 * flicker, the sword's trail is one shape rather than a fading stack, and the
 * barrier's glow does not pulse. Nothing is removed, because a hitbox a player
 * cannot see is a hitbox they cannot use.
 */
import {
  BALLOON_CRAFT,
  BARRIER_ACTIVE,
  BARRIER_RADIUS,
  BalloonModel,
  type Column,
  MUZZLE_FRAMES,
  PLAYER_HALF_H,
  PLAYER_HALF_W,
  PlatformType,
  type Projectile,
  RAY_GUN_DAMAGE,
  type Row,
  SWORD_ARC,
  SWORD_BLADE,
  SWORD_REACH,
  SWORD_SWING,
  SCALE,
  type SimState,
  WITCH_DRAW_PX,
  WORLD_W,
  Weapon,
  activeWeapon,
  slotWeapon,
  circleHitsBox,
  enemyBody,
  enemyBoxFx,
  rayRingAcross,
  statsOf,
  witchHovering,
  witchX,
  witchY,
} from "@cosmic-jump/core";
import { PALETTE } from "../theme.js";
import { type FrameCache, drawFrame } from "./frames.js";

/** Gold, for the Monk. Warmer than the HUD's amber so the two do not merge. */
const GOLD = "#FFD15C";
/** The Tiny Witch's violet, the same one her pickup is tinted in. */
const WITCH_VIOLET = "#B98AE8";
const STEEL = "#D8DCE4";
/** Packed snow, for a Snowball with no art delivered (amendment 6). */
const SNOW = "#F2F7FF";
const BALLOON_SKIN = "#FF7AB8";

/**
 * The folder each weapon's art is delivered in, which is also its id in
 * `weapons.json` (amendment 3 section 6, `WEAPON_FRAMES` in the pipeline).
 *
 * One table rather than a string at each call site, because the Ray Gun's
 * folder is already named in two places and a third spelling of
 * `agent_pistol` would be a frame that silently never loads.
 */
export const WEAPON_ART_ID: Readonly<Partial<Record<Weapon, string>>> = {
  [Weapon.NINJA_STARS]: "ninja_stars",
  [Weapon.FLINTLOCK]: "flintlock",
  [Weapon.BARRIER]: "barrier",
  [Weapon.SWORD]: "sword",
  [Weapon.AGENT_PISTOL]: "agent_pistol",
  [Weapon.BALLOON]: "balloon_animals",
  [Weapon.RAY_GUN]: "ray_gun",
  [Weapon.CROSSBOW]: "crossbow",
  [Weapon.TINY_WITCH]: "tiny_witch",
  // The Milly faction's (amendment 4 v1.9, decision B).
  [Weapon.BAGUETTE]: "baguette",
  // The Lofi faction's (amendment 6, decision B). **This line is the whole
  // difference between a snowball and a shuriken**: everything else about the
  // two weapons - the damage, the cooldown, the speed, the spin, the stuck
  // frame, the sound - is shared, and the art is what is not.
  [Weapon.SNOWBALL]: "snowball",
};

/**
 * What each weapon is called, for a reader.
 *
 * Beside the art ids for the same reason they are a table: the guide names
 * the character's own weapon, and a second spelling of "Balloon Animals"
 * somewhere else is a caption that drifts from the folder it illustrates.
 * Only the weapons a character can climb with are here - the three pickups
 * are named by the guide's own list, which is where their durations are.
 */
export const WEAPON_NAME: Readonly<Partial<Record<Weapon, string>>> = {
  [Weapon.NINJA_STARS]: "Ninja Stars",
  [Weapon.FLINTLOCK]: "Flintlock",
  [Weapon.BARRIER]: "Barrier",
  [Weapon.SWORD]: "Sword",
  [Weapon.AGENT_PISTOL]: "Agent Pistol",
  [Weapon.BALLOON]: "Balloon Animals",
  [Weapon.BAGUETTE]: "Baguette",
  [Weapon.SNOWBALL]: "Snowball",
};

/**
 * The weapons that are **thrown and spin** (amendment 6, decision B).
 *
 * A shuriken and a snowball are both symmetric objects that leave the hand
 * end over end, so both are drawn turning rather than pointing along their
 * heading, and both leave a `stuck` mark where they land on nothing. Asking
 * this question of a set rather than of `=== Weapon.NINJA_STARS` in two
 * places is what makes the Snowball a twin rather than a copy: a third
 * thrown weapon joins by being added here.
 */
const THROWN: ReadonlySet<Weapon> = new Set<Weapon>([Weapon.NINJA_STARS, Weapon.SNOWBALL]);

/** One frame of a weapon's art, or null to draw the placeholder for it. */
const artOf = (art: FrameCache | undefined, weapon: Weapon, frame: string): ImageBitmap | null => {
  const id = WEAPON_ART_ID[weapon];
  if (id === undefined) return null;
  return art?.frame(id, frame) ?? null;
};

export interface WeaponFrames {
  readonly scale: number;
  readonly weapons: readonly {
    readonly id: string;
    readonly frames: Readonly<Record<string, string>>;
  }[];
}

const seamOffsets: readonly number[] = [-WORLD_W, 0, WORLD_W];

/** The shorter way round the cylinder, in whole pixels, from an fx delta. */
const wrappedPx = (deltaFx: number): number => {
  let delta = deltaFx;
  const world = WORLD_W * SCALE;
  if (delta > world / 2) delta -= world;
  else if (delta < -world / 2) delta += world;
  return delta / SCALE;
};

/** The three positions a thing can be drawn at around the cylinder. */
const atSeams = (x: number, draw: (x: number) => void): void => {
  for (const offset of seamOffsets) {
    const at = x + offset;
    if (at < -80 || at > WORLD_W + 80) continue;
    draw(at);
  }
};

// --- Projectiles -------------------------------------------------------------

/** How big a drawn projectile is, across, in world pixels. */
const STAR_PX = 14;
const SLUG_PX = 16;
/**
 * The baguette in flight, across, in world px (amendment 4 v1.9, decision B).
 *
 * Larger than the other projectiles because a loaf **is** larger: the art is
 * a square canvas with the bread on the diagonal, so 18 px square is a loaf
 * about 24 px long, which is shorter than the climber is wide.
 */
const LOAF_PX = 18;
/**
 * Radians per frame, which is **one full turn every 20 frames** - the rate
 * decision B asks for, written as the arithmetic rather than as 0.314 so that
 * the 20 is visible.
 */
const BAGUETTE_SPIN = (Math.PI * 2) / 20;
/** The crust, for the placeholder loaf when no art has been delivered. */
const CRUST = "#E8A33D";

/**
 * The heading a projectile is travelling on, in radians, with 0 pointing
 * right. Zero velocity - which nothing fires, but a frame could hold - points
 * right rather than anywhere arbitrary.
 */
const headingOf = (shot: Projectile): number =>
  shot.vx === 0 && shot.vy === 0 ? 0 : Math.atan2(shot.vy, shot.vx);

/**
 * One projectile. Each weapon's looks differently enough to tell apart at
 * phone size without reading anything: a star spins, a ball is a ball, and a
 * balloon animal is a shape with a face on it.
 *
 * **Delivered art, frame by frame** (Phase 3D milestone 1):
 *
 * - `ninja_stars/projectile` is the star in flight. It **spins** rather than
 *   pointing along its heading, because a shuriken is symmetric and a spin is
 *   what says "thrown"; the brief asks for it in those words.
 * - `flintlock/shot` and `agent_pistol/shot` are a ball and an energy bolt,
 *   both drawn pointing right, so both are **rotated to their heading**.
 * - `ray_gun/bolt` is the growing ring, which already had its mapping.
 * - The balloon animals have one frame each, in `drawBalloonAnimal`.
 * - `crossbow/bolt` is a bolt, which has a very obvious front, so it is
 *   **rotated to its heading** with the two pistols' shots (Phase 3E).
 * - `tiny_witch/beam` is her star-tipped shot, rotated the same way: the star
 *   is at the leading end, so a beam travelling left and drawn pointing right
 *   would have its tail in front.
 */
const drawProjectile = (
  ctx: CanvasRenderingContext2D,
  shot: Projectile,
  x: number,
  y: number,
  age: number,
  reducedMotion: boolean,
  art?: FrameCache,
): void => {
  if (THROWN.has(shot.kind)) {
    // A spinning star reads as thrown rather than dropped, and so does a
    // snowball. Still art under reduced motion, angled so it is never an
    // ambiguous plus sign.
    const spin = reducedMotion ? 0.6 : (age * 0.5) % (Math.PI * 2);
    const star = artOf(art, shot.kind, "projectile");
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(spin);
    if (star !== null) {
      drawFrame(ctx, star, -STAR_PX / 2, -STAR_PX / 2, STAR_PX, STAR_PX);
      ctx.restore();
      return;
    }
    if (shot.kind === Weapon.SNOWBALL) {
      // The placeholder says what the thing is, so a snowball with no art
      // delivered is a ball rather than a steel star (amendment 6).
      ctx.fillStyle = SNOW;
      ctx.beginPath();
      ctx.arc(0, 0, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      return;
    }
    ctx.fillStyle = STEEL;
    ctx.beginPath();
    for (let point = 0; point < 8; point += 1) {
      const radius = point % 2 === 0 ? 5 : 2;
      const angle = (point * Math.PI) / 4;
      const px = Math.cos(angle) * radius;
      const py = Math.sin(angle) * radius;
      if (point === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fill();
    ctx.restore();
    return;
  }

  if (shot.kind === Weapon.BAGUETTE) {
    // **End over end, about one full turn every 20 frames** (amendment 4
    // v1.9, decision B). The loaf is long and has no front, so a heading
    // rotation would read as a stick pointing somewhere; turning it says
    // "thrown" the way the Ninja Star's spin does.
    //
    // Drawing only, and the whole of it: the angle is a function of the
    // projectile's age, nothing is stored for it, and `SimState` gained no
    // field. Under reduced motion it holds one diagonal instead, so the loaf
    // is still a loaf and nothing rotates.
    const spin = reducedMotion ? 0.7 : (age * BAGUETTE_SPIN) % (Math.PI * 2);
    const loaf = artOf(art, Weapon.BAGUETTE, "projectile");
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(spin);
    if (loaf !== null) {
      drawFrame(ctx, loaf, -LOAF_PX / 2, -LOAF_PX / 2, LOAF_PX, LOAF_PX);
      ctx.restore();
      return;
    }
    // No art: a crust-coloured capsule, turning with the same spin.
    ctx.fillStyle = CRUST;
    ctx.beginPath();
    ctx.ellipse(0, 0, LOAF_PX / 2, LOAF_PX / 5, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    return;
  }

  if (shot.kind === Weapon.BALLOON) {
    drawBalloonAnimal(ctx, shot, x, y, age, reducedMotion, art);
    return;
  }

  if (shot.kind === Weapon.RAY_GUN) {
    drawRayRing(ctx, x, y, age, art);
    return;
  }

  // The two pistols, the Crossbow's bolt and the Tiny Witch's beam. All four
  // are drawn pointing right, so they turn to face the way they are going -
  // which is the whole of "a projectile rotates towards its direction of
  // travel" for a shape that has a front. The frame is named per weapon
  // because the artists named it per weapon.
  const flightFrame =
    shot.kind === Weapon.CROSSBOW ? "bolt" : shot.kind === Weapon.TINY_WITCH ? "beam" : "shot";
  const slug = artOf(art, shot.kind, flightFrame);
  if (slug !== null) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(headingOf(shot));
    drawFrame(ctx, slug, -SLUG_PX / 2, -SLUG_PX / 2, SLUG_PX, SLUG_PX);
    ctx.restore();
    return;
  }

  // A bright slug with a short tail along its own heading.
  const speed = Math.hypot(shot.vx, shot.vy) || 1;
  const tailX = (-shot.vx / speed) * 7;
  const tailY = (-shot.vy / speed) * 7;
  ctx.strokeStyle = PALETTE.cut;
  ctx.lineWidth = 2;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x + tailX, y + tailY);
  ctx.stroke();
  ctx.fillStyle = PALETTE.bit;
  ctx.beginPath();
  ctx.arc(x, y, 2.5, 0, Math.PI * 2);
  ctx.fill();
};

/** How big a balloon animal is drawn, across, in world pixels. */
const BALLOON_PX = 20;
/** How thick the giraffe's neck is drawn, in world pixels. */
const NECK_PX = 7;
/** Frames between a wingbeat or a hop, so two frames read as motion. */
const BALLOON_BEAT = 6;

/**
 * The balloon animals from their delivered frames (Phase 3D milestone 1).
 * Returns false when a frame this animal needs has not arrived, and the
 * procedural drawing below takes over for the whole animal rather than for
 * half of it.
 *
 * - **Dog**: `dog` and `dog_jump` alternate every six frames, so the hop the
 *   renderer used to fake is now two drawings. The hop is still drawn, never
 *   simulated: the dog travels straight (4.7.7).
 * - **Bird**: `bird` and `bird_flap` alternate the same way, which is the
 *   wingbeat.
 * - **Giraffe**: `giraffe_body` sits at the anchor where it was crafted,
 *   `giraffe_neck` is one tube stretched from the body to the tip, and
 *   `giraffe_head` is at the tip - which is the projectile, so "hits when its
 *   tip reaches the body" stays exactly the sweep the simulation does.
 *
 * Under reduced motion the first frame of each pair is held: the animals
 * still fly, because the flight is the mechanic, but they stop flapping.
 */
const drawBalloonArt = (
  ctx: CanvasRenderingContext2D,
  shot: Projectile,
  x: number,
  y: number,
  age: number,
  reducedMotion: boolean,
  art?: FrameCache,
): boolean => {
  const beat = reducedMotion ? false : Math.floor(age / BALLOON_BEAT) % 2 === 1;

  if (shot.model === BalloonModel.GIRAFFE) {
    const body = artOf(art, Weapon.BALLOON, "giraffe_body");
    const neck = artOf(art, Weapon.BALLOON, "giraffe_neck");
    const head = artOf(art, Weapon.BALLOON, "giraffe_head");
    if (body === null || neck === null || head === null) return false;

    // The anchor is placed RELATIVE to the drawn tip rather than at its own
    // world x, because this is called once per seam copy: using the absolute
    // anchor would draw the neck from one side of the world to the other on
    // the copy that straddles the seam.
    const fromX = x + wrappedPx(shot.anchorX - shot.x);
    const fromY = y - (shot.y - shot.anchorY) / SCALE;
    drawFrame(ctx, body, fromX - BALLOON_PX / 2, fromY - BALLOON_PX / 2, BALLOON_PX, BALLOON_PX);

    // One tube, stretched from the body to the tip and turned to face it. The
    // neck art is drawn horizontal, so the rotation is the heading itself.
    const dx = x - fromX;
    const dy = y - fromY;
    const length = Math.hypot(dx, dy);
    if (length > 1) {
      ctx.save();
      ctx.translate(fromX, fromY);
      ctx.rotate(Math.atan2(dy, dx));
      drawFrame(ctx, neck, 0, -NECK_PX / 2, length, NECK_PX);
      ctx.restore();
    }
    drawFrame(ctx, head, x - BALLOON_PX / 2, y - BALLOON_PX / 2, BALLOON_PX, BALLOON_PX);
    return true;
  }

  const name =
    shot.model === BalloonModel.DOG ? (beat ? "dog_jump" : "dog") : beat ? "bird_flap" : "bird";
  const frame = artOf(art, Weapon.BALLOON, name);
  if (frame === null) return false;
  // Drawn facing the way it is going, by mirroring rather than rotating: a
  // balloon dog upside down reads as a dead balloon dog.
  ctx.save();
  ctx.translate(x, y);
  if (shot.vx < 0) ctx.scale(-1, 1);
  drawFrame(ctx, frame, -BALLOON_PX / 2, -BALLOON_PX / 2, BALLOON_PX, BALLOON_PX);
  ctx.restore();
  return true;
};

/**
 * The three balloon animals. They differ in the simulation only by speed and
 * by the giraffe's anchor, so the drawing is what makes them three things -
 * which is the whole of the distinction and is recorded as such in
 * DECISIONS.md.
 */
const drawBalloonAnimal = (
  ctx: CanvasRenderingContext2D,
  shot: Projectile,
  x: number,
  y: number,
  age: number,
  reducedMotion: boolean,
  art?: FrameCache,
): void => {
  if (drawBalloonArt(ctx, shot, x, y, age, reducedMotion, art)) return;
  ctx.fillStyle = BALLOON_SKIN;
  ctx.strokeStyle = BALLOON_SKIN;
  ctx.lineWidth = 4;
  ctx.lineCap = "round";

  if (shot.model === BalloonModel.GIRAFFE) {
    // The neck grows from where it was crafted to the tip, and the tip is the
    // projectile - so "hits when its tip reaches the body" is just the sweep.
    //
    // The anchor is placed RELATIVE to the drawn tip rather than at its own
    // world x, because this is called once per seam copy: using the absolute
    // anchor would draw the neck from one side of the world to the other on
    // the copy that straddles the seam.
    const fromX = x + wrappedPx(shot.anchorX - shot.x);
    const fromY = y - (shot.y - shot.anchorY) / SCALE;
    ctx.beginPath();
    ctx.moveTo(fromX, fromY);
    ctx.lineTo(x, y);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(x, y, 6, 0, Math.PI * 2);
    ctx.fill();
    // Two horns, so it is a giraffe rather than a lollipop.
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x - 2, y - 5);
    ctx.lineTo(x - 3, y - 9);
    ctx.moveTo(x + 2, y - 5);
    ctx.lineTo(x + 3, y - 9);
    ctx.stroke();
    return;
  }

  if (shot.model === BalloonModel.DOG) {
    // Hopping is drawn, not simulated: it travels straight (4.7.7).
    const hop = reducedMotion ? 0 : Math.abs(Math.sin(age * 0.25)) * 4;
    ctx.beginPath();
    ctx.ellipse(x, y - hop, 8, 5, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(x + 7, y - hop - 3, 4, 0, Math.PI * 2);
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x - 7, y - hop);
    ctx.lineTo(x - 11, y - hop - 3);
    ctx.stroke();
    return;
  }

  // The bird: a body and two wings that beat, or hold still.
  const beat = reducedMotion ? 0.5 : (Math.sin(age * 0.4) + 1) / 2;
  ctx.beginPath();
  ctx.ellipse(x, y, 7, 4, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x - 6, y - 3 - beat * 5);
  ctx.moveTo(x, y);
  ctx.lineTo(x + 6, y - 3 - beat * 5);
  ctx.stroke();
};

// --- The Ray Gun's ring (4.5.5, decision G) ----------------------------------

/** The weapon folder the Ray Gun's frames are delivered in. */
const RAY_GUN_ID = "ray_gun";
/** Green, the colour decision G names. The same green the pickup is drawn in. */
const RAY_GREEN = "#5CE8A0";
/**
 * How long an impact, a zap or a stuck star stays where it landed.
 *
 * Twelve frames, the sword's swing and the barrier's contact mark, and for the
 * same reason those two needed a number at all: a ring deals 5 damage and the
 * toughest enemy has five hit points, so what it strikes is usually defeated on
 * the frame it is struck, and a mark drawn only while something overlapped
 * would be drawn on no frame at all.
 */
const MARK_FRAMES = 12;
/** An impact's, a zap's or a stuck star's drawn size, in world pixels. */
const MARK_PX = 18;

/**
 * One ring, drawn at **exactly** the width that can hit it.
 *
 * `rayRingAcross` is the simulation's own function and the truncation in it is
 * the specification, not a rounding convenience: a renderer that rounded
 * instead would draw a ring one pixel wider than the one that hits on eight
 * frames in thirty, which is a hitbox the player cannot trust. So the drawn box
 * is that number and nothing else, and the art is scaled into it.
 *
 * No reduced-motion variant, because there is no animation to remove: the ring
 * grows because its hit box grows, and holding it still would be drawing a
 * hitbox that is not there.
 */
const drawRayRing = (
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  age: number,
  art?: FrameCache,
): void => {
  const across = rayRingAcross(age);
  const bolt = art?.frame(RAY_GUN_ID, "bolt") ?? null;
  if (bolt !== null) {
    drawFrame(ctx, bolt, x - across / 2, y - across / 2, across, across);
    return;
  }
  // A ring, not a disc: what grows is the edge, and the hollow centre is what
  // makes the growth readable as it crosses the screen.
  ctx.strokeStyle = RAY_GREEN;
  ctx.lineWidth = Math.max(1.5, across / 7);
  ctx.globalAlpha = 0.95;
  ctx.beginPath();
  ctx.arc(x, y, Math.max(1, across / 2 - ctx.lineWidth / 2), 0, Math.PI * 2);
  ctx.stroke();
  ctx.globalAlpha = 0.18;
  ctx.fillStyle = RAY_GREEN;
  ctx.fill();
  ctx.globalAlpha = 1;
};

/**
 * Which enemies a ray struck, and how hard, kept frame to frame.
 *
 * The splash is the Ray Gun's reason to exist - 5 to the target and 1 to every
 * other living enemy on screen - and none of it is in `SimState`: what the
 * state holds afterwards is each enemy's total damage. So the render layer
 * watches that total and marks the enemies whose damage went up, the same way
 * `render.ts` watches the destroyed set for debris. 5 or more is the strike and
 * draws `impact`; anything less is the splash and draws `zap`.
 *
 * **Only while the ray is the active weapon**, which bounds what this can
 * misread to one case: a faction projectile still in flight from before the
 * pickup can land during the window, and its damage would be marked in the
 * ray's style for a fifth of a second. The enemy really was hit; only the shape
 * of the mark is wrong, and the alternative - a per-enemy "hit on frame N"
 * field in the core - is simulation state added for a drawing.
 */
export class WeaponMarks {
  private readonly seen = new Map<number, number>();
  private readonly marks = new Map<number, { at: number; amount: number; weapon: Weapon }>();
  /**
   * Projectiles in the air, keyed by the frame they were fired on. That is a
   * unique key: the fastest weapon is one shot per twenty frames, so two
   * projectiles can never share a birthday.
   */
  private readonly flying = new Map<number, { x: number; y: number; kind: Weapon; model: number }>();
  /** Where projectiles stopped without hitting anything, and when. */
  private readonly ended: { x: number; y: number; at: number; kind: Weapon }[] = [];
  private frame = -1;

  forget(): void {
    this.seen.clear();
    this.marks.clear();
    this.flying.clear();
    this.ended.length = 0;
    this.frame = -1;
  }

  /** Called once per drawn frame, before the marks are drawn. */
  observe(state: SimState, column: Column): void {
    if (state.frame < this.frame) this.forget();
    this.frame = state.frame;

    // Which projectiles left the air this frame, and where they were when
    // they did. Taken **before** the damage scan, because a vanished
    // projectile is how a hit is attributed to the weapon that dealt it.
    const vanished = this.vanished(state);

    // **Every weapon, not only the Ray Gun.** An impact frame is drawn where
    // an enemy's damage went up, and the damage total is the only trace a hit
    // leaves in the state: `SimState` holds no "hit on frame N" per enemy, and
    // adding one would be simulation state added for a drawing.
    let struckThisFrame = false;
    for (let index = state.nextRow; index <= column.topIndex; index += 1) {
      const row = column.rowAt(index);
      if (row.enemy === null || row.type === PlatformType.SUMMIT) continue;
      const taken = column.enemyDamage(index);
      const before = this.seen.get(index);
      this.seen.set(index, taken);
      if (before === undefined || taken <= before) continue;
      this.marks.set(index, {
        at: state.frame,
        amount: taken - before,
        weapon: blameFor(row, state, vanished),
      });
      struckThisFrame = true;
    }

    // A projectile that vanished on a frame when nothing took damage stopped
    // without hitting anything - which is what `stuck` and `pop` draw.
    if (!struckThisFrame) {
      for (const gone of vanished) {
        this.ended.push({ x: gone.x, y: gone.y, at: state.frame, kind: gone.kind });
      }
    }
    while (this.ended.length > 0 && state.frame - (this.ended[0] as { at: number }).at >= MARK_FRAMES) {
      this.ended.shift();
    }
  }

  /**
   * Which projectiles have stopped since the last frame, and whether they
   * stopped on an enemy.
   *
   * A projectile that hits is removed on the frame it deals its damage, so a
   * disappearance with no damage anywhere on that frame is a projectile that
   * left the view or ran out of life - which is exactly the state
   * `ninja_stars/stuck` draws, and the one the balloons' `pop` draws when
   * nothing was struck.
   *
   * It is a heuristic in one case and worth saying so: two shots in the air,
   * one hitting and one expiring on the same frame, and the expiring one is
   * read as a hit. The cost is one missing `stuck` drawing in a case the
   * cooldowns make rare, against a per-projectile outcome field in the core.
   */
  private vanished(state: SimState): readonly Vanished[] {
    const live = new Set<number>();
    for (const shot of state.projectiles) {
      live.add(shot.born);
      this.flying.set(shot.born, {
        x: shot.x / SCALE,
        y: shot.y / SCALE + state.origin,
        kind: shot.kind,
        model: shot.model,
      });
    }
    const gone: Vanished[] = [];
    for (const [born, last] of [...this.flying].sort((a, b) => a[0] - b[0])) {
      if (live.has(born)) continue;
      this.flying.delete(born);
      gone.push({ x: last.x, y: last.y, kind: last.kind });
    }
    return gone;
  }

  /** The mark on this row, or null. */
  on(index: number, frame: number): { fresh: number; amount: number; weapon: Weapon } | null {
    const mark = this.marks.get(index);
    if (mark === undefined) return null;
    const age = frame - mark.at;
    if (age < 0 || age >= MARK_FRAMES) return null;
    return { fresh: age, amount: mark.amount, weapon: mark.weapon };
  }

  /** Projectiles that stopped without hitting, still worth drawing. */
  stopped(frame: number): readonly { x: number; y: number; at: number; kind: Weapon }[] {
    return this.ended.filter((end) => frame - end.at >= 0 && frame - end.at < MARK_FRAMES);
  }
}

/** A projectile that left the air this frame, and where it was. */
interface Vanished {
  readonly x: number;
  readonly y: number;
  readonly kind: Weapon;
}

/** How near a vanished projectile has to be to own a hit, in world pixels. */
const BLAME_RADIUS = 48;

/**
 * Which weapon dealt the damage an enemy took this frame (Phase 3E).
 *
 * Until 3E the answer was always `activeWeapon`, because only one weapon
 * could be firing. The **Tiny Witch fights alongside the faction weapon**
 * (4.5.7), so a frame can carry a hit from either, and her hits have to draw
 * her `sparkle` rather than a sword's `impact`.
 *
 * `SimState` says nothing about who hit what - the damage total is the only
 * trace a hit leaves, which is the rule the whole of `WeaponMarks` runs on -
 * so this reads it from the projectile that **stopped** on the enemy: a
 * projectile with no pierce is removed on the frame it deals its damage, and
 * its last position is where it struck. The nearest one within
 * `BLAME_RADIUS` owns the hit, and anything else falls back to the active
 * weapon, which is right for a melee swing, a Barrier pulse, a Crossbow bolt
 * still piercing, and the Ray Gun's splash.
 *
 * It is a heuristic, and the case it gets wrong is worth naming: two
 * projectiles of different weapons stopping on the same enemy on the same
 * frame costs one mark the wrong frame of art. The cooldowns make it rare and
 * the alternative is a per-hit field in the core.
 */
const blameFor = (row: Row, state: SimState, vanished: readonly Vanished[]): Weapon => {
  const fallback = activeWeapon(state);
  if (vanished.length === 0) return fallback;
  const body = enemyBody(row);
  if (body === null) return fallback;
  const box = enemyBoxFx(body, state, 0);
  const centreX = (box.left + box.right) / 2;
  const centreY = (box.top + box.bottom) / 2 / SCALE + state.origin;

  let best: Weapon | null = null;
  let bestDistance = BLAME_RADIUS;
  for (const gone of vanished) {
    const dx = Math.abs(wrappedPx(gone.x * SCALE - centreX));
    const dy = Math.abs(gone.y - centreY);
    const distance = dx + dy; // Manhattan: a comparison, not a measurement.
    if (distance > bestDistance) continue;
    best = gone.kind;
    bestDistance = distance;
  }
  return best ?? fallback;
};

/**
 * The mark every weapon leaves on an enemy it damaged.
 *
 * Placed on the enemy's own body box, from `enemyBoxFx`, for the reason the
 * barrier's contact mark is: a drawn hitbox and a real one computed twice will
 * eventually disagree.
 *
 * **One frame per weapon, with the Ray Gun's split in two** (Phase 3D
 * milestone 1). Each faction weapon draws its own `impact`; the ray draws
 * `impact` on the enemy its ring struck and `zap` on the ones its splash
 * reached, told apart by how much damage landed, because 5 is the ring and 1
 * is the splash. The Barrier is left out: it has its own contact mark, drawn
 * at the point of the circle that was touched rather than at the body's
 * centre, and that is a better drawing of what happened.
 */
const drawHitMarks = (
  ctx: CanvasRenderingContext2D,
  state: SimState,
  column: Column,
  worldTop: number,
  marks: WeaponMarks,
  art?: FrameCache,
): void => {
  for (let index = state.nextRow; index <= column.topIndex; index += 1) {
    const row = column.rowAt(index);
    if (row.enemy === null || row.type === PlatformType.SUMMIT) continue;
    const mark = marks.on(index, state.frame);
    if (mark === null) continue;
    if (mark.weapon === Weapon.BARRIER || mark.weapon === Weapon.NONE) continue;
    const body = enemyBody(row);
    if (body === null) continue;

    // Only the ray has two marks; every other weapon has one, and its whole
    // hit is a strike.
    const ray = mark.weapon === Weapon.RAY_GUN;
    const struck = !ray || mark.amount >= RAY_GUN_DAMAGE;
    // The Tiny Witch's hit is a `sparkle` rather than an `impact`, which is
    // the frame she delivered for it (4.5.7).
    const frame =
      mark.weapon === Weapon.TINY_WITCH ? "sparkle" : struck ? "impact" : "zap";
    const drawn = artOf(art, mark.weapon, frame);
    const fade = 1 - mark.fresh / MARK_FRAMES;
    const size = struck ? MARK_PX : MARK_PX * 0.7;

    for (const offset of seamOffsets) {
      const box = enemyBoxFx(body, state, offset);
      const centreX = (box.left + box.right) / 2 / SCALE;
      if (centreX < -size || centreX > WORLD_W + size) continue;
      const centreY = (box.top + box.bottom) / 2 / SCALE + state.origin - worldTop;

      ctx.globalAlpha = fade;
      if (drawn !== null) {
        drawFrame(ctx, drawn, centreX - size / 2, centreY - size / 2, size, size);
      } else {
        ctx.strokeStyle = ray ? RAY_GREEN : PALETTE.cut;
        ctx.lineWidth = struck ? 2.5 : 1.5;
        ctx.beginPath();
        ctx.arc(centreX, centreY, size / 2, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
      break; // One mark per enemy, however many seam copies are on screen.
    }
  }
};

/**
 * What a projectile leaves behind when it stops without hitting anything
 * (Phase 3D milestone 1).
 *
 * `ninja_stars/stuck` is a star embedded where it landed, which is the frame
 * the brief asks for "when a star leaves the view or ends its life";
 * `snowball/stuck` is the same moment for the Snowball, which is why both are
 * in `THROWN`. The balloons' `pop` is that moment for an animal that reached
 * nothing. The other weapons delivered no such frame and draw nothing, which
 * is what they did before.
 */
const drawStopped = (
  ctx: CanvasRenderingContext2D,
  state: SimState,
  worldTop: number,
  marks: WeaponMarks,
  art?: FrameCache,
): void => {
  for (const end of marks.stopped(state.frame)) {
    // Neither the Crossbow nor the Tiny Witch delivered a frame for this, so
    // neither draws anything - which is what four of the six faction weapons
    // already do.
    const name = THROWN.has(end.kind) ? "stuck" : end.kind === Weapon.BALLOON ? "pop" : null;
    if (name === null) continue;
    const drawn = artOf(art, end.kind, name);
    if (drawn === null) continue;
    const fade = 1 - (state.frame - end.at) / MARK_FRAMES;
    const y = end.y - worldTop;
    ctx.globalAlpha = fade;
    atSeams(end.x, (at) => {
      drawFrame(ctx, drawn, at - MARK_PX / 2, y - MARK_PX / 2, MARK_PX, MARK_PX);
    });
    ctx.globalAlpha = 1;
  }
};

/**
 * The flash at the climber's hands when the ray fires.
 *
 * `slotAction` rather than `action`: the faction weapon's cooldown keeps
 * running while the ray is held (4.5.5), so `action` is describing an
 * activation of a weapon that is not firing.
 */
const drawRayMuzzle = (
  ctx: CanvasRenderingContext2D,
  state: SimState,
  x: number,
  y: number,
  reducedMotion: boolean,
  art?: FrameCache,
): void => {
  const age = state.slotAction;
  if (age < 0 || age >= MUZZLE_FRAMES) return;
  const fade = reducedMotion ? 0.7 : 1 - age / MUZZLE_FRAMES;
  const flash = art?.frame(RAY_GUN_ID, "muzzle") ?? null;
  const at = x + state.facing * (PLAYER_HALF_W + 2);
  if (flash !== null) {
    const size = 10 + fade * 6;
    ctx.globalAlpha = 0.9 * fade + 0.1;
    drawFrame(ctx, flash, at - size / 2, y - 4 - size / 2, size, size);
    ctx.globalAlpha = 1;
    return;
  }
  ctx.fillStyle = RAY_GREEN;
  ctx.globalAlpha = 0.8 * fade;
  ctx.beginPath();
  ctx.arc(at, y - 4, 4 + fade * 5, 0, Math.PI * 2);
  ctx.fill();
  ctx.globalAlpha = 1;
};

// --- The sword ---------------------------------------------------------------

/**
 * Which of the three delivered arc frames this moment of the swing is.
 *
 * The swing is twelve frames and the art is three crescents, so each one
 * holds four: `arc_start` is the blade coming round, `arc_full` the widest
 * part of the sweep, `arc_end` the follow-through. Split evenly rather than
 * weighted, because the arc table itself is one segment a frame.
 */
export const swordFrame = (age: number): string => {
  if (age < SWORD_SWING / 3) return "arc_start";
  if (age < (SWORD_SWING * 2) / 3) return "arc_full";
  return "arc_end";
};

/** How far across the climber the drawn crescent reaches: the sword's reach. */
const ARC_PX = SWORD_REACH;

/**
 * The swing, from `arc_start`, `arc_full` and `arc_end` (Phase 3D milestone
 * 1), mirrored with facing.
 *
 * The crescent is drawn into a box one reach across, centred on the climber,
 * so the drawn sweep covers the same radius `combat.ts` tests - the arc table
 * is 42 px from the hands in every direction, and a crescent drawn any wider
 * would promise reach the blade has not got.
 *
 * Returns false when the frame has not arrived, and the procedural trail
 * below is drawn instead.
 */
const drawSwordArt = (
  ctx: CanvasRenderingContext2D,
  state: SimState,
  x: number,
  y: number,
  art?: FrameCache,
): boolean => {
  const frame = artOf(art, Weapon.SWORD, swordFrame(state.action));
  if (frame === null) return false;
  ctx.save();
  ctx.translate(x, y);
  // The art is drawn for a right-handed swing; a left-facing one is the same
  // crescent mirrored, so there is one drawing rather than two to keep in step.
  if (state.facing < 0) ctx.scale(-1, 1);
  drawFrame(ctx, frame, -ARC_PX, -ARC_PX, ARC_PX * 2, ARC_PX * 2);
  ctx.restore();
  return true;
};

/**
 * The swing's trail: the arc already swept, fading behind the leading edge.
 *
 * Drawn from the same table `combat.ts` tests against and offset the same way,
 * so the bright edge is exactly where the blade is this frame.
 */
const drawSword = (
  ctx: CanvasRenderingContext2D,
  state: SimState,
  x: number,
  y: number,
  reducedMotion: boolean,
  art?: FrameCache,
): void => {
  const i = state.action;
  if (i < 0 || i >= SWORD_SWING) return;
  if (drawSwordArt(ctx, state, x, y, art)) return;

  const point = (index: number): [number, number] => {
    const arc = SWORD_ARC[Math.max(0, Math.min(SWORD_SWING, index))] as readonly [number, number];
    return [x + state.facing * arc[0], y + arc[1]];
  };

  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  // Reduced motion draws the whole swept arc once, at one weight, rather than
  // a stack of fading segments.
  const from = reducedMotion ? 0 : Math.max(0, i - 4);
  for (let segment = from; segment <= i; segment += 1) {
    const fade = reducedMotion ? 0.5 : (segment - from + 1) / (i - from + 1);
    const [x0, y0] = point(segment);
    const [x1, y1] = point(segment + 1);
    ctx.globalAlpha = 0.25 + fade * 0.6;
    ctx.strokeStyle = STEEL;
    ctx.lineWidth = SWORD_BLADE * (0.5 + fade * 0.5);
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;

  // The blade itself, from the climber's hands to the leading edge.
  const [tipX, tipY] = point(i + 1);
  ctx.strokeStyle = PALETTE.bit;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(tipX, tipY);
  ctx.stroke();
};

// --- The barrier -------------------------------------------------------------

/** The weapon folder the barrier's frames are delivered in. */
const BARRIER_ID = "barrier";
/** Frames the circle appears over, and frames it goes out over. */
const BARRIER_RISE = 6;
const BARRIER_FADE = 20;
/** The contact flash's drawn size, in world pixels. */
const CONTACT_PX = 20;
/**
 * How long a contact mark stays after the hit that caused it.
 *
 * It has to outlive the hit, because the hit kills: the barrier deals 100
 * damage and the toughest enemy has five hit points, so an enemy that touches
 * the ring is defeated on the frame it touches it. A mark drawn only while
 * something is overlapping would therefore be drawn on no frame at all - which
 * is how this number came to exist rather than being chosen.
 *
 * Twelve frames, a fifth of a second, matches the sword's swing: long enough
 * to see where the ring was struck, short enough not to linger over a body
 * that is already fading.
 */
const CONTACT_FRAMES = 12;

/**
 * Which of the three circle frames this moment of the window is.
 *
 * `activate` on the first frames and `fading` on the last, so the window has a
 * beginning and an end that can be read from one frame rather than inferred
 * from two. `barrier_ring` holds the middle - which is almost the whole of it:
 * 154 of the 180 frames.
 *
 * `barrier_opaque` and `barrier_glass` are deliberately never asked for. The
 * art arrived as three readings of the same circle because amendment 4.7.5
 * went back and forth on which it should be, and v1.2 settled on the ring; the
 * pipeline still accepts and builds all three, so the choice can be changed by
 * editing this one line rather than by redelivering art.
 */
export const barrierFrame = (age: number): string => {
  if (age < BARRIER_RISE) return "activate";
  if (age >= BARRIER_ACTIVE - BARRIER_FADE) return "fading";
  return "barrier_ring";
};

/**
 * The Monk's barrier, drawn at the **true 56 px radius** (amendment 4.7.5,
 * v1.2) around the character's own attack pose.
 *
 * The edge is the point rather than decoration. The radius is what decides
 * whether an enemy takes 100 damage and whether the climber is protected, so a
 * player who cannot see where it ends cannot use the mechanic. The delivered
 * `barrier_ring` is drawn into a box `BARRIER_RADIUS` across from the
 * climber's centre - the circle `circleHitsBox` tests, not an artist's idea of
 * one - and until that art arrives the procedural glow stands in, the same
 * art-optional rule everything else under `scene/` follows.
 */
const drawBarrier = (
  ctx: CanvasRenderingContext2D,
  state: SimState,
  column: Column,
  x: number,
  y: number,
  worldTop: number,
  reducedMotion: boolean,
  art?: FrameCache,
): void => {
  const age = state.action;
  if (age < 0 || age >= BARRIER_ACTIVE) return;

  // Fading in over the first few frames and out over the last twenty, so the
  // window has a visible beginning and a visible end. The art's own activate
  // and fading frames carry that too; the ramp keeps either reading smooth.
  const rise = Math.min(1, (age + 1) / BARRIER_RISE);
  const fall = Math.min(1, (BARRIER_ACTIVE - age) / BARRIER_FADE);
  const pulse = reducedMotion ? 1 : 0.85 + Math.sin(age * 0.12) * 0.15;
  const strength = rise * fall * pulse;

  const ring = art?.frame(BARRIER_ID, barrierFrame(age)) ?? null;

  atSeams(x, (at) => {
    if (ring !== null) {
      ctx.globalAlpha = strength;
      drawFrame(
        ctx,
        ring,
        at - BARRIER_RADIUS,
        y - BARRIER_RADIUS,
        BARRIER_RADIUS * 2,
        BARRIER_RADIUS * 2,
      );
      ctx.globalAlpha = 1;
      return;
    }

    const glow = ctx.createRadialGradient(at, y, BARRIER_RADIUS * 0.25, at, y, BARRIER_RADIUS);
    glow.addColorStop(0, `rgba(255, 209, 92, ${0.1 * strength})`);
    glow.addColorStop(0.72, `rgba(255, 209, 92, ${0.16 * strength})`);
    glow.addColorStop(1, "rgba(255, 209, 92, 0)");
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(at, y, BARRIER_RADIUS, 0, Math.PI * 2);
    ctx.fill();

    // A thin edge at exactly the radius, so the reach can be judged and not
    // merely felt.
    ctx.strokeStyle = GOLD;
    ctx.globalAlpha = 0.5 * strength;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(at, y, BARRIER_RADIUS - 1, 0, Math.PI * 2);
    ctx.stroke();
    ctx.globalAlpha = 1;
  });

  drawBarrierContacts(ctx, state, column, worldTop, strength, art);
};

/**
 * A flash where an enemy met the circle.
 *
 * The point is the point of the enemy's body nearest the climber's centre,
 * which is the same point `circleHitsBox` measures to when it decides the
 * barrier reaches - so the mark is on the pixel that took the damage rather
 * than somewhere near it. The box comes from `enemyBoxFx`, the core's own, for
 * the same reason the sword's trail comes from `SWORD_ARC`: a drawn hitbox and
 * a real one computed twice will eventually disagree.
 *
 * **An enemy is marked while it overlaps, and for `CONTACT_FRAMES` after this
 * activation defeated it.** The second clause is the one that matters: a single
 * barrier pulse deals 100 damage, so whatever touches the ring is defeated on
 * the frame it touches, and an overlap-only rule would draw this on no frame
 * at all. `wasHitBy` keys the mark to **this** activation, so a body left over
 * from an earlier one is not marked again.
 *
 * This is the one place the weapon layer reads the column. It decides nothing:
 * the damage was dealt by `barrierPulse` before this frame was handed here.
 */
const drawBarrierContacts = (
  ctx: CanvasRenderingContext2D,
  state: SimState,
  column: Column,
  worldTop: number,
  strength: number,
  art?: FrameCache,
): void => {
  const flash = art?.frame(BARRIER_ID, "contact") ?? null;
  const radiusFx = BARRIER_RADIUS * SCALE;
  // The same key `barrierPulse` marked the hit under - and it is **one less**
  // than the obvious arithmetic. `fight` runs at frame F and takes
  // `F - action`; `step` then increments the frame, so by the time the
  // renderer sees this state the frame is F + 1 and the naive difference names
  // an activation that never happened. Getting it wrong is silent: `wasHitBy`
  // simply never matches and no mark is ever drawn.
  const actionStart = state.frame - 1 - state.action;

  for (let index = state.nextRow; index <= column.topIndex; index += 1) {
    if (column.isDestroyed(index)) continue;
    const row = column.rowAt(index);
    if (row.enemy === null || row.type === PlatformType.SUMMIT) continue;
    const body = enemyBody(row);
    if (body === null) continue;

    // Struck by this activation and still worth marking, or still standing in
    // the circle - the second being the case where an enemy survived the hit.
    const struck = column.enemyDefeated(index);
    const fresh =
      struck !== undefined &&
      column.wasHitBy(index, actionStart) &&
      state.frame - struck < CONTACT_FRAMES;
    if (!fresh && column.isEnemyDefeated(index)) continue;

    for (const offset of seamOffsets) {
      const box = enemyBoxFx(body, state, offset);
      // A fresh kill is marked whether or not the climber is still beside it:
      // the body does not move, the climber does, and the mark belongs to the
      // moment of the hit rather than to where the ring is now.
      if (!fresh && !circleHitsBox(state.x, state.y, radiusFx, box)) continue;

      // The nearest point of the box to the climber: where the two meet.
      const nearestX = Math.min(Math.max(state.x, box.left), box.right) / SCALE;
      const nearestYFx = Math.min(Math.max(state.y, box.top), box.bottom);
      const nearestY = nearestYFx / SCALE + state.origin - worldTop;

      if (flash !== null) {
        ctx.globalAlpha = strength;
        drawFrame(
          ctx,
          flash,
          nearestX - CONTACT_PX / 2,
          nearestY - CONTACT_PX / 2,
          CONTACT_PX,
          CONTACT_PX,
        );
        ctx.globalAlpha = 1;
      } else {
        ctx.fillStyle = GOLD;
        ctx.globalAlpha = 0.55 * strength;
        ctx.beginPath();
        ctx.arc(nearestX, nearestY, CONTACT_PX / 3, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 1;
      }
      break; // One mark per enemy, however many seam copies overlap.
    }
  }
};

// --- Crafting, muzzles and impacts -------------------------------------------

/** The Clown's sixty frames of work, as a balloon growing in their hands. */
const drawCraft = (
  ctx: CanvasRenderingContext2D,
  state: SimState,
  x: number,
  y: number,
): void => {
  const age = state.action;
  if (age < 0 || age >= BALLOON_CRAFT) return;
  const grown = (age + 1) / BALLOON_CRAFT;
  ctx.fillStyle = BALLOON_SKIN;
  ctx.globalAlpha = 0.9;
  ctx.beginPath();
  ctx.ellipse(
    x + state.facing * (PLAYER_HALF_W - 2),
    y - PLAYER_HALF_H * 0.2,
    3 + grown * 7,
    3 + grown * 5,
    0,
    0,
    Math.PI * 2,
  );
  ctx.fill();
  ctx.globalAlpha = 1;
};

/** How big the held weapon is drawn, across, in world pixels. */
const HELD_PX = 20;
/** The muzzle flash's drawn size, in world pixels. */
const MUZZLE_PX = 16;

/**
 * Which frame of a weapon is in the climber's hand this frame (Phase 3D
 * milestone 1, decision E).
 *
 * Most weapons have one: `held`. The **Flintlock is the exception**, and it is
 * an exception about the art rather than about the weapon: its `muzzle_1` and
 * `muzzle_2` frames are the whole pistol firing, not a flash on its own, so
 * they are the held art during the shot rather than something drawn over it.
 * `muzzle_1` is the flash and `muzzle_2` the smoke, split evenly across the
 * eight frames the action lasts.
 *
 * The Agent Pistol's `muzzle` is a flash with no gun in it, so it is drawn
 * over the held pistol instead - see `drawMuzzle`.
 */
const heldFrame = (state: SimState, weapon: Weapon): string => {
  // **The Crossbow's `unloaded` is its cooldown, drawn** (v1.5, decision E):
  // `held` shows the loaded bow whenever it is ready to fire and `unloaded`
  // the empty one for the 150 frames it is not, so the readiness the fire
  // button already sweeps is legible on the weapon itself. Nothing in the
  // simulation changes for it - the frame is chosen from the cooldown the
  // weapon slot already keeps.
  if (weapon === Weapon.CROSSBOW) return state.slotCooldown > 0 ? "unloaded" : "held";
  if (weapon !== Weapon.FLINTLOCK) return "held";
  const age = state.action;
  if (age < 0 || age >= MUZZLE_FRAMES) return "held";
  return age < MUZZLE_FRAMES / 2 ? "muzzle_1" : "muzzle_2";
};

/**
 * Where the climber's hand is this frame, and how the figure is being drawn.
 *
 * `Renderer.drawPlayer` owns all of this - the squash, the lean and the
 * sprite's own placement - so it hands it over rather than being asked for it
 * piecemeal. Everything is in the **local space of the climber's draw**: the
 * origin is the point `drawPlayer` translates to (the centre of the collision
 * box, on its lower edge) and the lean is already applied to it.
 */
export interface HandPlacement {
  /** The hand, in world px from the collision box's top-left, facing right. */
  readonly gripX: number;
  readonly gripY: number;
  /** The angle the weapon leaves the hand at, radians clockwise. */
  readonly gripAngle: number;
  /** The sprite's own centre line, in world px from the box's left edge. */
  readonly centreFromBox: number;
  /** The lean `drawPlayer` applied, in radians. */
  readonly lean: number;
  /** Horizontal and vertical scale from the squash. */
  readonly scaleX: number;
  readonly stretch: number;
}

/**
 * The weapon in the climber's hand, whenever it is equipped (decision E), and
 * **in the hand** since decision J.
 *
 * **Not only while attacking**, which is the whole of decision E: a climber
 * carrying a sword should be seen to be carrying a sword.
 *
 * **It sits where the hand is.** Until decision J it was drawn at a fixed
 * offset from the collision box - `facing * (PLAYER_HALF_W - 4)` - which is a
 * point beside the climber and not a point on them; on the Secret Agent the
 * pistol floated in front of the suit. Now the pose states where its hand is
 * and the weapon's art states where a hand closes on it, and the two points
 * are put together. Both come from the manifests, so nothing here is per
 * character and nothing is nudged.
 *
 * **Mirrored with facing.** The character sprite is never mirrored - it leans
 * instead (`Renderer.drawPlayer`) - so facing left mirrors the grip about the
 * sprite's own centre line and negates the angle, which puts the weapon in
 * the other hand, and flips the weapon art with it.
 *
 * **Nothing is drawn when the pose has no grip.** That is decision J's "where
 * a pose shows no free hand, hide the held weapon in that pose rather than
 * let it float": the summit pose has none, and Millhouse has none in any pose
 * because both his hands are full.
 *
 * **Suppressed while the attack pose is showing**, because every character
 * delivered draws its own weapon into that pose - a flintlock firing, a sword
 * overhead, a pistol with its flash, a star in the hand, a half-made balloon
 * animal - and a second weapon drawn over it is two weapons.
 *
 * The Monk is not here at all: the Meditation Barrier is not an object, has no
 * `held` frame, and the Monk's attack pose is the barrier itself.
 */
export const drawHeldWeapon = (
  ctx: CanvasRenderingContext2D,
  state: SimState,
  x: number,
  y: number,
  attacking: boolean,
  art?: FrameCache,
  hand?: HandPlacement | null,
): void => {
  const weapon = activeWeapon(state);
  if (weapon === Weapon.NONE || weapon === Weapon.BARRIER) return;
  if (attacking) return;
  if (!hand) return;
  const frame = artOf(art, weapon, heldFrame(state, weapon));
  if (frame === null) return;

  const id = WEAPON_ART_ID[weapon];
  const grip = id === undefined ? { x: 0.5, y: 0.5 } : (art?.grip(id) ?? { x: 0.5, y: 0.5 });

  // The hand, in the local space `drawPlayer` draws the sprite in: x from the
  // sprite's own centre line so that mirroring is a negation, y from the
  // collision box's lower edge, which is the origin that pivot sits on.
  const fromCentre = (hand.gripX - hand.centreFromBox) * hand.scaleX;
  const aboveFeet = (hand.gripY - 2 * PLAYER_HALF_H) * hand.stretch;
  const side = state.facing < 0 ? -1 : 1;
  const feet = y + PLAYER_HALF_H;

  atSeams(x, (centre) => {
    ctx.save();
    ctx.translate(centre, feet);
    if (hand.lean !== 0) ctx.rotate(hand.lean);
    ctx.translate(side * fromCentre, aboveFeet);
    ctx.rotate(side * hand.gripAngle);
    if (side < 0) ctx.scale(-1, 1);
    drawFrame(ctx, frame, -grip.x * HELD_PX, -grip.y * HELD_PX, HELD_PX, HELD_PX);
    ctx.restore();
  });
};

/**
 * A short flash at the climber's hands for the frames after a shot.
 *
 * `agent_pistol/muzzle` is a flash with no gun in it, so it is drawn over
 * whatever is in the hand. The Flintlock has no flash of its own: its two
 * muzzle frames are the pistol firing, and `heldFrame` draws them as the held
 * art. Ninja Stars and the Sword have no muzzle at all, and get the
 * procedural spark they always had.
 */
const drawMuzzle = (
  ctx: CanvasRenderingContext2D,
  state: SimState,
  x: number,
  y: number,
  reducedMotion: boolean,
  art?: FrameCache,
): void => {
  const age = state.action;
  if (age < 0 || age >= MUZZLE_FRAMES) return;
  const fade = reducedMotion ? 0.7 : 1 - age / MUZZLE_FRAMES;
  const weapon = activeWeapon(state);
  const flash = weapon === Weapon.AGENT_PISTOL ? artOf(art, weapon, "muzzle") : null;
  const at = x + state.facing * (PLAYER_HALF_W - 1);
  if (flash !== null) {
    const size = MUZZLE_PX * (0.7 + fade * 0.3);
    ctx.globalAlpha = 0.9 * fade + 0.1;
    drawFrame(ctx, flash, at - size / 2, y - 4 - size / 2, size, size);
    ctx.globalAlpha = 1;
    return;
  }
  ctx.fillStyle = PALETTE.cut;
  ctx.globalAlpha = 0.75 * fade;
  ctx.beginPath();
  ctx.arc(at, y - 4, 4 + fade * 4, 0, Math.PI * 2);
  ctx.fill();
  ctx.globalAlpha = 1;
};

// --- The whole weapon layer --------------------------------------------------

/**
 * Everything the weapon draws, in one pass over the player's position.
 *
 * Called after the platforms and before the player, so a projectile passes in
 * front of a rung and behind the climber - which matches the simulation, where
 * a projectile ignores platforms entirely and is fired from the climber.
 */
export const drawWeapon = (
  ctx: CanvasRenderingContext2D,
  state: SimState,
  column: Column,
  playerX: number,
  playerScreenY: number,
  worldTop: number,
  reducedMotion: boolean,
  art?: FrameCache,
  marks?: WeaponMarks,
): void => {
  // **Every weapon's marks, not only the ray's.** `observe` has to run once a
  // frame whatever is equipped, or a damage total would jump while the ray
  // was not in hand and the next hit would be measured against the wrong
  // number - which is a mark drawn for damage that was dealt minutes ago.
  if (marks !== undefined) {
    marks.observe(state, column);
    drawHitMarks(ctx, state, column, worldTop, marks, art);
    drawStopped(ctx, state, worldTop, marks, art);
  }

  for (const shot of state.projectiles) {
    const x = shot.x / SCALE;
    // `shot.y` is an offset from the same origin the player's is, so the
    // world position is origin + offset and the screen position takes the
    // camera off that.
    const y = shot.y / SCALE + state.origin - worldTop;
    const age = state.frame - shot.born;
    atSeams(x, (at) => {
      drawProjectile(ctx, shot, at, y, age, reducedMotion, art);
    });
  }

  // **The active weapon, not the faction's.** A Ray Gun in the ability slot
  // displaces the faction weapon for 900 frames (4.5.5), and what is drawn has
  // to be what is firing - a Monk holding a ray has no Barrier, and drawing one
  // would be drawing protection that is not there.
  const weapon = activeWeapon(state);

  if (weapon === Weapon.RAY_GUN) {
    atSeams(playerX, (at) => {
      drawRayMuzzle(ctx, state, at, playerScreenY, reducedMotion, art);
    });
    return;
  }

  if (weapon === Weapon.SWORD) {
    atSeams(playerX, (at) => {
      drawSword(ctx, state, at, playerScreenY, reducedMotion, art);
    });
  } else if (weapon === Weapon.BARRIER) {
    drawBarrier(ctx, state, column, playerX, playerScreenY, worldTop, reducedMotion, art);
  } else if (weapon === Weapon.BALLOON) {
    atSeams(playerX, (at) => {
      drawCraft(ctx, state, at, playerScreenY);
    });
  } else if (weapon === Weapon.CROSSBOW) {
    // **No muzzle.** A crossbow does not flash, and it does not need one: the
    // feedback for a shot is the `unloaded` frame that replaces `held` for
    // the whole cooldown (v1.5, decision E), which is a second of empty bow
    // rather than eight frames of spark.
  } else if (weapon !== Weapon.NONE) {
    atSeams(playerX, (at) => {
      drawMuzzle(ctx, state, at, playerScreenY, reducedMotion, art);
    });
  }
};

// --- The weapon on the HUD ---------------------------------------------------

/**
 * The weapon icon's box on the HUD, and where it sits.
 *
 * **Below the altitude readout, not over it** (the desktop panels brief, item
 * 6). It used to sit at (10, 40), which is inside the readout: the number is
 * drawn from x 16 with a 46 px face on a baseline of 56, so its digits cover
 * y 22 to 56 - and the icon was under the second digit of "16 m" from the
 * first metre of every climb. The owner saw a weapon icon with a number
 * printed through it.
 *
 * The three things in the top-left corner are now a column, left-aligned on
 * the readout's own x: the number (to y 56), this icon (y 64 to 86 with its
 * cooldown bar to 90), and the power-up row below it (y 98). Nothing here
 * depends on how many digits the number has, so one metre and four thousand
 * look the same, at every screen size - the HUD is drawn in world pixels and
 * scales with the column.
 */
const WEAPON_HUD_BOX = 22;
const WEAPON_HUD_X = 16;
const WEAPON_HUD_Y = 64;

/**
 * The equipped weapon's icon, with how ready it is to fire (Phase 3D
 * milestone 1).
 *
 * This is where `icon` is shown. Every weapon delivered one and the brief
 * asks for every frame to be mapped to the state that shows it; a weapon's
 * icon shows the state "this is what you are carrying", which nothing on
 * screen said before - the fire button's sweep said *when* it would fire but
 * never *what*.
 *
 * It is the **active** weapon, so a Ray Gun in the ability slot shows the ray
 * rather than the faction's (4.5.5), and the sweep is the one that button
 * will spend. The sweep follows `statsOf(weapon).cooldown`, so the Barrier's
 * new 300-frame cycle needs nothing here.
 */
export const drawWeaponHud = (
  ctx: CanvasRenderingContext2D,
  state: SimState,
  art?: FrameCache,
): void => {
  const weapon = activeWeapon(state);
  if (weapon === Weapon.NONE) return;
  const icon = artOf(art, weapon, "icon");

  const left = WEAPON_HUD_X;
  const top = WEAPON_HUD_Y;
  ctx.globalAlpha = 0.85;
  if (icon !== null) {
    drawFrame(ctx, icon, left, top, WEAPON_HUD_BOX, WEAPON_HUD_BOX);
  } else {
    ctx.strokeStyle = PALETTE.bit;
    ctx.lineWidth = 1;
    ctx.strokeRect(left + 0.5, top + 0.5, WEAPON_HUD_BOX - 1, WEAPON_HUD_BOX - 1);
  }
  ctx.globalAlpha = 1;

  // How much of the cooldown has been paid back, as a bar under the icon.
  // A bar rather than the abilities' ring, so the two readouts cannot be
  // mistaken for one another at a glance.
  const total = statsOf(weapon).cooldown;
  const left_ = weapon === slotWeapon(state) ? state.slotCooldown : state.cooldown;
  const ready = total <= 0 || left_ <= 0 ? 1 : Math.max(0, Math.min(1, 1 - left_ / total));
  ctx.fillStyle = PALETTE.void;
  ctx.globalAlpha = 0.5;
  ctx.fillRect(left, top + WEAPON_HUD_BOX + 2, WEAPON_HUD_BOX, 2);
  ctx.globalAlpha = 1;
  ctx.fillStyle = ready >= 1 ? GOLD : PALETTE.bit;
  ctx.fillRect(left, top + WEAPON_HUD_BOX + 2, WEAPON_HUD_BOX * ready, 2);
};

// --- The weapon-ready icon (4.7.2, v1.6, decision E) -------------------------

/**
 * Draws the icon of the weapon **pressing fire would use now** into its own
 * little canvas, and says whether it drew anything.
 *
 * This is the one place in the render layer that draws outside the world
 * canvas, and it is deliberate: decision E puts the icon in the centre fire
 * control, which is a DOM button over the letterboxed world, and the icon
 * must not cover the play area. The weapon art is a bitmap cache this module
 * already owns, so the alternative - teaching the DOM to load weapon frames
 * by URL - would be a second loader for the same files.
 *
 * **Drawing only, and nothing but the icon.** How ready the weapon is, where
 * the icon sits and whether it pulses are the caller's: `main.ts` owns the
 * element, and 40% against full opacity is CSS. What this owns is which
 * weapon, and the art for it.
 *
 * It reports **what it drew**: "art" once the weapon's icon frame has
 * loaded, "placeholder" while it has not - the frames arrive asynchronously,
 * so the caller redraws until the real one is there - and "none" for
 * `Weapon.NONE`, which leaves the fire control showing its own star glyph.
 */
export type ReadyIcon = "art" | "placeholder" | "none";

export const drawReadyIcon = (
  canvas: HTMLCanvasElement,
  weapon: Weapon,
  art?: FrameCache,
): ReadyIcon => {
  const ctx = canvas.getContext("2d");
  if (ctx === null) return "none";
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (weapon === Weapon.NONE) return "none";

  const icon = artOf(art, weapon, "icon");
  const size = Math.min(canvas.width, canvas.height);
  if (icon !== null) {
    ctx.imageSmoothingEnabled = false;
    drawFrame(ctx, icon, (canvas.width - size) / 2, (canvas.height - size) / 2, size, size);
    return "art";
  }

  // No art yet, or none delivered: the same outline `drawWeaponHud` falls
  // back to, so the control still says "this is what you are carrying" while
  // the frames are still loading.
  ctx.strokeStyle = PALETTE.cut;
  ctx.lineWidth = 2;
  const inset = size * 0.2;
  ctx.strokeRect(
    (canvas.width - size) / 2 + inset,
    (canvas.height - size) / 2 + inset,
    size - inset * 2,
    size - inset * 2,
  );
  return "placeholder";
};

// --- The Tiny Witch, hovering (4.5.7, v1.5, decision F) ----------------------

/** Frames between her two hover frames, so the pair reads as hovering. */
const WITCH_BEAT = 10;

/**
 * The companion beside the climber.
 *
 * **Drawn behind them**, which is why this is its own exported function
 * called before the player rather than a branch inside `drawWeapon`: the
 * climber is the one thing on screen the player is tracking, and a witch
 * drawn over their head would compete with it.
 *
 * Her frames, and the state that shows each one (the mapping the brief asks
 * for):
 *
 * | Frame | Drawn when |
 * |---|---|
 * | `hover_1`, `hover_2` | Alternating every ten frames, which is her idle |
 * | `cast` | For the frames of `slotAction`, which is while she is firing |
 * | `beam` | Her shot in flight, rotated to its heading (`drawProjectile`) |
 * | `sparkle` | On an enemy whose damage she dealt (`drawHitMarks`) |
 * | `icon` | The HUD's weapon slot (`scene/powerups.ts`) |
 *
 * **She is drawn where the simulation says she is**, from `witchX`/`witchY`,
 * which is the same pair her shots leave from - so a beam that appears to
 * come out of thin air would be a bug in one place rather than a discrepancy
 * between two. She is not mirrored with the facing: she turns to look at the
 * climber, so the delivered art reads the same on either side, and mirroring
 * would flip the hat.
 *
 * **Reduced motion** holds `hover_1` instead of alternating, and keeps the
 * cast: the cast is information - she is firing - and the beat is decoration.
 */
export const drawWitch = (
  ctx: CanvasRenderingContext2D,
  state: SimState,
  worldTop: number,
  reducedMotion: boolean,
  art?: FrameCache,
): void => {
  if (!witchHovering(state)) return;

  const casting = state.slotAction >= 0 && state.slotAction < MUZZLE_FRAMES;
  const beat = reducedMotion || Math.floor(state.frame / WITCH_BEAT) % 2 === 0;
  const name = casting ? "cast" : beat ? "hover_1" : "hover_2";
  const frame =
    artOf(art, Weapon.TINY_WITCH, name) ?? artOf(art, Weapon.TINY_WITCH, "hover_1");

  const x = witchX(state) / SCALE;
  const y = witchY(state) / SCALE + state.origin - worldTop;
  const size = WITCH_DRAW_PX;

  atSeams(x, (at) => {
    if (frame !== null) {
      drawFrame(ctx, frame, at - size / 2, y - size / 2, size, size);
      return;
    }
    // No art: a hat over a broom, in her own violet, the same silhouette the
    // pickup's placeholder uses. A companion the player cannot see is a
    // companion they cannot explain their own damage with.
    ctx.fillStyle = WITCH_VIOLET;
    ctx.strokeStyle = WITCH_VIOLET;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(at, y - size * 0.44);
    ctx.lineTo(at + size * 0.26, y);
    ctx.lineTo(at - size * 0.26, y);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(at - size * 0.4, y + size * 0.36);
    ctx.lineTo(at + size * 0.4, y + size * 0.1);
    ctx.stroke();
    if (casting) {
      ctx.globalAlpha = 0.8;
      ctx.beginPath();
      ctx.arc(at + size * 0.34, y + size * 0.1, 3, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;
    }
  });
};
