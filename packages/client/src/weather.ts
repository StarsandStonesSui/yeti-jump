/**
 * Weather (amendment 1 section 6).
 *
 * ALL of this is render layer. No particle, shimmer or flash reads from or
 * writes to SimState, and none of it touches the simulation's PRNG. This module
 * has its own generator, seeded from the wall clock at startup: effects are
 * allowed to be non-deterministic, the simulation is not.
 */
import { PX_PER_METRE, WORLD_H, WORLD_W } from "@cosmic-jump/core";
import { bandAccent, identity, isSummitBand, withAlpha } from "./theme.js";

/** Hard ceiling on particles on screen at once, before any quality reduction. */
export const PARTICLE_CAP = 120;

/** Lightning may not flash more often than this, well inside the 3/second threshold. */
/**
 * Cloud white. Its own colour rather than a band's accent: the bundle may not
 * carry the band table (amendment 4.2.2), and a literal copied out of it is
 * the table arriving one entry at a time.
 */
const CLOUD_WHITE = "#F3E6CE";

const FLASH_INTERVAL_MS = 2500;
const FLASH_PEAK = 0.45;
const FLASH_DECAY_MS = 260;

type Kind = "mote" | "streak" | "grain" | "rain" | "leaf" | "sleet" | "snow";

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  alpha: number;
  rotation: number;
  spin: number;
  kind: Kind;
  layer: number;
}

const wrap = (value: number, span: number): number => ((value % span) + span) % span;

/** mulberry32: small, fast, and nothing to do with the simulation's stream. */
const makeRandom = (seed: number) => {
  let state = seed >>> 0;
  return (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

/**
 * What falls in a band (amendment 1 section 6). This used to be a table right
 * here, one row per band - which is the band count, and the band count is the
 * one thing the client may not have (amendment 4.2.2). It now arrives with the
 * band, from the chunk whose rows first reach it.
 */
const FALLING: readonly string[] = ["mote", "streak", "rain", "sleet", "snow"];

const planFor = (band: number): { kind: Kind | null; count: number } => {
  const { kind, count } = identity(band).weather;
  if (kind === null || !FALLING.includes(kind)) return { kind: null, count: 0 };
  return { kind: kind as Kind, count };
};

const GRAIN_COUNT = 6;
const LEAF_COUNT = 8;

export class Weather {
  private readonly random = makeRandom(Math.floor(performance.now() * 1000) ^ 0x9e3779b9);
  private particles: Particle[] = [];
  private band = -1;
  private reduced: boolean;
  private halved = false;
  private effectsOff = false;

  /** Flash state. Time based, so the cadence is the same at any frame rate. */
  private lastFlashAt = -Infinity;
  private flashStartedAt = -Infinity;
  private nextFlashAt = 0;

  private wind = 0;
  private windPhase = 0;
  private puffs: { x: number; y: number; life: number }[] = [];

  private starLayer: HTMLCanvasElement | null = null;
  private clouds: HTMLCanvasElement | null = null;

  constructor(reducedMotion: boolean) {
    this.reduced = reducedMotion;
  }

  setReducedMotion(reduced: boolean): void {
    this.reduced = reduced;
  }

  /** Ladder rung 1: halve every particle budget. */
  halveBudgets(): void {
    if (this.halved) return;
    this.halved = true;
    this.band = -1; // force a rebuild at the smaller budget
  }

  /** Ladder rung 2: stop heat shimmer and the aurora curtains. */
  disableEffects(): void {
    this.effectsOff = true;
  }

  get degraded(): boolean {
    return this.halved;
  }

  get particleCount(): number {
    return this.particles.length;
  }

  /** A landing in the frost band puffs breath fog. Render-only, called by the renderer. */
  noteLanding(x: number, y: number): void {
    if (this.band !== 6 || this.reduced) return;
    if (this.puffs.length > 6) this.puffs.shift();
    this.puffs.push({ x, y, life: 1 });
  }

  /** Budgets halve when the frame-time guard fires, before the glass is touched. */
  private budget(count: number): number {
    const wanted = this.halved ? Math.ceil(count / 2) : count;
    return Math.min(wanted, PARTICLE_CAP);
  }

  private spawn(kind: Kind, layer: number, seeded: boolean): Particle {
    const r = this.random;
    const particle: Particle = {
      x: r() * (WORLD_W + 64) - 32,
      y: seeded ? r() * (WORLD_H + 128) - 64 : -64 - r() * 40,
      vx: 0,
      vy: 0,
      size: 1,
      alpha: 0.5 + r() * 0.5,
      rotation: r() * 6.283,
      spin: (r() - 0.5) * 0.12,
      kind,
      layer,
    };

    if (kind === "mote") {
      particle.vx = (r() - 0.5) * 0.25;
      particle.vy = -0.18 - r() * 0.35;
      particle.size = 1 + r() * 1.6;
      particle.y = seeded ? particle.y : WORLD_H + 40 + r() * 40;
    } else if (kind === "streak") {
      particle.vx = -3.2 - r() * 3.4;
      particle.vy = (r() - 0.5) * 0.3;
      particle.size = 5 + r() * 12;
      particle.alpha = 0.18 + r() * 0.3;
    } else if (kind === "grain") {
      particle.vx = -1.6 - r() * 1.6;
      particle.vy = 0.2 + r() * 0.5;
      particle.size = 2 + r() * 2.5;
      particle.alpha = 0.35 + r() * 0.4;
    } else if (kind === "rain") {
      particle.vy = 7 + r() * 5;
      particle.vx = -1.6 - r() * 1.2;
      particle.size = 6 + r() * 9;
      particle.alpha = 0.2 + r() * 0.3;
    } else if (kind === "leaf") {
      particle.vy = 1.1 + r() * 1.4;
      particle.vx = -0.8 - r() * 1.2;
      particle.size = 3 + r() * 3;
      particle.alpha = 0.6 + r() * 0.4;
    } else if (kind === "sleet") {
      particle.vy = 5 + r() * 4;
      particle.vx = -1 - r() * 1.4;
      particle.size = 1 + r() * 1.4;
      particle.alpha = 0.4 + r() * 0.4;
    } else if (kind === "snow") {
      // Three depth layers: nearer flakes are bigger, faster and drift wider.
      const depth = layer + 1;
      particle.vy = 0.5 + depth * 0.55 + r() * 0.5;
      particle.vx = (r() - 0.5) * 0.6;
      particle.size = 0.8 + depth * 0.7 + r() * 0.5;
      particle.alpha = 0.25 + depth * 0.22;
    }
    return particle;
  }

  private rebuild(band: number): void {
    this.band = band;
    this.particles = [];
    this.puffs = [];
    if (isSummitBand(band)) return; // nothing moves at the summit

    const plan = planFor(band);
    if (plan.kind === null) return;

    const count = this.budget(plan.count);
    for (let i = 0; i < count; i += 1) {
      const layer = plan.kind === "snow" ? i % 3 : 0;
      this.particles.push(this.spawn(plan.kind, layer, true));
    }
    if (band === 2) {
      for (let i = 0; i < this.budget(GRAIN_COUNT); i += 1) {
        this.particles.push(this.spawn("grain", 0, true));
      }
    }
    if (band === 3) {
      for (let i = 0; i < this.budget(LEAF_COUNT); i += 1) {
        this.particles.push(this.spawn("leaf", 0, true));
      }
    }
  }

  /**
   * @param cameraDeltaPx how far the camera moved this frame, so particles hold
   *        their place in the world rather than riding along with the view.
   */
  update(band: number, cameraDeltaPx: number, deltaMs: number, now: number): void {
    if (band !== this.band) {
      this.rebuild(band);
      // Do not greet the player with a lightning strike on the first frame of
      // the storm; let them arrive first.
      this.nextFlashAt = now + 1400;
    }

    const step = Math.min(3, deltaMs / (1000 / 60));
    const speed = this.reduced ? 0.5 : 1;

    this.windPhase += deltaMs;
    this.wind = Math.sin(this.windPhase / 2200) * (band === 3 || band === 7 ? 1.6 : 0.6);

    for (const particle of this.particles) {
      particle.x += (particle.vx + this.wind * (particle.kind === "snow" ? 1 : 0.4)) * step * speed;
      particle.y += particle.vy * step * speed;
      particle.y -= cameraDeltaPx;
      particle.rotation += particle.spin * step * speed;

      // Wrapped by modulo, not by one step: the camera can move a long way in
      // a single frame during the fall-back sequence, and a particle that
      // jumped a thousand pixels must still come back.
      particle.x = wrap(particle.x + 40, WORLD_W + 80) - 40;
      particle.y = wrap(particle.y + 80, WORLD_H + 160) - 80;
    }

    for (const puff of this.puffs) puff.life -= step / 45;
    this.puffs = this.puffs.filter((puff) => puff.life > 0);

    // Lightning, band 5 only, and never under reduced motion.
    if (band === 4 && !this.reduced) {
      if (now >= this.nextFlashAt && now - this.lastFlashAt >= FLASH_INTERVAL_MS) {
        this.flashStartedAt = now;
        this.lastFlashAt = now;
        this.nextFlashAt = now + FLASH_INTERVAL_MS + this.random() * 3500;
      }
    }
  }

  /** Heat shimmer displaces the background grain, and nothing else. */
  grainOffset(line: number): number {
    if (this.band !== 1 || this.reduced || this.effectsOff) return 0;
    return Math.sin(this.windPhase / 600 + line * 0.7) * 1.5;
  }

  /** Static fields are drawn once and blitted, never rebuilt per particle per frame. */
  private ensureStarLayer(count: number): HTMLCanvasElement {
    if (this.starLayer) return this.starLayer;
    const canvas = document.createElement("canvas");
    canvas.width = WORLD_W;
    canvas.height = WORLD_H;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      for (let i = 0; i < count; i += 1) {
        const size = this.random() < 0.9 ? 1 : 2;
        ctx.globalAlpha = 0.25 + this.random() * 0.7;
        ctx.fillStyle = this.random() < 0.85 ? "#FFFFFF" : "#BFD8FF";
        ctx.fillRect(this.random() * WORLD_W, this.random() * WORLD_H, size, size);
      }
    }
    this.starLayer = canvas;
    return canvas;
  }

  private ensureClouds(): HTMLCanvasElement {
    if (this.clouds) return this.clouds;
    const canvas = document.createElement("canvas");
    canvas.width = WORLD_W;
    canvas.height = 120;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.fillStyle = CLOUD_WHITE;
      for (let i = 0; i < 14; i += 1) {
        ctx.globalAlpha = 0.1 + this.random() * 0.14;
        ctx.beginPath();
        ctx.ellipse(
          this.random() * WORLD_W,
          40 + this.random() * 60,
          (50 + this.random() * 110) / 2,
          (14 + this.random() * 22) / 2,
          0,
          0,
          Math.PI * 2,
        );
        ctx.fill();
      }
    }
    this.clouds = canvas;
    return canvas;
  }

  /** Everything that belongs behind the platforms, lightning included. */
  drawBehind(ctx: CanvasRenderingContext2D, worldTop: number, metres: number, now: number): void {
    const band = this.band;
    const accent = bandAccent(band);

    if (band === 0) {
      const mist = ctx.createLinearGradient(0, WORLD_H * 0.6, 0, WORLD_H);
      mist.addColorStop(0, withAlpha(accent, 0));
      mist.addColorStop(1, withAlpha(accent, 0.13));
      ctx.fillStyle = mist;
      ctx.fillRect(0, WORLD_H * 0.6, WORLD_W, WORLD_H * 0.4);
    }

    if (band === 4) {
      // Behind the platform layer, capped, and never flashing under reduced motion.
      if (this.reduced) {
        ctx.fillStyle = "rgba(255, 255, 255, 0.06)";
        ctx.fillRect(0, 0, WORLD_W, WORLD_H);
      } else {
        const age = now - this.flashStartedAt;
        if (age >= 0 && age < FLASH_DECAY_MS) {
          const strength = FLASH_PEAK * (1 - age / FLASH_DECAY_MS);
          ctx.fillStyle = "rgba(214, 233, 255, " + strength + ")";
          ctx.fillRect(0, 0, WORLD_W, WORLD_H);
        }
      }
    }

    if (band === 5) {
      const bloom = ctx.createLinearGradient(0, 0, 0, WORLD_H * 0.45);
      bloom.addColorStop(0, withAlpha(accent, 0.22));
      bloom.addColorStop(1, withAlpha(accent, 0));
      ctx.fillStyle = bloom;
      ctx.fillRect(0, 0, WORLD_W, WORLD_H * 0.45);

      const clouds = this.ensureClouds();
      const drift = this.reduced ? 0 : this.windPhase / 90;
      for (let layer = 0; layer < 2; layer += 1) {
        const offset = ((drift * (layer === 0 ? 1 : 0.55)) % (WORLD_W * 2)) - WORLD_W;
        ctx.globalAlpha = layer === 0 ? 0.85 : 0.5;
        ctx.drawImage(clouds, -offset, WORLD_H - 150 + layer * 26);
        ctx.drawImage(clouds, -offset + WORLD_W, WORLD_H - 150 + layer * 26);
      }
      ctx.globalAlpha = 1;
    }

    if (band === 8 || band === 9 || isSummitBand(band)) {
      const stars = this.ensureStarLayer(band === 8 ? 90 : 220);
      const parallax = ((-worldTop * 0.06) % WORLD_H) - WORLD_H;
      ctx.globalAlpha = band === 8 ? 0.55 : 0.9;
      ctx.drawImage(stars, 0, parallax);
      ctx.drawImage(stars, 0, parallax + WORLD_H);
      ctx.globalAlpha = 1;
    }

    if (band === 8) {
      const boundary = -4000 * PX_PER_METRE - worldTop;
      if (boundary > -60 && boundary < WORLD_H + 60) {
        const glow = ctx.createLinearGradient(0, boundary - 90, 0, boundary + 10);
        glow.addColorStop(0, withAlpha(accent, 0));
        glow.addColorStop(1, withAlpha(accent, 0.3));
        ctx.fillStyle = glow;
        ctx.fillRect(0, boundary - 90, WORLD_W, 100);
      }
      const tight = Math.min(1, Math.max(0, (metres - 4000) / 500));
      const vignette = ctx.createRadialGradient(
        WORLD_W / 2,
        WORLD_H / 2,
        WORLD_H * (0.46 - tight * 0.2),
        WORLD_W / 2,
        WORLD_H / 2,
        WORLD_H * 0.78,
      );
      vignette.addColorStop(0, "rgba(0, 0, 0, 0)");
      vignette.addColorStop(1, "rgba(0, 0, 0, " + (0.35 + tight * 0.3) + ")");
      ctx.fillStyle = vignette;
      ctx.fillRect(0, 0, WORLD_W, WORLD_H);
    }
  }

  /** Aurora and the summit glow, both drawn behind the platforms as well. */
  drawAtmosphere(ctx: CanvasRenderingContext2D, worldTop: number): void {
    const band = this.band;

    if (band === 9 && !this.effectsOff) {
      const accent = bandAccent(9);
      const alt = identity(9).accentAlt ?? accent;
      // Additive curtains on slow independent phases; static, not removed,
      // under reduced motion.
      ctx.globalCompositeOperation = "lighter";
      for (let i = 0; i < 3; i += 1) {
        const phase = this.reduced ? i * 2.1 : this.windPhase / (3400 + i * 900) + i * 2.1;
        const centre = WORLD_W * (0.25 + 0.25 * i) + Math.sin(phase) * 46;
        const curtain = ctx.createLinearGradient(centre - 52, 0, centre + 52, 0);
        const colour = i === 1 ? alt : accent;
        curtain.addColorStop(0, withAlpha(colour, 0));
        curtain.addColorStop(0.5, withAlpha(colour, 0.16));
        curtain.addColorStop(1, withAlpha(colour, 0));
        ctx.fillStyle = curtain;
        ctx.fillRect(centre - 52, 0, 104, WORLD_H * 0.8);
      }
      ctx.globalCompositeOperation = "source-over";
    }

    if (isSummitBand(band)) {
      const accent = bandAccent(band);
      const summitY = -5000 * PX_PER_METRE - worldTop;
      const glow = ctx.createRadialGradient(WORLD_W / 2, summitY, 10, WORLD_W / 2, summitY, WORLD_H * 0.6);
      glow.addColorStop(0, withAlpha(accent, 0.24));
      glow.addColorStop(1, withAlpha(accent, 0));
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, WORLD_W, WORLD_H);
    }
  }

  /** Particles, in front of the platforms. */
  drawFront(ctx: CanvasRenderingContext2D): void {
    if (this.band < 0) return;
    const accent = bandAccent(this.band);

    for (const particle of this.particles) {
      ctx.globalAlpha = particle.alpha;
      ctx.fillStyle = accent;

      if (particle.kind === "rain" || particle.kind === "streak") {
        ctx.strokeStyle = accent;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(particle.x, particle.y);
        if (particle.kind === "rain") {
          ctx.lineTo(particle.x - particle.size * 0.28, particle.y + particle.size);
        } else {
          ctx.lineTo(particle.x + particle.size, particle.y);
        }
        ctx.stroke();
      } else if (particle.kind === "leaf" || particle.kind === "grain") {
        ctx.save();
        ctx.translate(particle.x, particle.y);
        ctx.rotate(particle.rotation);
        ctx.fillRect(-particle.size, -particle.size / 2, particle.size * 2, particle.size);
        ctx.restore();
      } else {
        ctx.fillRect(particle.x, particle.y, particle.size, particle.size);
      }
    }

    for (const puff of this.puffs) {
      ctx.globalAlpha = puff.life * 0.32;
      ctx.fillStyle = "#FFFFFF";
      ctx.beginPath();
      ctx.arc(puff.x, puff.y, 5 + (1 - puff.life) * 12, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.globalAlpha = 1;
  }
}
