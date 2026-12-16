/**
 * Rendering (spec 7.4, 7.5).
 *
 * Everything in this file is display-only. Interpolated values are never
 * written back into SimState, and nothing here may be consulted by the
 * simulation.
 */
import {
  type Column,
  PLATFORM_H,
  PLAYER_HALF_H,
  PLAYER_HALF_W,
  BAND_METRES,
  MAX_VX_FX,
  Mode,
  PX_PER_METRE,
  PlatformType,
  SCALE,
  type SimState,
  WORLD_H,
  WORLD_W,
  Weapon,
  absoluteY,
  activeWeapon,
  slotWeapon,
} from "@cosmic-jump/core";
import {
  PALETTE,
  bandAccent,
  bandIndexForMetres,
  bandLabel,
  summitAccent,
  withAlpha,
} from "./theme.js";
import { Weather } from "./weather.js";
import { drawCinderGrade, drawFlame, drawFlameHud, drawFlameWarning } from "./flame.js";
import { drawRowEnemy } from "./scene/enemies.js";
import { FrameCache } from "./scene/frames.js";
import {
  type ReadyIcon,
  WeaponMarks,
  type HandPlacement,
  drawHeldWeapon,
  drawReadyIcon,
  drawWeapon,
  drawWeaponHud,
  drawWitch,
} from "./scene/weapons.js";
import {
  AbilityWatch,
  type PowerUpArt,
  drawAbilityBehind,
  drawAbilityHud,
  drawHaloWings,
  drawRowPickup,
  drawWornAbility,
} from "./scene/powerups.js";
import { SceneRenderer } from "./scene/scene.js";
import { PlatformSpriteCache } from "./scene/platformSprites.js";
import { PlayerSprite } from "./scene/playerSprite.js";

/**
 * Whether the climber is mid-attack, and so drawn in the attack pose.
 *
 * `action` is frames into the current weapon action, or -1 between them, so
 * this is "a short window after each shot" for the projectile weapons and the
 * whole of the swing, the craft and the barrier for the other three - which is
 * exactly what the brief asks for, out of one field.
 *
 * **The active weapon, and its own action.** A Ray Gun or a Crossbow
 * displaces the faction's (4.5.5, 4.5.6) and fires on `slotAction`, because
 * the faction's cooldown keeps counting while the pickup is held and `action`
 * is therefore describing a weapon that is not firing. Read from
 * `state.action` alone, a climber shooting a ray would stand there doing
 * nothing. A Tiny Witch displaces nothing, so the faction weapon's own action
 * is still the climber's attack - her cast is drawn on her, not on them.
 */
export const attacking = (state: SimState): boolean => {
  const weapon = activeWeapon(state);
  if (weapon === Weapon.NONE) return false;
  return weapon === slotWeapon(state) ? state.slotAction >= 0 : state.action >= 0;
};

/**
 * Frames of the attack window the **wind-up** is shown for, before the
 * release (amendment 4 v1.9's build, decision D).
 *
 * Four of the eight a projectile weapon's action lasts, so the throw is on
 * screen for as long as the wind-up was. It is **drawing only**: the
 * projectile leaves on the frame `combat.ts` says it does, and a character
 * with one attack pose is unaffected.
 */
export const ATTACK_WINDUP_FRAMES = 4;

/**
 * Which attack drawing is on screen this frame (decision D).
 *
 * A character may deliver `attack_1` and `attack_2` - a wind-up and a release
 * - or the single `attack` that every character before Millhouse has. With
 * both, the first `ATTACK_WINDUP_FRAMES` of the window are the wind-up and
 * the rest the release; with one, it is shown throughout; with neither, the
 * sprite falls back to neutral as it always did.
 *
 * The age is read from the **active** weapon's action for the reason
 * `attacking` reads it from there: a Ray Gun or a Crossbow fires on
 * `slotAction` while the faction weapon's own cooldown keeps counting.
 */
export const attackPose = (state: SimState, has: (pose: string) => boolean): string => {
  const first = has("attack_1");
  const second = has("attack_2");
  if (!first && !second) return "attack";
  const age = activeWeapon(state) === slotWeapon(state) ? state.slotAction : state.action;
  const windUp = first ? "attack_1" : "attack_2";
  const release = second ? "attack_2" : "attack_1";
  return age >= 0 && age < ATTACK_WINDUP_FRAMES ? windUp : release;
};

/** How long a solid strike's mark stays. The weapons' impact marks' twelve. */
const SOLID_MARK_FRAMES = 12;
/** The red a thorny platform kills in, matching the placeholder's spikes. */
const THORN_RED = "#E03E2F";

const BAND_PX = BAND_METRES * PX_PER_METRE;
const GRAIN_SPACING = 10;
const CULL_MARGIN = 64;

const CONDENSED = `"Saira Condensed", "Saira", sans-serif`;
const BODY_FACE = `"Saira", sans-serif`;
/** The brand's display face (Phase 3J), for the flame readout. */
const DISPLAY_FACE = `"Lilita One", "Arial Black", sans-serif`;

export interface Snapshot {
  x: number;
  yAbs: number;
  camAbs: number;
  vy: number;
  frame: number;
}

export const snapshot = (state: SimState): Snapshot => ({
  x: state.x,
  yAbs: absoluteY(state, state.y),
  camAbs: absoluteY(state, state.cameraY),
  vy: state.vy,
  frame: state.frame,
});

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

/** Movement from a to b around the cylinder, taking the short way round. */
const wrappedDelta = (a: number, b: number): number => {
  const world = WORLD_W * SCALE;
  let delta = b - a;
  if (delta > world / 2) delta -= world;
  else if (delta < -world / 2) delta += world;
  return delta;
};

/** Interpolating x across the seam must take the short way round. */
const lerpWrapped = (a: number, b: number, t: number): number => {
  const world = WORLD_W * SCALE;
  let value = a + wrappedDelta(a, b) * t;
  if (value < 0) value += world;
  else if (value >= world) value -= world;
  return value;
};

/** Vertical scale as a function of fall speed. Render layer only. */
const STRETCH_TABLE: [number, number][] = [
  [-19, 1.34],
  [-11.5, 1.2],
  [-4, 1.06],
  [0, 1],
  [6, 1.03],
  [12, 1.1],
  [16, 1.14],
];

const stretchFor = (vyPx: number): number => {
  const first = STRETCH_TABLE[0] as [number, number];
  const last = STRETCH_TABLE[STRETCH_TABLE.length - 1] as [number, number];
  if (vyPx <= first[0]) return first[1];
  if (vyPx >= last[0]) return last[1];
  for (let i = 1; i < STRETCH_TABLE.length; i += 1) {
    const [x1, y1] = STRETCH_TABLE[i] as [number, number];
    const [x0, y0] = STRETCH_TABLE[i - 1] as [number, number];
    if (vyPx <= x1) return lerp(y0, y1, (vyPx - x0) / (x1 - x0));
  }
  return 1;
};

export interface Frame {
  previous: Snapshot;
  current: Snapshot;
  alpha: number;
  /** Overrides the interpolated camera during the fall-back sequence. */
  cameraOverride?: number;
  metres: number;
  showHud: boolean;
  dim: number;
  /** Wall-clock inputs for the render layer only; the simulation never sees them. */
  deltaMs: number;
  now: number;
  /** Milliseconds since the player came to rest on the summit, or null. */
  summitMs: number | null;
}

/** A fragment of a broken platform. World coordinates; render layer only. */
interface Debris {
  readonly image: CanvasImageSource;
  readonly sx: number;
  readonly sy: number;
  readonly sw: number;
  readonly sh: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  angle: number;
  readonly spin: number;
  life: number;
}

/** Fragments fall under this, in world pixels per frame squared at 60 Hz. */
const DEBRIS_GRAVITY = 0.35;
/** Fragments fade out over this many 60 Hz frames. */
const DEBRIS_LIFE = 48;
const DEBRIS_CAP = 240;

export class Renderer {
  private readonly context: CanvasRenderingContext2D;
  private scale = 1;
  private reserve = 0;
  /** Render-only landing squash, decayed per drawn frame. */
  private squash = 0;
  private lastVy = 0;
  /**
   * Where the climber’s hand is this frame, and how the figure was squashed
   * and leaned to get it there (Phase 3I, decision J).
   *
   * Set by `drawPlayer` and read by `drawHeldWeapon` on the same frame. Null
   * when the pose has no free hand, when there is no character art at all, or
   * before the first frame is drawn - and then no held weapon is drawn.
   */
  private hand: HandPlacement | null = null;
  private label: { depth: string; name: string; life: number } | null = null;
  private lastWorldTop: number | null = null;
  private readonly reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  /** Where the letterboxed column sits, in CSS pixels. Set by `layout`. */
  private box = { width: 0, height: 0, top: 0 };
  private band = 0;
  readonly weather: Weather;
  readonly scene = new SceneRenderer();
  readonly sprites = new PlatformSpriteCache();
  /** Falling fragments of broken platforms, in world coordinates. Render only. */
  private debris: Debris[] = [];
  private readonly seenBroken = new Set<number>();
  private debrisColumn: Column | null = null;
  readonly playerSprite = new PlayerSprite();
  /**
   * Delivered art for the three things that have manifests (Phase 3C).
   *
   * One cache each rather than one shared: the manifests are written
   * independently by the pipeline, and a weapon folder arriving should not
   * invalidate the enemy art already decoded.
   */
  readonly enemyArt = new FrameCache("/enemies", "enemies.json");
  readonly weaponArt = new FrameCache("/weapons", "weapons.json");
  readonly powerupArt = new FrameCache("/powerups", "powerups.json");
  /**
   * The two manifests a power-up's frames can come from. The Ray Gun is in the
   * weapon manifest because it is the eighth weapon as well as an ability
   * (4.5.5), and every other pickup is in the power-up one.
   */
  private readonly powerUpArt: PowerUpArt = {
    powerups: this.powerupArt,
    weapons: this.weaponArt,
  };
  /** Render-only memory of a pop, a rescue and a Rocket running out. */
  readonly abilities = new AbilityWatch();
  /** Render-only memory of what each weapon struck, and where shots stopped. */
  readonly weaponMarks = new WeaponMarks();
  /**
   * The two moments Phase 3D's new platforms owe the player (milestone 3).
   *
   * Both are **watched rather than told**: `solidStrikes` is a counter in
   * `SimState` that goes up on the frame a ceiling is hit, and `outcome`
   * becomes "thorny" on the frame a run ends on spikes. Neither needs a new
   * simulation field, which is the rule the whole render layer runs on.
   *
   * Negative means nothing to draw.
   */
  private solidStruckAt = -1;
  private thornyAt = -1;
  private lastSolidStrikes = 0;

  /**
   * `climb` is the climb whose **cast** the character picker offers
   * (amendment 6), and nothing else: it is passed on to the player sprite
   * before its manifest is fetched, because the roster has to be right the
   * first time the list is read. Drawing is identical in every climb.
   */
  constructor(
    private readonly canvas: HTMLCanvasElement,
    climb: number = Mode.CLASSIC,
  ) {
    const context = canvas.getContext("2d", { alpha: false });
    if (!context) throw new Error("canvas 2d context unavailable");
    this.context = context;
    this.playerSprite.climb = climb;
    this.playerSprite.load();
    this.sprites.load();
    this.enemyArt.load();
    this.weaponArt.load();
    this.powerupArt.load();
    this.weather = new Weather(window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  }

  /**
   * The degradation ladder (amendment 2 section 8). Each rung engages only if
   * the previous one did not recover the frame rate, and the glass goes last
   * because it is interactive and the player is touching it.
   *
   * Returns false when the render layer has nothing left to give up.
   */
  degrade(rung: number): boolean {
    switch (rung) {
      case 1:
        this.weather.halveBudgets();
        return true;
      case 2:
        this.weather.disableEffects();
        return true;
      case 3:
        this.scene.quality.dropFore = true;
        return true;
      case 4:
        this.scene.quality.dropNear = true;
        return true;
      case 5:
        this.scene.quality.flatOnly = true;
        return true;
      default:
        return false;
    }
  }

  /**
   * Letterbox the 360x640 world. When the on-screen controls are visible the
   * world is pushed upward so the buttons sit over a void band rather than over
   * live platforms: the world dimensions never change, only where the canvas
   * sits in the viewport.
   */
  layout(reservePx: number): void {
    this.reserve = reservePx;
    const availableHeight = window.innerHeight - reservePx;
    const availableWidth = window.innerWidth;
    const dpr = window.devicePixelRatio || 1;

    const cssScale = Math.min(availableWidth / WORLD_W, availableHeight / WORLD_H);

    // The backing store is always an integer multiple of the world, so a
    // one-pixel platform edge is always drawn on whole pixels and can never
    // disappear into a fractional coordinate. The letterbox then fits that
    // image to the viewport in CSS, which is a uniform scale of the whole
    // frame rather than of each rectangle independently.
    const scale = Math.max(1, Math.floor(cssScale * dpr));

    this.scale = scale;
    this.canvas.width = WORLD_W * scale;
    this.canvas.height = WORLD_H * scale;
    const cssWidth = WORLD_W * cssScale;
    const cssHeight = WORLD_H * cssScale;
    this.canvas.style.width = `${cssWidth}px`;
    this.canvas.style.height = `${cssHeight}px`;
    this.canvas.style.top = `${Math.max(0, (availableHeight - cssHeight) / 2)}px`;
    this.box = {
      width: cssWidth,
      height: cssHeight,
      top: Math.max(0, (availableHeight - cssHeight) / 2),
    };

    this.context.imageSmoothingEnabled = false;
  }

  get reservedHeight(): number {
    return this.reserve;
  }

  /**
   * Where the letterboxed world actually sits, in CSS pixels.
   *
   * The desktop side panels need it: what is free at each side of the column
   * is the viewport less this width, and that depends on the window's
   * **height**, because the column is scaled to fit vertically. A media query
   * cannot work it out, so the one place that computes it says so.
   */
  get columnBox(): { readonly width: number; readonly height: number; readonly top: number } {
    return this.box;
  }

  /**
   * Draws the weapon-ready icon into the element that carries it (amendment 4
   * v1.6, decision E), and says whether it drew anything.
   *
   * The renderer owns it because the renderer owns the weapon art. Everything
   * else about the icon - where it sits, 40% against full opacity, the pulse -
   * belongs to `main.ts` and the stylesheet, because the icon is a DOM element
   * beside the world rather than something drawn over it.
   */
  drawReadyIcon(canvas: HTMLCanvasElement, weapon: Weapon): ReadyIcon {
    return drawReadyIcon(canvas, weapon, this.weaponArt);
  }

  announceBand(index: number): void {
    if (index <= 0) return;
    const { depth, name } = bandLabel(index);
    this.label = { depth, name, life: 1 };
  }

  clearLabel(): void {
    this.label = null;
  }

  draw(frame: Frame, state: SimState, column: Column): void {
    const ctx = this.context;
    ctx.setTransform(this.scale, 0, 0, this.scale, 0, 0);
    ctx.imageSmoothingEnabled = false;

    const camera =
      frame.cameraOverride ?? lerp(frame.previous.camAbs, frame.current.camAbs, frame.alpha);
    const worldTop = camera / SCALE;
    const playerX = lerpWrapped(frame.previous.x, frame.current.x, frame.alpha) / SCALE;
    const playerY = lerp(frame.previous.yAbs, frame.current.yAbs, frame.alpha) / SCALE;
    const vyPx = frame.current.vy / SCALE;

    // Weather follows the player's own altitude, not the camera's, so the
    // effects change on the same line the colour does.
    this.band = bandIndexForMetres(-playerY / PX_PER_METRE);
    const cameraDelta = this.lastWorldTop === null ? 0 : worldTop - this.lastWorldTop;
    this.lastWorldTop = worldTop;
    this.weather.update(this.band, cameraDelta, frame.deltaMs, frame.now);

    // The two platform moments, observed before anything is drawn. A replay
    // restarts the frame counter, so a count that went down is a new run and
    // both marks are forgotten with it.
    if (state.solidStrikes < this.lastSolidStrikes) {
      this.solidStruckAt = -1;
      this.thornyAt = -1;
    }
    if (state.solidStrikes > this.lastSolidStrikes) this.solidStruckAt = state.frame;
    this.lastSolidStrikes = state.solidStrikes;
    if (state.outcome === "thorny" && this.thornyAt < 0) this.thornyAt = state.frame;
    else if (state.outcome !== "thorny") this.thornyAt = -1;

    const altitude = -playerY / PX_PER_METRE;
    this.scene.pump(altitude);
    this.scene.drawBehind(ctx, worldTop, altitude);
    this.drawGrain(worldTop);
    this.weather.drawBehind(ctx, worldTop, frame.metres, frame.now);
    this.weather.drawAtmosphere(ctx, worldTop);
    // The Cinder climb's stand-in grade (amendment 5.7), behind the column:
    // the bands are warmed, the rungs and the climber are not.
    if (state.mode === Mode.CINDER) drawCinderGrade(ctx, worldTop, frame.now, this.reducedMotion);
    this.drawPlatforms(worldTop, state, column, frame.current.frame);
    this.drawDebris(worldTop, column, frame.current.frame, frame.deltaMs);
    this.weather.drawFront(ctx);
    const vxPx = wrappedDelta(frame.previous.x, frame.current.x) / SCALE;
    // Between the platforms and the climber: a projectile passes in front of a
    // rung and behind the climber, which is what the simulation does too - it
    // ignores platforms entirely and is fired from the climber.
    drawWeapon(
      ctx,
      state,
      column,
      playerX,
      playerY - worldTop,
      worldTop,
      this.reducedMotion,
      this.weaponArt,
      this.weaponMarks,
    );
    // A Halo's winged platform flies in under the climber's feet, so it is
    // drawn before them. Render-only, which amendment 4.5.2 says twice: the
    // rescue itself happened in the simulation, and this is what it looked
    // like.
    this.abilities.observe(state);
    const rescue = this.abilities.rescueAge(state.frame);
    if (rescue >= 0) {
      drawHaloWings(
        ctx,
        playerX,
        playerY - worldTop,
        rescue,
        this.reducedMotion,
        this.powerUpArt,
      );
    }
    drawAbilityBehind(
      ctx,
      state,
      playerX,
      playerY - worldTop,
      this.reducedMotion,
      this.powerUpArt,
    );
    // The Tiny Witch, behind the climber with the Rocket (4.5.7, v1.5): she
    // is a companion rather than something worn, so she is drawn from her own
    // position rather than from the player's, and `drawWitch` reads the same
    // `witchX`/`witchY` her shots leave from.
    drawWitch(ctx, state, worldTop, this.reducedMotion, this.weaponArt);
    const attacks = attacking(state);
    this.drawPlayer(
      playerX,
      playerY - worldTop,
      vyPx,
      vxPx,
      state.outcome,
      attacks,
      attackPose(state, (pose) => this.playerSprite.hasPose(pose)),
    );
    // The weapon in the hand, in front of the climber and behind what they
    // are wearing (amendment 4 v1.4, decision E). `attacks` is passed rather
    // than recomputed: it is the same question the pose asked, and the held
    // art is hidden exactly when the attack pose is the one on screen.
    drawHeldWeapon(ctx, state, playerX, playerY - worldTop, attacks, this.weaponArt, this.hand);
    // After the climber: the shoes, the shield, the halo and the pop are all in
    // front of them.
    drawWornAbility(
      ctx,
      state,
      playerX,
      playerY - worldTop,
      this.squash,
      this.reducedMotion,
      this.abilities,
      this.powerUpArt,
      // How far this character's art reaches above the collision box, so the
      // Halo floats clear of the head rather than being hung from the box
      // (amendment 4 v1.4, decision I).
      this.playerSprite.artRise,
    );
    this.drawPlatformMoments(state, playerX, playerY - worldTop);
    if (frame.summitMs !== null) {
      this.drawSummit(frame.summitMs, playerX, playerY - worldTop);
    }
    // Over the player: a wrap now reads as passing behind the column.
    this.scene.drawFore(ctx, worldTop, altitude);
    // The Rising Flame (amendment 5), over everything in the world - the fore
    // columns included - because a climber it reaches is inside it. Then the
    // burning edges that say it is close, under the HUD.
    drawFlame(ctx, state, worldTop, frame.now, this.reducedMotion);
    drawFlameWarning(ctx, state, frame.now, this.reducedMotion);
    this.drawTruthLines(worldTop, state, column, frame.current.frame);
    if (frame.showHud) {
      this.drawHud(frame.metres);
      drawWeaponHud(ctx, state, this.weaponArt);
      drawAbilityHud(ctx, state, this.powerUpArt);
      drawFlameHud(ctx, state, frame.now, this.reducedMotion, DISPLAY_FACE);
    }
    this.drawLabel();

    if (frame.dim > 0) {
      ctx.fillStyle = PALETTE.void;
      ctx.globalAlpha = Math.min(1, frame.dim);
      ctx.fillRect(0, 0, WORLD_W, WORLD_H);
      ctx.globalAlpha = 1;
    }
  }

  /**
   * A flat 6% grain of two-pixel lines over the scene, carrying the heat
   * shimmer for the High Summer band. No gradients: the bands themselves are
   * illustrated now, and this is texture, not colour.
   */
  private drawGrain(worldTop: number): void {
    const ctx = this.context;
    ctx.fillStyle = PALETTE.bit;
    ctx.globalAlpha = 0.06;
    const first = Math.ceil(worldTop / GRAIN_SPACING) * GRAIN_SPACING;
    for (let y = first; y < worldTop + WORLD_H; y += GRAIN_SPACING) {
      ctx.fillRect(this.weather.grainOffset(y / GRAIN_SPACING), y - worldTop, WORLD_W, 2);
    }
    ctx.globalAlpha = 1;
  }

  /**
   * The truth line (amendment 2 section 2). Every platform's real top edge, and
   * every band boundary, drawn last at full opacity over the framing layer.
   *
   * Sprite art may overhang the collision box freely - grass below, snow above,
   * roots trailing - but this line is where the collision actually is, and it
   * is what the player reads to time a landing. It is never occluded. If a
   * player can misjudge a landing because the art suggested a surface that is
   * not here, that is the most serious kind of bug this amendment can have.
   */
  private drawTruthLines(
    worldTop: number,
    state: SimState,
    column: Column,
    frame: number,
  ): void {
    const ctx = this.context;
    ctx.globalAlpha = 1;
    ctx.fillStyle = PALETTE.cut;

    // Band boundaries. The art dissolves across them; the threshold does not.
    const firstBand = Math.floor(-(worldTop + WORLD_H) / BAND_PX);
    const lastBand = Math.ceil(-worldTop / BAND_PX);
    for (let band = Math.max(1, firstBand); band <= lastBand; band += 1) {
      const y = -BAND_PX * band - worldTop;
      if (y >= 0 && y <= WORLD_H) ctx.fillRect(0, y - 1, WORLD_W, 1);
    }

    // Platform top edges, including the wrapped copies.
    const top = worldTop - CULL_MARGIN;
    const bottom = worldTop + WORLD_H + CULL_MARGIN;
    for (let index = state.nextRow; index <= column.topIndex; index += 1) {
      if (column.isDestroyed(index)) continue;
      const row = column.rowAt(index);
      if (row.y < top || row.y > bottom) continue;
      const screenY = row.y - worldTop;

      if (row.type === PlatformType.SUMMIT) {
        ctx.fillRect(0, screenY, row.width, 1);
        continue;
      }
      const baseX = column.platformX(row, frame);
      for (const offset of [-WORLD_W, 0, WORLD_W]) {
        const x = baseX + offset;
        if (x > WORLD_W || x + row.width < 0) continue;
        ctx.fillRect(x, screenY, row.width, 1);
      }
    }
  }

  private drawPlatforms(worldTop: number, state: SimState, column: Column, frame: number): void {
    const ctx = this.context;
    const top = worldTop - CULL_MARGIN;
    const bottom = worldTop + WORLD_H + CULL_MARGIN;

    for (let index = state.nextRow; index <= column.topIndex; index += 1) {
      if (column.isDestroyed(index)) continue;
      const row = column.rowAt(index);
      if (row.y < top || row.y > bottom) continue;

      const screenY = row.y - worldTop;
      if (row.type === PlatformType.SUMMIT) {
        this.drawSummitBar(screenY, row.width);
        continue;
      }
      const baseX = column.platformX(row, frame);
      for (const offset of [-WORLD_W, 0, WORLD_W]) {
        const x = baseX + offset;
        if (x > WORLD_W || x + row.width < 0) continue;
        this.drawPlatform(x, screenY, row.width, row.type, row.spring, row.angled);
      }

      // A pickup stands on its rung and rides a moving one (decision C), so it
      // is drawn with the platform and from the same x the collision test uses.
      // A rung never carries both an enemy and a pickup (decision D), so the
      // order of these two is a matter of reading rather than of overlap.
      drawRowPickup(
        ctx,
        {
          row,
          index,
          column,
          frame,
          worldTop,
          reducedMotion: this.reducedMotion,
          art: this.powerUpArt,
        },
        WORLD_W,
      );

      // Enemies stand on their platform, so they are drawn with it and in
      // front of it. Their boxes come from the same functions contact uses.
      if (row.enemy !== null) {
        drawRowEnemy(
          ctx,
          { row, frame, column, worldTop, reducedMotion: this.reducedMotion, art: this.enemyArt },
          WORLD_W,
        );
      }
    }
    ctx.globalAlpha = 1;
  }

  /**
   * Breakable platforms shatter into the set's chunk fragments.
   *
   * Breaks are noticed through the column's render-only view of destroyed
   * rows, never by the simulation telling the renderer anything, so this can
   * add nothing to a run that a replay would not also show. The fragments are
   * the delivered chunk sheet's pieces, scattered across the platform's width:
   * the sheet is packed, so where each piece sat in the original is not known,
   * and at this size and speed nobody can tell. No sheet, reduced motion, or
   * the flat fallback, and the platform simply disappears as before.
   */
  private drawDebris(worldTop: number, column: Column, frame: number, deltaMs: number): void {
    if (this.debrisColumn !== column) {
      this.debrisColumn = column;
      this.seenBroken.clear();
      this.debris = [];
    }

    for (const index of column.destroyedIndices()) {
      if (this.seenBroken.has(index)) continue;
      this.seenBroken.add(index);
      const row = column.rowAt(index);
      if (row.type !== PlatformType.BREAKABLE || this.reducedMotion || this.scene.quality.flatOnly) continue;
      const sheet = this.sprites.chunksForBand(this.band);
      if (!sheet) continue;
      const left = column.platformX(row, frame);
      for (const piece of sheet.frames) {
        if (this.debris.length >= DEBRIS_CAP) break;
        this.debris.push({
          image: sheet.image,
          sx: piece.x,
          sy: piece.y,
          sw: piece.w,
          sh: piece.h,
          x: left + Math.random() * row.width,
          y: row.y + 2 + Math.random() * 8,
          vx: (Math.random() - 0.5) * 2.4,
          vy: -0.6 - Math.random() * 1.8,
          angle: Math.random() * Math.PI * 2,
          spin: (Math.random() - 0.5) * 0.3,
          life: 1,
        });
      }
    }

    if (this.debris.length === 0) return;
    const ctx = this.context;
    const step = Math.min(3, deltaMs / (1000 / 60));
    ctx.imageSmoothingEnabled = true;
    const alive: Debris[] = [];
    for (const d of this.debris) {
      d.vy += DEBRIS_GRAVITY * step;
      d.x += d.vx * step;
      d.y += d.vy * step;
      d.angle += d.spin * step;
      d.life -= step / DEBRIS_LIFE;
      if (d.life <= 0) continue;
      const screenY = d.y - worldTop;
      if (screenY > WORLD_H + 40) continue;
      alive.push(d);

      // Stored at twice world scale, like the platform it came from.
      const w = d.sw / 2;
      const h = d.sh / 2;
      ctx.globalAlpha = Math.min(1, d.life * 1.6);
      for (const offset of [-WORLD_W, 0, WORLD_W]) {
        const x = d.x + offset;
        if (x < -w || x > WORLD_W + w) continue;
        ctx.save();
        ctx.translate(x, screenY);
        ctx.rotate(d.angle);
        ctx.drawImage(d.image, d.sx, d.sy, d.sw, d.sh, -w / 2, -h / 2, w, h);
        ctx.restore();
      }
    }
    this.debris = alive;
    ctx.globalAlpha = 1;
    ctx.imageSmoothingEnabled = false;
  }

  /**
   * What a solid strike and a thorny landing look like (Phase 3D).
   *
   * A solid strike is a **short bar above the head**, at the ceiling that
   * stopped the rise, fading over twelve frames - the same twelve the
   * weapons' impact marks use. It needs to be brief and it needs to be at
   * the top of the player, because the thing it explains is "you stopped
   * going up and nothing killed you", which is otherwise a rise that
   * mysteriously ran out.
   *
   * A thorny landing is a **red flash under the feet** that holds rather
   * than fading, because the run has ended and the last frame stays on
   * screen: the player is looking at a still image and it has to say what
   * happened. The climber's own hit pose carries the rest.
   */
  private drawPlatformMoments(state: SimState, x: number, y: number): void {
    const ctx = this.context;

    if (this.solidStruckAt >= 0) {
      const age = state.frame - this.solidStruckAt;
      if (age >= 0 && age < SOLID_MARK_FRAMES) {
        const fade = 1 - age / SOLID_MARK_FRAMES;
        const spread = PLAYER_HALF_W * (0.8 + (1 - fade) * 0.9);
        const top = y - PLAYER_HALF_H - 2;
        ctx.globalAlpha = this.reducedMotion ? 0.7 : 0.25 + fade * 0.6;
        ctx.strokeStyle = PALETTE.bit;
        ctx.lineWidth = 2;
        ctx.lineCap = "round";
        for (const at of [x - WORLD_W, x, x + WORLD_W]) {
          if (at < -WORLD_W / 2 || at > WORLD_W * 1.5) continue;
          ctx.beginPath();
          ctx.moveTo(at - spread, top);
          ctx.lineTo(at + spread, top);
          ctx.stroke();
        }
        ctx.globalAlpha = 1;
      } else if (age >= SOLID_MARK_FRAMES) {
        this.solidStruckAt = -1;
      }
    }

    if (this.thornyAt >= 0) {
      const feet = y + PLAYER_HALF_H;
      for (const at of [x - WORLD_W, x, x + WORLD_W]) {
        if (at < -WORLD_W / 2 || at > WORLD_W * 1.5) continue;
        const glow = ctx.createRadialGradient(at, feet, 2, at, feet, 26);
        glow.addColorStop(0, withAlpha(THORN_RED, 0.55));
        glow.addColorStop(1, withAlpha(THORN_RED, 0));
        ctx.fillStyle = glow;
        ctx.beginPath();
        ctx.arc(at, feet, 26, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  /** The top, spanning the world. Gold rather than amber, and unmistakable. */
  private drawSummitBar(y: number, width: number): void {
    const ctx = this.context;
    const accent = summitAccent();

    ctx.fillStyle = PALETTE.ledge;
    ctx.fillRect(0, y, width, PLATFORM_H + 4);
    ctx.fillStyle = accent;
    ctx.fillRect(0, y + 1, width, 2);

    const halo = ctx.createLinearGradient(0, y - 26, 0, y);
    halo.addColorStop(0, withAlpha(accent, 0));
    halo.addColorStop(1, withAlpha(accent, 0.35));
    ctx.fillStyle = halo;
    ctx.fillRect(0, y - 26, width, 26);
  }

  private drawPlatform(
    x: number,
    y: number,
    width: number,
    type: PlatformType,
    spring: boolean,
    angled: -1 | 0 | 1 = 0,
  ): void {
    const ctx = this.context;
    const flat = this.scene.quality.flatOnly;

    // An angled rung is its own drawing, and it is the same drawing either
    // way round: the art is delivered **pushing right**, and a left-pusher is
    // that art mirrored (amendment 4.4, Phase 3D). One file rather than two
    // that could disagree about which way the slope runs.
    if (angled !== 0 && !flat) {
      const sprite = this.sprites.angledForBand(this.band);
      if (sprite) {
        ctx.save();
        if (angled < 0) {
          // Mirror about the platform's own centre, so the collision box
          // stays exactly where it was and only the picture turns over.
          ctx.translate(x + width / 2, 0);
          ctx.scale(-1, 1);
          ctx.translate(-(x + width / 2), 0);
        }
        ctx.imageSmoothingEnabled = true;
        ctx.drawImage(
          sprite.image,
          x - sprite.anchorX,
          y - sprite.anchorY,
          sprite.width,
          sprite.height,
        );
        ctx.imageSmoothingEnabled = false;
        ctx.restore();
        return;
      }
      // No art for this set: fall through to the placeholder, with an arrow
      // over it so the push is still readable.
      this.drawPlatformBase(x, y, width, type, spring);
      ctx.fillStyle = PALETTE.bit;
      ctx.globalAlpha = 0.9;
      const tip = angled > 0 ? x + width - 4 : x + 4;
      const back = angled > 0 ? tip - 9 : tip + 9;
      ctx.beginPath();
      ctx.moveTo(tip, y - 4);
      ctx.lineTo(back, y - 9);
      ctx.lineTo(back, y + 1);
      ctx.closePath();
      ctx.fill();
      ctx.globalAlpha = 1;
      return;
    }

    this.drawPlatformBase(x, y, width, type, spring);
  }

  private drawPlatformBase(
    x: number,
    y: number,
    width: number,
    type: PlatformType,
    spring: boolean,
  ): void {
    const ctx = this.context;
    const flat = this.scene.quality.flatOnly;
    // Delivered art carries its own identity - the vanishing platform is drawn
    // ghostly, the breakable one cracked - so the placeholder's code-drawn cues
    // would only clutter it. The flat fallback always keeps them.
    const art = !flat && this.sprites.isDeliveredForBand(this.band, type);
    ctx.globalAlpha = type === PlatformType.VANISHING && !art ? 0.55 : 1;

    if (flat) {
      ctx.fillStyle = PALETTE.ledge;
      ctx.fillRect(x, y, width, PLATFORM_H);
    } else {
      // The sprite overhangs the collision box on every side. Where its top
      // edge appears to be is not where the collision is, which is precisely
      // why the truth line is drawn separately and last.
      const sprite = this.sprites.forBand(this.band, type);
      // Delivered sprites are stored at twice world scale and must be filtered
      // down; placeholders are built at world scale and stay crisp.
      if (art) ctx.imageSmoothingEnabled = true;
      ctx.drawImage(sprite.image, x - sprite.anchorX, y - sprite.anchorY, sprite.width, sprite.height);
      if (art) ctx.imageSmoothingEnabled = false;
    }

    if (this.band === 6 && type !== PlatformType.BREAKABLE) {
      // Pale ice glaze, one pixel, in this band only.
      ctx.fillStyle = withAlpha(bandAccent(6), 0.75);
      ctx.fillRect(x, y - 1, width, 1);
    }

    // The top edge itself is the truth line and is drawn later, over the
    // framing layer. What a type looks like is said just below it instead, so
    // nothing competes with the line the player reads.
    if (art) {
      // No placeholder cues over delivered art.
    } else if (type === PlatformType.MOVING) {
      ctx.fillStyle = PALETTE.cut;
      for (let dx = 0; dx < width; dx += 8) {
        ctx.fillRect(x + dx, y + 2, Math.min(5, width - dx), 1);
      }
    } else if (type === PlatformType.BREAKABLE) {
      ctx.fillStyle = PALETTE.fracture;
      ctx.fillRect(x, y + 1, width, 2);
    }

    const springArt = spring && !flat ? this.sprites.springForBand(this.band) : null;
    if (springArt) {
      // Bottom-centred on the surface, so it reads as standing on the platform.
      ctx.globalAlpha = 1;
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(
        springArt.image,
        x + width / 2 - springArt.anchorX,
        y + 1 - springArt.anchorY,
        springArt.width,
        springArt.height,
      );
      ctx.imageSmoothingEnabled = false;
    } else if (spring) {
      ctx.fillStyle = PALETTE.cut;
      const springX = x + width / 2 - 5;
      for (let i = 0; i < 3; i += 1) {
        ctx.fillRect(springX + (i % 2) * 3, y - 2 - i * 2, 7, 2);
      }
    }

    ctx.globalAlpha = 1;
  }

  /** The pose the player was last drawn in. For the browser suite. */
  lastPose = "neutral";

  private drawPlayer(
    x: number,
    y: number,
    vyPx: number,
    vxPx: number,
    outcome: SimState["outcome"],
    attacks = false,
    /**
     * Which attack drawing to show while `attacks` holds (decision D). The
     * caller decides, because it is the one that knows which poses the
     * character delivered and how far into the window the shot is.
     */
    attack = "attack",
  ): void {
    const ctx = this.context;

    // Landing: vy flips from falling to rising. Render-only pulse.
    if (this.lastVy > 0 && vyPx < 0) {
      this.squash = 1;
      this.weather.noteLanding(x, y);
    }
    this.lastVy = vyPx;
    this.squash = Math.max(0, this.squash - 0.18);

    const raw = stretchFor(vyPx) * (1 - 0.34 * this.squash);
    // A character may deliver poses for rising and falling; most deliver only
    // neutral, and the sprite falls back to it.
    //
    // The order is deliberate. An enemy ending the run shows the hit pose,
    // whatever the climber was doing when it landed; a summit shows the summit
    // pose; **attacking beats rising and falling**, because a shot is
    // something the player just did and the climb is something that is always
    // happening. For the Monk that pose is the barrier itself (4.7.5, v1.2),
    // which is why the whole 180-frame window counts as attacking.
    const pose =
      outcome === "struck" || outcome === "thorny" || outcome === "burned"
        ? "hit"
        : outcome === "summited"
          ? "summit"
          : attacks
            ? attack
            : vyPx < -1
              ? "rising"
              : vyPx > 1
                ? "falling"
                : "neutral";
    this.lastPose = pose;
    const sprite = this.playerSprite.frame(pose);

    // The primitive is an abstract shape and takes the squash at full strength.
    // A drawn figure at the same strength reads as rubber, so it gets a little
    // over half of it: enough to feel the landing, not enough to deform.
    const stretch = sprite ? 1 + (raw - 1) * 0.55 : raw;

    // The hand this frame, for `drawHeldWeapon` (decision J). Cleared first,
    // so a pose with no grip - or a run drawn on the primitive - leaves the
    // weapon undrawn rather than drawn where the last pose put it.
    this.hand = null;

    if (!sprite) {
      const halfH = PLAYER_HALF_H * stretch;
      const halfW = PLAYER_HALF_W / Math.max(0.7, stretch);

      // A blunt drill head: a squat trapezoid, wider at the base.
      const drawAt = (centreX: number): void => {
        ctx.beginPath();
        ctx.moveTo(centreX - halfW * 0.62, y - halfH);
        ctx.lineTo(centreX + halfW * 0.62, y - halfH);
        ctx.lineTo(centreX + halfW, y + halfH);
        ctx.lineTo(centreX - halfW, y + halfH);
        ctx.closePath();
        ctx.fill();
      };

      ctx.fillStyle = PALETTE.bit;
      drawAt(x);
      if (x - halfW < 0) drawAt(x + WORLD_W);
      else if (x + halfW > WORLD_W) drawAt(x - WORLD_W);
      return;
    }

    // The sprite is placed from the collision box outwards: the box's top-left
    // is at (x - PLAYER_HALF_W, y - PLAYER_HALF_H), and the manifest says how
    // far the sprite's own top-left sits from it. Everything outside the box is
    // overhang, which is why a character can be any shape at all.
    const scaleX = 1 / Math.max(0.7, stretch);
    const width = sprite.width * scaleX;
    const height = sprite.height * stretch;
    // Squash and stretch pivot on the box's lower edge, so the figure's feet
    // stay planted on the surface it landed on.
    const feet = y + PLAYER_HALF_H;
    // Both offsets are measured from the collision box's top-left, so they are
    // taken from the box's corner rather than from the pivot. The box's left is
    // PLAYER_HALF_W from the centre, and its top is two half-heights above the
    // feet that everything here pivots on.
    const left = (-PLAYER_HALF_W + sprite.offsetX) * scaleX;
    const top = (-2 * PLAYER_HALF_H + sprite.offsetY) * stretch;

    // Leaning into the run costs nothing and reads far better than a mirror
    // flip on a character drawn face-on. Rotation is a vestibular trigger, so
    // reduced motion gets none of it.
    const lean = this.reducedMotion
      ? 0
      : Math.max(-1, Math.min(1, vxPx / (MAX_VX_FX / SCALE))) * 0.14;

    // Smoothing is off globally so a one-pixel platform edge stays a pixel.
    // The sprite is stored at twice its drawn size and has to be filtered down,
    // so it turns smoothing on for its own draw and hands it back.
    // Everything the held weapon needs in order to sit in the hand under the
    // same squash and the same lean the figure has (decision J). It is
    // recorded here rather than recomputed there because this is where it is
    // decided, and two places that must agree about a lean would not.
    this.hand =
      sprite.grip === null
        ? null
        : {
            gripX: sprite.grip.x,
            gripY: sprite.grip.y,
            gripAngle: sprite.grip.angle,
            centreFromBox: this.playerSprite.centreFromBox,
            lean,
            scaleX,
            stretch,
          };

    ctx.imageSmoothingEnabled = true;

    const drawAt = (centreX: number): void => {
      ctx.save();
      ctx.translate(centreX, feet);
      if (lean !== 0) ctx.rotate(lean);
      ctx.drawImage(sprite.image, left, top, width, height);
      ctx.restore();
    };

    drawAt(x);
    // The lean swings the head sideways, so the seam test has to allow for the
    // widest the figure can get, not just its upright width.
    const reach = Math.max(Math.abs(left), Math.abs(left + width)) + height * Math.abs(Math.sin(lean));
    if (x - reach < 0) drawAt(x + WORLD_W);
    else if (x + reach > WORLD_W) drawAt(x - WORLD_W);

    ctx.imageSmoothingEnabled = false;
  }

  /**
   * The altitude readout: the one number on screen.
   *
   * It owns the top-left corner down to y 56, and it is the top of a column -
   * the weapon icon sits at y 64 and the power-up row at y 98, both aligned on
   * this same x 16 (the desktop panels brief, item 6). Nothing below it may
   * reach up, and nothing here grows downward however many digits the number
   * has, so one metre and four thousand have the same footprint.
   */
  private drawHud(metres: number): void {
    const ctx = this.context;
    ctx.fillStyle = PALETTE.cut;
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    ctx.font = `200 46px ${CONDENSED}`;
    const text = String(metres);
    ctx.fillText(text, 16, 56);
    const width = ctx.measureText(text).width;
    ctx.font = `300 14px ${BODY_FACE}`;
    ctx.globalAlpha = 0.7;
    ctx.fillText("m", 16 + width + 6, 56);
    ctx.globalAlpha = 1;
  }

  private drawLabel(): void {
    if (!this.label) return;
    const ctx = this.context;
    const life = this.label.life;
    this.label.life -= 1 / 150;
    if (this.label.life <= 0) {
      this.label = null;
      return;
    }

    // Slide in once at the screen edge, then leave.
    const entering = Math.min(1, (1 - life) * 8);
    const leaving = Math.min(1, life * 8);
    const presence = Math.min(entering, leaving);
    const x = WORLD_W - 12 - 96 * presence;

    ctx.globalAlpha = presence;
    ctx.fillStyle = PALETTE.bit;
    ctx.textAlign = "left";
    ctx.font = `300 15px ${CONDENSED}`;
    ctx.fillText(this.label.name, x, 96);
    ctx.fillStyle = PALETTE.cut;
    ctx.font = `300 12px ${BODY_FACE}`;
    ctx.fillText(this.label.depth, x, 112);
    ctx.globalAlpha = 1;
  }

  /**
   * The summit sequence (amendment section 7). Land, settle, light, crown.
   * Purely a render-layer timeline: the simulation came to rest the moment the
   * player touched the bar.
   */
  private drawSummit(ms: number, playerX: number, playerScreenY: number): void {
    const ctx = this.context;
    const accent = summitAccent();
    const instant = this.reducedMotion;
    const at = (from: number, to: number): number =>
      instant ? 1 : Math.min(1, Math.max(0, (ms - from) / (to - from)));

    // Light: a soft gold radiance blooming from above.
    const light = at(500, 1700);
    if (light > 0) {
      const bloom = ctx.createLinearGradient(0, 0, 0, WORLD_H * 0.75);
      bloom.addColorStop(0, withAlpha(accent, 0.34 * light));
      bloom.addColorStop(1, withAlpha(accent, 0));
      ctx.fillStyle = bloom;
      ctx.fillRect(0, 0, WORLD_W, WORLD_H * 0.75);
    }

    // Crown: descends, settles just above the head, with one small bounce.
    const drop = at(1500, 2300);
    if (drop <= 0) return;
    const restY = playerScreenY - PLAYER_HALF_H - 20;
    const bounce = instant ? 0 : Math.sin(Math.min(1, drop) * Math.PI) * 7 * (1 - drop);
    const y = instant ? restY : restY - (1 - drop) * (1 - drop) * 220 - bounce;

    const glow = ctx.createRadialGradient(playerX, y, 2, playerX, y, 46);
    glow.addColorStop(0, withAlpha(accent, 0.45 * drop));
    glow.addColorStop(1, withAlpha(accent, 0));
    ctx.fillStyle = glow;
    ctx.fillRect(playerX - 46, y - 46, 92, 92);

    this.drawCrown(playerX, y, accent);
  }

  private drawCrown(centreX: number, centreY: number, colour: string): void {
    const ctx = this.context;
    const scale = 1.9;
    ctx.save();
    ctx.translate(centreX - 7 * scale, centreY - 5.5 * scale);
    ctx.scale(scale, scale);
    ctx.beginPath();
    ctx.moveTo(1, 9.5);
    ctx.lineTo(1, 2);
    ctx.lineTo(4, 4.8);
    ctx.lineTo(7, 1);
    ctx.lineTo(10, 4.8);
    ctx.lineTo(13, 2);
    ctx.lineTo(13, 9.5);
    ctx.closePath();
    ctx.fillStyle = colour;
    ctx.fill();
    ctx.restore();
  }
}
