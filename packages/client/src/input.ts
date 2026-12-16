/**
 * Input (spec 4.1, 7.2).
 *
 * Both sources write into one press stack and neither knows about the other.
 * The stack is sampled once per simulation step, never per event, so an input
 * pressed and released between two steps is never seen and the recorded tape is
 * exactly what was simulated.
 */
import { HoldSet, PressStack, type Direction } from "@cosmic-jump/shared";

const KEY_DIRECTION: Record<string, Direction> = {
  ArrowLeft: -1,
  KeyA: -1,
  ArrowRight: 1,
  KeyD: 1,
};

/**
 * Fire (amendment 4.7.2). Space because it is the universal fire button, and
 * ArrowUp because a player already steering with the arrows should not have to
 * move their hand.
 *
 * Both are prevented from their defaults: Space scrolls the page and, while a
 * control has focus, also clicks it - which would fire twice from one press.
 */
const FIRE_KEYS = new Set(["Space", "ArrowUp"]);

/**
 * Whether a key belongs to a slider the player is holding (prompt M1).
 *
 * Steering and firing are listened for at the **window** and call
 * `preventDefault`, which is what stops the page scrolling on Space and what
 * keeps a focused button from being activated by the fire key (decision Q).
 * The cost nobody had noticed is that it also stops an `<input type="range">`
 * from ever being moved with the arrow keys - the start screen's volume
 * slider has never been settable from the keyboard, and the volume panel's
 * two would have inherited that.
 *
 * So a range control that has focus keeps its own arrows, and nothing else
 * does. It is narrow on purpose: a button is not a range, so Space still
 * fires rather than pressing whatever was last clicked.
 *
 * The game gets the keys straight back, because `volume.ts` returns focus to
 * the canvas after every committed change during a climb. The arrow that
 * moves the slider is the one that moves it; the next one steers.
 */
const onASlider = (event: KeyboardEvent): boolean => {
  const target = event.target as HTMLInputElement | null;
  return target?.tagName === "INPUT" && target.type === "range";
};

/**
 * How each bound key is written for somebody to read.
 *
 * Here, beside the bindings themselves, so a hint can never say a key the
 * game does not listen for: `controlsHint` below walks the two tables above
 * rather than being handed a sentence. A code with no label is printed as
 * itself, so adding a binding and forgetting this produces something ugly
 * rather than something wrong.
 */
const KEY_LABELS: Readonly<Record<string, string>> = {
  ArrowLeft: "←",
  ArrowRight: "→",
  ArrowUp: "↑",
  ArrowDown: "↓",
  KeyA: "A",
  KeyD: "D",
  Space: "Space",
};

const label = (code: string): string => KEY_LABELS[code] ?? code;

/**
 * One job the keyboard does, and every key bound to it.
 *
 * **The tables above are the only source**, walked rather than transcribed, so
 * nothing that draws the controls can name a key the game does not listen for
 * (prompt G1, ground rule 10). Three places read it now: the side panel's
 * keycaps, the How to play panel's controls rows, and `controlsHint` below,
 * which is still the sentence the result screen and the tests know.
 */
export interface KeyBinding {
  /** What the job is called, for the reader. */
  readonly label: string;
  /** The key, or pair of keys, named first. */
  readonly keys: readonly string[];
  /** Every other key bound to the same job, in binding order. */
  readonly alternates: readonly string[];
}

const codesFor = (direction: Direction): string[] =>
  Object.keys(KEY_DIRECTION).filter((code) => KEY_DIRECTION[code] === direction);

/**
 * Every job the keyboard does, in the order a player meets them.
 *
 * Steering is a pair - the first key bound left and the first bound right -
 * and its alternates are the pairs after that, flattened in binding order, so
 * "A D" arrives as a pair and not as "A" and "D" separately. Firing is one
 * key with one alternate today and makes no assumption about that.
 */
export const controlBindings = (): readonly KeyBinding[] => {
  const left = codesFor(-1);
  const right = codesFor(1);
  const fire = [...FIRE_KEYS];
  const steerAlternates: string[] = [];
  for (let index = 1; index < Math.max(left.length, right.length); index += 1) {
    const pair = [left[index], right[index]].filter((code): code is string => code !== undefined);
    for (const code of pair) steerAlternates.push(label(code));
  }
  return [
    {
      label: "Move",
      keys: [left[0], right[0]].filter((code): code is string => code !== undefined).map(label),
      alternates: steerAlternates,
    },
    {
      label: "Fire",
      keys: fire.slice(0, 1).map(label),
      alternates: fire.slice(1).map(label),
    },
  ];
};

/**
 * The keyboard hint, built from the bindings rather than written out.
 *
 * The first key bound to each job is the one named: the arrows steer and A
 * and D also do, Space fires and ArrowUp also does, and a hint that listed
 * every alternative would be a paragraph. The side panel draws these as
 * keycaps from `controlBindings` above; this string is what the rest of the
 * page still says in words.
 */
export const controlsHint = (): string => {
  const [move, fire] = controlBindings();
  return `${move?.keys.join(" ") ?? ""} to move · ${fire?.keys.join(" ") ?? ""} to fire`;
};

export type ControlMode = "keys" | "touch";

/**
 * Whether there is a pointing device here that hovers and points precisely - a
 * mouse or a trackpad, as against a finger.
 *
 * **`any-pointer` and `any-hover`, not `pointer` and `hover`.** The unprefixed
 * pair describe the *primary* input, which is what `pointer: coarse` below asks
 * about and what decides whether the game offers on-screen controls at all.
 * This asks a different question - "is there a mouse on this machine" - and the
 * difference is the whole of the bug item 5 is about: a Windows laptop with a
 * touchscreen can report its primary pointer as coarse and its primary input as
 * not hovering, while the person is sitting there with a mouse in their hand,
 * and the game drew three thumb buttons out in the margins for them.
 *
 * A phone matches neither form: it has no fine pointer and nothing hovers. A
 * tablet with no accessory matches neither. A tablet **with** a trackpad
 * matches this one, and is then settled by the touch that arrives the first
 * time somebody reaches for the screen - see `Input.pointsPrecisely`, which is
 * what both the controls and the side panels read.
 */
const finePointer = (): boolean =>
  typeof window === "undefined"
    ? false
    : window.matchMedia("(any-pointer: fine) and (any-hover: hover)").matches;

export class Input {
  readonly stack = new PressStack();
  /** Held or not, from the keyboard and the on-screen control together. */
  readonly fire = new HoldSet();
  private readonly pointers = new Map<number, Direction>();
  private readonly buttons: { element: HTMLElement; direction: Direction }[] = [];
  private fireButton: HTMLElement | null = null;
  private mode: ControlMode;
  private onModeChange: ((mode: ControlMode) => void) | null = null;
  /**
   * Whether this machine is being driven by a mouse and has not been touched
   * (the desktop panels brief, item 5).
   *
   * It starts as "there is a mouse that hovers" and becomes false for good -
   * for this page's lifetime - the first time a touch arrives anywhere. That
   * is the brief's rule exactly: a desktop has no use for three big thumb
   * buttons out in the margins, and a touchscreen laptop gets them back the
   * moment somebody reaches for the screen.
   */
  private fine = finePointer();
  /** Whether a finger has ever touched this page. Latches on. */
  private touchSeen = false;
  private onPointerChange: ((fine: boolean) => void) | null = null;

  constructor() {
    // Default by device, then adapt to whichever the player actually reaches
    // for. Never sniff the user agent.
    this.mode = window.matchMedia("(pointer: coarse)").matches ? "touch" : "keys";
    // A machine with a mouse starts on the keyboard whatever it calls its
    // primary pointer. Some Windows laptops with a touchscreen report a
    // coarse primary pointer and then showed thumb controls to somebody
    // holding a mouse, which is the bug item 5 is about.
    if (this.fine) this.mode = "keys";
  }

  get controlMode(): ControlMode {
    return this.mode;
  }

  /**
   * Whether this browser **says** there is a mouse here, and nothing has been
   * touched yet.
   *
   * A browser that says so is telling the truth. A browser that does not may
   * still have a mouse in front of it - see `finePointer` above - so this is
   * one of two signals rather than the answer; `touched` is the other, and
   * `main.ts` is where they are put together with the width of the window.
   */
  get pointsPrecisely(): boolean {
    return this.fine;
  }

  /**
   * Whether a finger has touched this page.
   *
   * **This is the signal that can be trusted in both directions.** A machine
   * that reports no mouse may have one; a machine that has been touched has
   * been touched. It latches on and stays on for the life of the page.
   */
  get touched(): boolean {
    return this.touchSeen;
  }

  onMode(handler: (mode: ControlMode) => void): void {
    this.onModeChange = handler;
    handler(this.mode);
  }

  /** Told once at start-up, and again if a touch ever arrives. */
  onPointer(handler: (fine: boolean) => void): void {
    this.onPointerChange = handler;
    handler(this.fine);
  }

  /**
   * A touch landed somewhere on the page.
   *
   * Watched on the window rather than on the buttons, because the buttons are
   * the thing being hidden: a rule that only noticed a touch on a control
   * could never bring that control back.
   */
  private sawTouch(): void {
    if (this.touchSeen) return;
    this.touchSeen = true;
    this.fine = false;
    this.onPointerChange?.(false);
  }

  private setMode(mode: ControlMode): void {
    if (this.mode === mode) return;
    this.mode = mode;
    this.onModeChange?.(mode);
  }

  attach(left: HTMLElement, right: HTMLElement, fire?: HTMLElement): void {
    window.addEventListener("keydown", this.handleKeyDown);
    window.addEventListener("keyup", this.handleKeyUp);
    window.addEventListener("blur", this.releaseAll);
    document.addEventListener("visibilitychange", this.handleVisibility);
    // Anywhere on the page, captured so nothing can swallow it, and passive
    // so watching for it cannot cost a scroll.
    window.addEventListener(
      "touchstart",
      () => {
        this.sawTouch();
        this.setMode("touch");
      },
      { capture: true, passive: true },
    );
    window.addEventListener(
      "pointerdown",
      (event) => {
        if (event.pointerType !== "touch") return;
        this.sawTouch();
        this.setMode("touch");
      },
      { capture: true, passive: true },
    );

    this.bindButton(left, -1);
    this.bindButton(right, 1);
    if (fire) this.bindFire(fire);
  }

  /**
   * The fire control. The same pointer capture as a steering button, so a
   * thumb that slides off keeps firing, and keyed by pointer id so two thumbs
   * on it release cleanly.
   */
  private bindFire(element: HTMLElement): void {
    this.fireButton = element;

    element.addEventListener("pointerdown", (event) => {
      event.preventDefault();
      if (event.pointerType === "touch") this.setMode("touch");
      try {
        element.setPointerCapture(event.pointerId);
      } catch {
        // Firing continues without capture.
      }
      this.fire.press(event.pointerId);
      element.dataset.held = "true";
      navigator.vibrate?.(8);
    });

    const release = (event: PointerEvent): void => {
      this.fire.release(event.pointerId);
      if (element.hasPointerCapture(event.pointerId)) {
        element.releasePointerCapture(event.pointerId);
      }
      if (!this.fire.held) delete element.dataset.held;
    };

    element.addEventListener("pointerup", release);
    element.addEventListener("pointercancel", release);
  }

  private bindButton(element: HTMLElement, direction: Direction): void {
    this.buttons.push({ element, direction });

    element.addEventListener("pointerdown", (event) => {
      event.preventDefault();
      if (event.pointerType === "touch") this.setMode("touch");
      // Capture deliberately: a thumb that slides off the button keeps steering.
      // It can throw if the pointer is already gone by the time we get here,
      // and losing capture must never cost the player the press itself.
      try {
        element.setPointerCapture(event.pointerId);
      } catch {
        // Steering continues without capture.
      }
      this.pointers.set(event.pointerId, direction);
      this.stack.press(direction);
      element.dataset.held = "true";
      navigator.vibrate?.(8);
    });

    const release = (event: PointerEvent): void => {
      const held = this.pointers.get(event.pointerId);
      if (held === undefined) return;
      this.pointers.delete(event.pointerId);
      if (element.hasPointerCapture(event.pointerId)) element.releasePointerCapture(event.pointerId);
      // Only let go of the direction when no other pointer is still holding it.
      if (![...this.pointers.values()].includes(held)) this.stack.release(held);
      if (!this.isHeldByPointer(direction)) delete element.dataset.held;
    };

    element.addEventListener("pointerup", release);
    element.addEventListener("pointercancel", release);
  }

  private isHeldByPointer(direction: Direction): boolean {
    for (const value of this.pointers.values()) if (value === direction) return true;
    return false;
  }

  private readonly handleKeyDown = (event: KeyboardEvent): void => {
    // A slider the player is holding keeps its own arrows (prompt M1).
    if (onASlider(event)) return;
    if (FIRE_KEYS.has(event.code)) {
      event.preventDefault();
      // Auto-repeat would read as dozens of presses a second, which is both
      // wrong and exactly what FIRE_REACTION is looking for.
      if (event.repeat) return;
      this.setMode("keys");
      this.fire.press(event.code);
      if (this.fireButton) this.fireButton.dataset.held = "true";
      return;
    }
    const direction = KEY_DIRECTION[event.code];
    if (direction === undefined) return;
    if (event.code === "ArrowLeft" || event.code === "ArrowRight") event.preventDefault();
    // Auto-repeat would otherwise push the same direction dozens of times a second.
    if (event.repeat) return;
    this.setMode("keys");
    this.stack.press(direction);
  };

  private readonly handleKeyUp = (event: KeyboardEvent): void => {
    if (onASlider(event)) return;
    if (FIRE_KEYS.has(event.code)) {
      this.fire.release(event.code);
      if (this.fireButton && !this.fire.held) delete this.fireButton.dataset.held;
      return;
    }
    const direction = KEY_DIRECTION[event.code];
    if (direction === undefined) return;
    if (this.isHeldByPointer(direction)) return; // a thumb is still on the button
    this.stack.release(direction);
  };

  private readonly handleVisibility = (): void => {
    if (document.visibilityState === "hidden") this.releaseAll();
  };

  /** A key held while the player alt-tabs must not stay stuck down on return. */
  readonly releaseAll = (): void => {
    this.stack.clear();
    this.fire.clear();
    this.pointers.clear();
    for (const { element } of this.buttons) delete element.dataset.held;
    if (this.fireButton) delete this.fireButton.dataset.held;
  };

  resolve(): number {
    return this.stack.resolve();
  }

  /** Whether fire is held for this step: 0 or 1. */
  resolveFire(): number {
    return this.fire.resolve();
  }

  /**
   * Forgets whatever is holding fire, leaving steering alone.
   *
   * This exists for one case: Space both starts a climb from the ready screen
   * and fires. Without it the press that started the run would also be the
   * run's first shot, spending a Flintlock's three-second cooldown before the
   * player had seen a single platform - and spending it on a press that meant
   * "begin", not "fire". The climb consumes that press; the player fires by
   * pressing again.
   *
   * Steering is deliberately untouched: a player may well be holding a
   * direction as the climb starts, and that one they did mean.
   */
  consumeFire(): void {
    this.fire.clear();
    if (this.fireButton) delete this.fireButton.dataset.held;
  }
}
