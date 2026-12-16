/**
 * The Rising Flame, drawn (amendment 5, section 5.5).
 *
 * The simulation owns where the fire is and whether it has reached the
 * climber (`state.flameY`, stage 8a). Everything here is drawing: the wall,
 * the heat haze above it, the embers, the warning at the edges of the screen
 * and the distance readout at the bottom. None of it reads the clock into the
 * simulation or writes anything back, so a replay draws the same fire the
 * climber saw.
 *
 * **The look is Battlefield REDSEC's ring**, as the owner asked: a towering
 * wall of wildfire you do not survive touching, a red warning that grows as
 * it closes, and a readout that tells you how far away it is. Drawn in the
 * game's own style - bold shapes, an ink edge, warm light - rather than
 * photographically, so it sits with the art around it.
 *
 * Everything here is code. A delivered painting of the flame can replace the
 * tongues later, the way every other drawing in the game is art-optional.
 */
import {
  FLAME_DELAY_FRAMES,
  SCALE,
  type SimState,
  WORLD_H,
  WORLD_W,
  flameGapMetres,
  flameRising,
} from "@cosmic-jump/core";

/** The fire's colours, deepest first. Forge reds and oranges, with an ember-gold edge. */
export const FLAME_COLOURS = {
  ink: "#1C0A06",
  core: "#3A0905",
  deep: "#8E1307",
  red: "#D7260B",
  orange: "#FF6A13",
  gold: "#FFB21F",
  white: "#FFF1B8",
} as const;

/**
 * How close is close, in metres. Above `CALM` the readout is quiet; below
 * `WARN` it turns orange and the edges of the screen start to burn; below
 * `DANGER` it turns red and pulses. Drawing only.
 */
export const FLAME_CALM_METRES = 40;
export const FLAME_WARN_METRES = 25;
export const FLAME_DANGER_METRES = 12;

/** How far below the screen the fire is still felt as a glow at the bottom edge, in px. */
const GLOW_REACH_PX = 600;
/** How tall the flame tongues stand above the front, at most, in px. */
const TONGUE_HEIGHT = 46;

/** The front's screen y: where the fire is relative to the camera. */
export const flameScreenY = (state: SimState, worldTop: number): number =>
  (state.origin * SCALE + state.flameY) / SCALE - worldTop;

/** A fixed pseudo-random value in [0, 1) for an index. Drawing only. */
const hash01 = (n: number): number => {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
};

/**
 * One row of tongues along the front. `phase` animates them; `seed` gives each
 * row its own silhouette so the back row is not a copy of the front one.
 */
const tongues = (
  ctx: CanvasRenderingContext2D,
  front: number,
  height: number,
  count: number,
  phase: number,
  seed: number,
): void => {
  const width = WORLD_W / count;
  ctx.beginPath();
  ctx.moveTo(-8, WORLD_H + 4);
  ctx.lineTo(-8, front);
  for (let i = 0; i <= count; i += 1) {
    const x0 = (i - 0.5) * width;
    const x1 = x0 + width;
    const r = hash01(i + seed);
    const sway = Math.sin(phase * (1.3 + r) + i * 1.7) * 0.5 + 0.5;
    const tall = height * (0.45 + 0.55 * r) * (0.75 + 0.25 * sway);
    // The tip leans with the draught, and the flame's belly bulges the other
    // way, which is what makes it read as a flame rather than a spike.
    const lean = (Math.sin(phase * 0.9 + i * 2.3) * width) / 3;
    const tipX = (x0 + x1) / 2 + lean;
    const tipY = front - tall;
    ctx.bezierCurveTo(
      x0 - width * 0.05,
      front - tall * 0.45,
      tipX - width * 0.35 - lean * 0.5,
      front - tall * 0.75,
      tipX,
      tipY,
    );
    ctx.bezierCurveTo(
      tipX + width * 0.12,
      front - tall * 0.55,
      x1 + width * 0.08,
      front - tall * 0.35,
      x1,
      front,
    );
  }
  ctx.lineTo(WORLD_W + 8, front);
  ctx.lineTo(WORLD_W + 8, WORLD_H + 4);
  ctx.closePath();
};

/**
 * The wall of fire, in the world: drawn over the column and the climber,
 * because a climber it has reached is inside it.
 */
export const drawFlame = (
  ctx: CanvasRenderingContext2D,
  state: SimState,
  worldTop: number,
  now: number,
  reducedMotion: boolean,
): void => {
  if (!flameRising(state)) return;
  const front = flameScreenY(state, worldTop);
  const phase = reducedMotion ? 0 : now / 220;

  // Below the screen: felt, not seen. A glow along the bottom edge that
  // brightens as the fire approaches, so the threat is never out of mind.
  if (front > WORLD_H) {
    const below = front - WORLD_H;
    if (below > GLOW_REACH_PX) return;
    const strength = 1 - below / GLOW_REACH_PX;
    const glow = ctx.createLinearGradient(0, WORLD_H, 0, WORLD_H - 90 * strength - 10);
    glow.addColorStop(0, `rgba(255, 106, 19, ${0.55 * strength})`);
    glow.addColorStop(1, "rgba(255, 106, 19, 0)");
    ctx.fillStyle = glow;
    ctx.fillRect(0, WORLD_H - 100, WORLD_W, 100);
    return;
  }

  ctx.save();

  // Heat above the front: the air glows before the fire arrives.
  const haze = ctx.createLinearGradient(0, front, 0, front - 160);
  haze.addColorStop(0, "rgba(255, 120, 30, 0.42)");
  haze.addColorStop(0.5, "rgba(215, 38, 11, 0.14)");
  haze.addColorStop(1, "rgba(215, 38, 11, 0)");
  ctx.fillStyle = haze;
  ctx.fillRect(0, front - 160, WORLD_W, 160);

  // Smoke, the dark crown a wildfire wears: a few soft puffs riding up.
  if (!reducedMotion) {
    for (let i = 0; i < 7; i += 1) {
      const r = hash01(i + 40);
      const rise = ((now / 30 + r * 300) % 140) / 140;
      const x = ((i + 0.5) / 7) * WORLD_W + Math.sin(now / 900 + i) * 12;
      const y = front - TONGUE_HEIGHT - rise * 110;
      const size = 26 + r * 24 + rise * 30;
      // Soft-edged, so smoke reads as smoke and not as a dark disc.
      const puff = ctx.createRadialGradient(x, y, 0, x, y, size);
      puff.addColorStop(0, "rgba(58, 9, 5, 0.5)");
      puff.addColorStop(1, "rgba(58, 9, 5, 0)");
      ctx.globalAlpha = 1 - rise;
      ctx.fillStyle = puff;
      ctx.fillRect(x - size, y - size, size * 2, size * 2);
    }
    ctx.globalAlpha = 1;
  }

  // The body: three walls of tongues, back to front, each brighter and
  // shorter than the one behind it. The back one carries the ink edge that
  // every other drawing in the game has.
  const body = ctx.createLinearGradient(0, front - TONGUE_HEIGHT, 0, WORLD_H);
  body.addColorStop(0, FLAME_COLOURS.red);
  body.addColorStop(0.35, FLAME_COLOURS.deep);
  body.addColorStop(1, FLAME_COLOURS.core);
  tongues(ctx, front, TONGUE_HEIGHT * 1.25, 9, phase, 3);
  ctx.fillStyle = body;
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = FLAME_COLOURS.ink;
  ctx.lineJoin = "round";
  ctx.stroke();

  tongues(ctx, front + 10, TONGUE_HEIGHT * 0.95, 12, phase * 1.3 + 2, 17);
  ctx.fillStyle = FLAME_COLOURS.orange;
  ctx.fill();

  tongues(ctx, front + 22, TONGUE_HEIGHT * 0.6, 15, phase * 1.7 + 5, 29);
  ctx.fillStyle = FLAME_COLOURS.gold;
  ctx.fill();

  // The white-hot base of the front, and the dark heart below it.
  const heart = ctx.createLinearGradient(0, front + 26, 0, WORLD_H);
  heart.addColorStop(0, FLAME_COLOURS.white);
  heart.addColorStop(0.08, FLAME_COLOURS.gold);
  heart.addColorStop(0.3, FLAME_COLOURS.red);
  heart.addColorStop(1, FLAME_COLOURS.core);
  ctx.fillStyle = heart;
  ctx.fillRect(0, front + 26, WORLD_W, Math.max(0, WORLD_H - front));

  // Embers, thrown up off the front.
  if (!reducedMotion) {
    for (let i = 0; i < 28; i += 1) {
      const r = hash01(i);
      const life = ((now / 16 + r * 1000) % 90) / 90;
      const x = (r * WORLD_W + Math.sin(now / 400 + i) * 10 + WORLD_W) % WORLD_W;
      const y = front + 8 - life * (90 + r * 90);
      ctx.globalAlpha = 1 - life;
      ctx.fillStyle = i % 3 === 0 ? FLAME_COLOURS.white : FLAME_COLOURS.gold;
      ctx.fillRect(x, y, 2, 2);
    }
    ctx.globalAlpha = 1;
  }

  ctx.restore();
};

/**
 * The edges of the screen burning as the fire closes in, REDSEC's warning
 * that you are about to be caught. Drawn over the world, under the HUD.
 */
export const drawFlameWarning = (
  ctx: CanvasRenderingContext2D,
  state: SimState,
  now: number,
  reducedMotion: boolean,
): void => {
  if (!flameRising(state) || state.outcome !== "climbing") return;
  const gap = flameGapMetres(state);
  if (gap > FLAME_WARN_METRES) return;
  const closeness = 1 - gap / FLAME_WARN_METRES;
  const pulse =
    reducedMotion || gap > FLAME_DANGER_METRES ? 1 : 0.75 + 0.25 * Math.sin(now / 110);
  const strength = Math.min(1, closeness * pulse);

  ctx.save();
  const edge = 70;
  const sides: [number, number, number, number, number, number, number, number][] = [
    [0, 0, edge, 0, 0, 0, edge, WORLD_H],
    [WORLD_W, 0, WORLD_W - edge, 0, WORLD_W - edge, 0, edge, WORLD_H],
    [0, WORLD_H, 0, WORLD_H - edge * 1.6, 0, WORLD_H - edge * 1.6, WORLD_W, edge * 1.6],
  ];
  for (const [x0, y0, x1, y1, rx, ry, rw, rh] of sides) {
    const gradient = ctx.createLinearGradient(x0, y0, x1, y1);
    gradient.addColorStop(0, `rgba(215, 38, 11, ${0.55 * strength})`);
    gradient.addColorStop(1, "rgba(215, 38, 11, 0)");
    ctx.fillStyle = gradient;
    ctx.fillRect(rx, ry, rw, rh);
  }
  ctx.restore();
};

/** What the readout says and how loudly. Pure, so it can be tested. */
export interface FlameReadout {
  readonly text: string;
  readonly level: "waking" | "calm" | "warn" | "danger";
}

export const flameReadout = (state: SimState): FlameReadout | null => {
  if (!flameRising(state)) return null;
  if (state.frame < FLAME_DELAY_FRAMES) {
    const seconds = Math.ceil((FLAME_DELAY_FRAMES - state.frame) / 60);
    return { text: `FLAME IN ${seconds}`, level: "waking" };
  }
  const gap = flameGapMetres(state);
  const level =
    gap <= FLAME_DANGER_METRES ? "danger" : gap <= FLAME_WARN_METRES ? "warn" : "calm";
  return { text: `${gap} m`, level };
};

/**
 * The distance readout: bottom centre, a dark pill with the fire's colour on
 * it and the metres between the climber's feet and the front. A small flame
 * and a down chevron say what the number is without a word of copy.
 */
export const drawFlameHud = (
  ctx: CanvasRenderingContext2D,
  state: SimState,
  now: number,
  reducedMotion: boolean,
  displayFace: string,
): void => {
  const readout = flameReadout(state);
  if (readout === null || state.outcome !== "climbing") return;

  const accent =
    readout.level === "danger"
      ? FLAME_COLOURS.red
      : readout.level === "warn"
        ? FLAME_COLOURS.orange
        : FLAME_COLOURS.gold;
  const pulse =
    readout.level === "danger" && !reducedMotion ? 1 + 0.06 * Math.sin(now / 90) : 1;

  ctx.save();
  ctx.font = `20px ${displayFace}`;
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  const textWidth = ctx.measureText(readout.text).width;
  const icon = 16;
  const chevron = readout.level === "waking" ? 0 : 14;
  const width = 14 + icon + 8 + textWidth + (chevron === 0 ? 0 : 6 + chevron) + 14;
  const height = 34;
  const cx = WORLD_W / 2;
  const cy = WORLD_H - 30;

  ctx.translate(cx, cy);
  ctx.scale(pulse, pulse);
  const left = -width / 2;

  // The pill.
  ctx.beginPath();
  ctx.roundRect(left, -height / 2, width, height, height / 2);
  ctx.fillStyle = "rgba(20, 8, 6, 0.82)";
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = accent;
  ctx.stroke();

  // A flame glyph: one tongue, gold inside red.
  const ix = left + 14 + icon / 2;
  const glyph = (scale: number, colour: string): void => {
    ctx.beginPath();
    ctx.moveTo(ix, 9 * scale);
    ctx.bezierCurveTo(ix - 8 * scale, 6 * scale, ix - 7 * scale, -2 * scale, ix - 1 * scale, -10 * scale);
    ctx.bezierCurveTo(ix + 0 * scale, -4 * scale, ix + 7 * scale, -2 * scale, ix + 7 * scale, 3 * scale);
    ctx.bezierCurveTo(ix + 7 * scale, 7 * scale, ix + 4 * scale, 9 * scale, ix, 9 * scale);
    ctx.fillStyle = colour;
    ctx.fill();
  };
  glyph(1, accent);
  glyph(0.55, FLAME_COLOURS.white);

  // The number.
  ctx.fillStyle = readout.level === "danger" ? FLAME_COLOURS.white : "#F2E9DE";
  const tx = left + 14 + icon + 8;
  ctx.fillText(readout.text, tx, 1);

  // The chevron: the fire is below you.
  if (chevron > 0) {
    const vx = tx + textWidth + 6 + chevron / 2;
    ctx.beginPath();
    ctx.moveTo(vx - 6, -3);
    ctx.lineTo(vx, 4);
    ctx.lineTo(vx + 6, -3);
    ctx.lineWidth = 2.5;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.strokeStyle = accent;
    ctx.stroke();
  }
  ctx.restore();
};

/**
 * The Cinder climb's grade, until its band art arrives (amendment 5.7): the
 * classic bands warmed toward forge light, with a few embers drifting across
 * the whole screen. Subtle on purpose - it is a stand-in, and the bands it is
 * standing in for are delivered as paintings.
 */
export const drawCinderGrade = (
  ctx: CanvasRenderingContext2D,
  worldTop: number,
  now: number,
  reducedMotion: boolean,
): void => {
  ctx.save();
  ctx.globalCompositeOperation = "soft-light";
  ctx.fillStyle = "rgba(255, 90, 20, 0.45)";
  ctx.fillRect(0, 0, WORLD_W, WORLD_H);
  ctx.globalCompositeOperation = "source-over";
  if (!reducedMotion) {
    for (let i = 0; i < 16; i += 1) {
      const r = hash01(i + 90);
      // Tied to the world rather than the screen, so they drift past as the
      // climber rises instead of riding along with the camera.
      const span = WORLD_H + 80;
      const y = ((((r * span - worldTop * 0.6 - now / 40) % span) + span) % span) - 40;
      const x = (r * 997 + Math.sin(now / 700 + i) * 18 + WORLD_W) % WORLD_W;
      ctx.globalAlpha = 0.5 + 0.5 * Math.sin(now / 200 + i);
      ctx.fillStyle = i % 2 === 0 ? FLAME_COLOURS.gold : FLAME_COLOURS.orange;
      ctx.fillRect(x, y, 2, 2);
    }
  }
  ctx.restore();
};
