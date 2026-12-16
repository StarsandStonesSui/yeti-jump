/**
 * The game loop and screen flow (spec 7.1, 7.3).
 *
 * Fixed-timestep accumulator at 60 Hz with render interpolation. The simulation
 * never sees wall-clock time, and interpolated values are display-only.
 */
import {
  type ChunkSource,
  Column,
  MAX_FRAMES,
  PX_PER_METRE,
  SCALE,
  type SimState,
  Weapon,
  absoluteY,
  canFire,
  createState,
  activeWeapon,
  slotWeapon,
  metresFrom,
  rocketing,
  statsOf,
  step,
} from "@cosmic-jump/core";
import { Renderer, type Snapshot, snapshot } from "./render.js";
import { Input } from "./input.js";
import { bandIndexForMetres } from "./theme.js";
import type { SoundWatch } from "./sound/observer.js";

/**
 * How ready the weapon is, 0 to 1. One when it can fire now.
 *
 * The cooldown counts down from the weapon's own length, so the fraction is
 * what is left of it inverted - and a weapon with no cooldown at all (none
 * chosen) reads as ready, because there is nothing to wait for.
 *
 * **It is the active weapon's cooldown, not the faction's.** A Ray Gun or a
 * Crossbow displaces the faction weapon and keeps its own cooldown in
 * `slotCooldown`, while the faction's goes on counting down underneath
 * (4.5.5, 4.5.6). The control has to show the one the button will fire - and
 * a Tiny Witch displaces nothing, so with her in the slot it still shows the
 * faction's (4.5.7).
 */
const weaponReadiness = (state: SimState): number => {
  const weapon = activeWeapon(state);
  if (weapon === Weapon.NONE) return 1;
  const total = statsOf(weapon).cooldown;
  const left = weapon === slotWeapon(state) ? state.slotCooldown : state.cooldown;
  if (total <= 0 || left <= 0) return 1;
  return Math.max(0, Math.min(1, 1 - left / total));
};

/** Whether the climber is mid-attack, which the attack pose is drawn for. */
const attacking = (state: SimState): boolean => {
  const weapon = activeWeapon(state);
  if (weapon === Weapon.NONE) return false;
  return weapon === slotWeapon(state) ? state.slotAction >= 0 : state.action >= 0;
};

const STEP_MS = 1000 / 60;
const MAX_DELTA_MS = 250;
/** How long the camera takes to fall back to 0 m after a climb ends. */
const FALL_MS = 2400;
/** Land, settle, light, crown: the summit sequence, then the panel. */
const SUMMIT_MS = 2700;
/** How far the camera drifts up to centre the player and the bar. */
const SUMMIT_LIFT_PX = 70;

export type Phase = "attract" | "ready" | "climbing" | "falling" | "summit" | "result";

export interface RunOutcome {
  steer: Int8Array;
  /** Held or not, frame by frame. The same length as `steer` (tape v2). */
  fire: Int8Array;
  /**
   * The faction the run was **simulated** with, captured when the run was
   * armed rather than read at submission time.
   *
   * A player can change character while a run is on screen - the browser suite
   * does it mid-climb to prove it changes nothing - so the faction that
   * decided the weapon has to be the one that goes in the tape. Reading it at
   * submission would let a costume change after the fact describe a run that
   * never happened.
   */
  factionId: number;
  /** The costume, for a replay. Captured at the same moment, for the same reason. */
  characterId: string;
  /**
   * The climb (amendment 5), captured when the run was armed for the same
   * reason the faction is: it changes the simulation, so it has to describe
   * the run that happened, not whatever the menu says now.
   */
  modeId: number;
  metres: number;
  frames: number;
  summited: boolean;
}

export interface GameCallbacks {
  onPhase: (phase: Phase) => void;
  onResult: (outcome: RunOutcome) => void;
  /** A watched replay finished. Nothing is submitted for these. */
  onReplayEnd: () => void;
  onGlassDowngrade: () => void;
  /**
   * The simulation is waiting for a chunk, or has stopped waiting. No frames
   * advance and no input is recorded while it is true (amendment 4.1.9).
   */
  onBuffering: (buffering: boolean) => void;
  /**
   * How ready the weapon is, 0 to 1, and whether the climber is mid-attack.
   * Called once per rendered frame so the fire control can show it.
   *
   * It carries a fraction rather than a frame count because the control shows
   * a sweep and the altitude readout stays the only number on screen.
   *
   * **And which weapon the button would fire, and whether it could fire now**
   * (amendment 4 v1.6, decision E). The two are separate on purpose: `ready`
   * is how far through a cooldown the weapon is, which the sweep draws, and
   * `canFire` is whether pressing fire would do anything at all - which is
   * also false through the Balloon's craft and the Barrier's active window,
   * where the cooldown says the weapon is partly recovered.
   */
  onWeapon: (ready: number, attacking: boolean, weapon: Weapon, canFire: boolean) => void;
}

/**
 * What the game needs from a run beyond its column: somewhere to keep the
 * horizon full. A plain source with every chunk in hand - a replay of a
 * finished run, or a test - supplies nothing and never pauses.
 */
export interface Horizon {
  /**
   * `rocketing` asks for the Rocket's whole burst at once rather than a chunk
   * at a time (amendment 4.5.4): 200 m climbed in four seconds outruns the
   * ordinary two-chunk horizon, and a Rocket interrupted by a loading state is
   * worse than the small extra reveal, which the burst's fixed distance bounds.
   */
  pump: (currentChunk: number, frame: number, rocketing?: boolean) => void;
  noteWaiting: (frame: number) => void;
  noteRunning: (frame: number) => void;
}

export class Game {
  private phase: Phase = "attract";
  private horizon: Horizon | null = null;
  private bufferingNow = false;
  column: Column | null = null;
  state: SimState | null = null;
  private tape: number[] = [];
  private fireTape: number[] = [];
  /** When set, steering comes from this tape instead of from the player. */
  private playback: Int8Array | null = null;
  private playbackFire: Int8Array | null = null;
  /** Fixed for the run, from the character chosen before it was armed. */
  private factionId = 0;
  private characterId = "";
  /** Fixed for the run, like the faction (amendment 5). */
  private modeId = 0;
  private previous: Snapshot | null = null;
  private current: Snapshot | null = null;

  private accumulator = 0;
  private lastTime = 0;
  private paused = false;

  private fallStart = 0;
  private fallFrom = 0;
  private summitStart = 0;
  private summitFrom = 0;
  private highestBand = 0;

  private readonly frameTimes: number[] = [];
  private slowSince = 0;
  private glassOff = false;
  /** How far down the degradation ladder this session has gone. Never reverses. */
  private rung = 0;

  private readonly reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  /**
   * What listens to the simulation and makes the noise (Phase 3G).
   *
   * Optional, and the loop works without one: a test that drives `Game`
   * directly, and the first frames before the player's first tap, both run
   * with nothing attached. **Reduced motion does not silence it** - decision
   * E says the sounds still play, because a sound is not motion.
   */
  private sound: SoundWatch | null = null;

  constructor(
    private readonly renderer: Renderer,
    private readonly input: Input,
    private readonly callbacks: GameCallbacks,
  ) {
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") this.paused = true;
    });
  }

  /**
   * Gives the loop something to make sound with (Phase 3G).
   *
   * Set once at start-up rather than in the constructor, so that a `Game`
   * built in a test is silent by default and nothing about the loop depends
   * on there being an audio context.
   */
  attachSound(sound: SoundWatch): void {
    this.sound = sound;
  }

  get currentPhase(): Phase {
    return this.phase;
  }

  get watching(): boolean {
    return this.playback !== null;
  }

  get metres(): number {
    return this.state ? metresFrom(this.state, this.column?.summitMetres ?? null) : 0;
  }

  /** True while the simulation is held waiting for a chunk. */
  get buffering(): boolean {
    return this.bufferingNow;
  }

  get frames(): number {
    return this.state ? this.state.frame : 0;
  }

  get summited(): boolean {
    return this.state !== null && this.state.outcome === "summited";
  }

  private setPhase(phase: Phase): void {
    this.phase = phase;
    this.callbacks.onPhase(phase);
  }

  /** Builds a fresh column and state; the player rests on the starting platform. */
  arm(
    source: ChunkSource,
    horizon: Horizon | null = null,
    identity: { factionId?: number; characterId?: string; modeId?: number } = {},
  ): void {
    this.horizon = horizon;
    this.factionId = identity.factionId ?? 0;
    this.characterId = identity.characterId ?? "";
    this.modeId = identity.modeId ?? 0;
    this.column = new Column(source);
    this.state = createState(this.column, this.factionId, this.modeId);
    this.tape = [];
    this.fireTape = [];
    this.playback = null;
    this.playbackFire = null;
    this.previous = snapshot(this.state);
    this.current = this.previous;
    this.accumulator = 0;
    this.highestBand = 0;
    this.setBuffering(false);
    // A new run is a new set of transitions, and a Rocket that was burning
    // when the last one was abandoned has to stop burning.
    this.sound?.forget();
    this.renderer.clearLabel();
    this.input.releaseAll();
    this.setPhase("ready");
  }

  /**
   * Re-takes both interpolation snapshots from the live state.
   *
   * The renderer draws between two snapshots, so moving the state by hand -
   * which the browser suite and the debug console both do - otherwise draws
   * the old position for ever. A frame used to do this as a side effect; a
   * frame can now be refused while a chunk is in flight, so it needs saying.
   */
  resnap(): void {
    if (!this.state) return;
    this.previous = snapshot(this.state);
    this.current = this.previous;
  }

  toAttract(): void {
    this.setPhase("attract");
  }

  /** First tap begins frame 0. */
  begin(): void {
    if (this.phase !== "ready" || !this.state) return;
    this.accumulator = 0;
    this.lastTime = performance.now();
    this.sound?.runStarted();
    this.setPhase("climbing");
  }

  /**
   * Watches a recorded run back. The tape drives the same step function the
   * player drives, so a replay is the run, not an animation of it.
   */
  watch(
    source: ChunkSource,
    steer: Int8Array,
    horizon: Horizon | null = null,
    tape: { fire?: Int8Array; factionId?: number; modeId?: number } = {},
  ): void {
    this.arm(source, horizon, {
      ...(tape.factionId === undefined ? {} : { factionId: tape.factionId }),
      // A replay climbs the climb it was recorded in, flame and all.
      ...(tape.modeId === undefined ? {} : { modeId: tape.modeId }),
    });
    this.playback = steer;
    this.playbackFire = tape.fire ?? null;
    this.accumulator = 0;
    this.lastTime = performance.now();
    this.setPhase("climbing");
  }

  /**
   * Leaves a replay early. The tape is dropped where it stands: nothing is
   * recorded, submitted, or reported as a finished run.
   */
  abandonReplay(to: "attract" | "result"): void {
    if (this.playback === null) return;
    this.playback = null;
    this.playbackFire = null;
    this.accumulator = 0;
    this.sound?.forget();
    this.renderer.clearLabel();
    this.setPhase(to);
  }

  start(): void {
    this.lastTime = performance.now();
    const tick = (now: number): void => {
      this.tick(now);
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  private tick(now: number): void {
    const raw = now - this.lastTime;
    this.lastTime = now;

    // On resume, discard the accumulator rather than simulating the gap.
    if (this.paused) {
      this.paused = false;
      this.accumulator = 0;
      this.input.releaseAll();
      this.render(0, 0, now);
      return;
    }

    this.watchFrameTime(raw);

    if (this.phase === "climbing") this.simulate(Math.min(raw, MAX_DELTA_MS));
    this.render(this.phase === "climbing" ? this.accumulator / STEP_MS : 0, Math.min(raw, MAX_DELTA_MS), now);
  }

  private setBuffering(buffering: boolean): void {
    if (this.bufferingNow === buffering) return;
    this.bufferingNow = buffering;
    this.callbacks.onBuffering(buffering);
  }

  private simulate(deltaMs: number): void {
    const state = this.state;
    const column = this.column;
    if (!state || !column) return;

    // Asking for more column happens here, once a frame, outside the
    // simulation: the core must never wait on a network request. A burning
    // Rocket raises the horizon by its own burst, so the four seconds it takes
    // to climb 200 m never meet a chunk that has not been asked for.
    this.horizon?.pump(column.currentChunk, state.frame, rocketing(state));

    this.accumulator += deltaMs;
    while (this.accumulator >= STEP_MS) {
      if (this.playback !== null && this.tape.length >= this.playback.length) {
        this.accumulator = 0;
        this.endRun();
        return;
      }
      const steer =
        this.playback === null
          ? this.input.resolve()
          : (this.playback[this.tape.length] as number);
      // A replay with no fire track is a v1 tape, which fired nothing.
      const fire =
        this.playback === null
          ? this.input.resolveFire()
          : ((this.playbackFire?.[this.tape.length] ?? 0) as number);
      const before = this.current;
      // A refused frame is a missing chunk. Nothing advanced and nothing was
      // recorded, so the tape and the trace hash are the same as they would
      // have been had the key been there all along (amendment 4.1.9).
      if (!step(state, steer, fire, column)) {
        this.previous = before;
        this.accumulator = 0;
        this.setBuffering(true);
        this.horizon?.noteWaiting(state.frame);
        return;
      }
      this.setBuffering(false);
      this.horizon?.noteRunning(state.frame);
      this.previous = before;
      this.tape.push(steer);
      this.fireTape.push(fire);
      this.current = snapshot(state);
      this.accumulator -= STEP_MS;

      const band = bandIndexForMetres(metresFrom(state, column.summitMetres));
      // Sound, once per **successful** frame and after it (Phase 3G, decision
      // D). A refused frame returned above, so a buffering pause is silent
      // without needing to know about buffering; and the band is handed over
      // rather than worked out there, because how many bands there are is
      // secret and the sound layer is not told (amendment 4.2.2).
      this.sound?.observe(state, column, band);
      if (band > this.highestBand) {
        this.highestBand = band;
        this.renderer.announceBand(band);
      }

      if (state.outcome !== "climbing") {
        this.accumulator = 0;
        this.endRun();
        return;
      }
    }
  }

  /**
   * The climb so far, as the two tracks and the faction (amendment 4.1.6).
   *
   * Every chunk request carries it, because the server bounds what it will
   * hand over by replaying it. Returned as tracks rather than as an encoded
   * tape so that the one place that knows the build string keeps knowing it,
   * and copied rather than shared so a request in flight cannot see frames
   * that were recorded after it was issued.
   */
  tapeSoFar(): {
    steer: Int8Array;
    fire: Int8Array;
    factionId: number;
    modeId: number;
    frames: number;
  } {
    return {
      steer: Int8Array.from(this.tape),
      fire: Int8Array.from(this.fireTape),
      factionId: this.factionId,
      modeId: this.modeId,
      frames: this.state?.frame ?? 0,
    };
  }

  private endRun(): void {
    const state = this.state;
    const column = this.column;
    if (!state || !column) return;

    const wasReplay = this.playback !== null;
    this.playback = null;
    this.playbackFire = null;
    this.setBuffering(false);

    const outcome: RunOutcome = {
      steer: Int8Array.from(this.tape),
      fire: Int8Array.from(this.fireTape),
      factionId: this.factionId,
      characterId: this.characterId,
      modeId: this.modeId,
      metres: metresFrom(state, column.summitMetres),
      frames: state.frame,
      summited: state.outcome === "summited",
    };

    // The one orchestrated motion: the camera follows the player down and every
    // band earned scrolls back past, coming to rest at 0 m.
    const finish = (): void => {
      if (wasReplay) this.callbacks.onReplayEnd();
      else this.callbacks.onResult(outcome);
    };

    if (state.outcome === "summited") {
      this.summitStart = performance.now();
      this.summitFrom = absoluteY(state, state.cameraY);
      this.setPhase("summit");
      finish();
      return;
    }

    if (this.reducedMotion) {
      this.setPhase("result");
      finish();
      return;
    }

    this.fallFrom = absoluteY(state, state.cameraY);
    this.fallStart = performance.now();
    this.setPhase("falling");
    finish();
  }

  private render(alpha: number, deltaMs = 0, now = 0): void {
    const state = this.state;
    const column = this.column;
    const previous = this.previous;
    const current = this.current;
    if (!state || !column || !previous || !current) return;

    let cameraOverride: number | undefined;
    let dim = 0;
    let summitMs: number | null = null;

    if (this.phase === "summit") {
      const elapsed = performance.now() - this.summitStart;
      // Settle: the camera drifts up a little to centre the player and the bar.
      const lift = this.reducedMotion ? 1 : Math.min(1, Math.max(0, (elapsed - 200) / 900));
      const eased = 1 - (1 - lift) * (1 - lift);
      cameraOverride = this.summitFrom - SUMMIT_LIFT_PX * SCALE * eased;
      summitMs = this.reducedMotion ? SUMMIT_MS : elapsed;
      if (elapsed >= SUMMIT_MS || this.reducedMotion) this.setPhase("result");
    } else if (this.phase === "falling") {
      const elapsed = performance.now() - this.fallStart;
      const t = Math.min(1, elapsed / FALL_MS);
      // Accelerating: every band the player earned passes in a few seconds.
      cameraOverride = this.fallFrom * (1 - t * t);
      if (t >= 1) {
        cameraOverride = 0;
        this.setPhase("result");
      }
    } else if (this.phase === "result") {
      if (this.summited) {
        cameraOverride = this.summitFrom - SUMMIT_LIFT_PX * SCALE;
        summitMs = SUMMIT_MS;
      } else {
        cameraOverride = 0;
      }
      dim = 0.55;
    } else if (this.phase === "attract") {
      dim = 0.4;
    }

    // The fire control's sweep, and the weapon-ready icon beside it (v1.6,
    // decision E): the weapon the button would fire, and whether it could
    // fire this frame. Both come from the simulation and change nothing in
    // it.
    this.callbacks.onWeapon(
      weaponReadiness(state),
      attacking(state),
      activeWeapon(state),
      canFire(state),
    );

    this.renderer.draw(
      {
        previous,
        current,
        alpha,
        ...(cameraOverride === undefined ? {} : { cameraOverride }),
        metres: metresFrom(state, column.summitMetres),
        showHud: this.phase === "climbing" || this.phase === "falling" || this.phase === "summit",
        dim,
        deltaMs,
        now,
        summitMs,
      },
      state,
      column,
    );
  }

  /**
   * Performance guard (spec 7.6). backdrop-filter over a canvas animating at
   * 60 Hz makes the compositor re-sample behind each button every frame; on
   * mid-range Android that is the likeliest source of dropped frames.
   */
  private watchFrameTime(deltaMs: number): void {
    if (this.glassOff || deltaMs <= 0) return;
    this.frameTimes.push(deltaMs);
    if (this.frameTimes.length > 120) this.frameTimes.shift();
    if (this.frameTimes.length < 120) return;

    const mean = this.frameTimes.reduce((sum, value) => sum + value, 0) / this.frameTimes.length;
    const slow = 1000 / mean < 50;
    if (!slow) {
      this.slowSince = 0;
      return;
    }
    if (this.slowSince === 0) {
      this.slowSince = performance.now();
      return;
    }
    if (performance.now() - this.slowSince >= 2000) {
      this.descendLadder();
      // Each rung gets its own two seconds of evidence before the next.
      this.slowSince = 0;
      this.frameTimes.length = 0;
    }
  }

  /**
   * One rung of the degradation ladder (amendment 2 section 8). The order is
   * fixed: particles, then effects, then the framing layer, then the near
   * layer, then flat colour, and only then the glass controls - which go last
   * because they are interactive and the player is touching them.
   */
  private descendLadder(): void {
    if (this.rung >= 6) return;
    this.rung += 1;

    if (this.renderer.degrade(this.rung)) {
      console.warn(`cosmic-jump: frame time degradation, rung ${this.rung} of 6`);
      return;
    }
    this.rung = 6;
    this.glassOff = true;
    this.callbacks.onGlassDowngrade();
    console.warn("cosmic-jump: frame time degradation, rung 6 of 6, glass controls dropped");
  }

  /** For the debug overlay. */
  get degradationRung(): number {
    return this.rung;
  }

  /** Metres per band earned, for the reduced-motion static summary. */
  bandSummary(): { index: number; metres: number }[] {
    const top = this.highestBand;
    const summary: { index: number; metres: number }[] = [];
    for (let index = 0; index <= top; index += 1) {
      summary.push({ index, metres: index * 500 });
    }
    return summary;
  }

  get runCapped(): boolean {
    return this.state !== null && this.state.frame >= MAX_FRAMES;
  }

  get altitudePx(): number {
    return this.state ? -absoluteY(this.state, this.state.minY) / SCALE : 0;
  }

  get altitudeMetres(): number {
    return Math.floor(this.altitudePx / PX_PER_METRE);
  }
}
