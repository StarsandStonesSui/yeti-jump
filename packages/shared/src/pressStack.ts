/**
 * The press stack (spec 4.1). Both input sources write here and nothing else is
 * shared between them; the simulation samples it once per step.
 *
 * Resolution rule: last press wins. Pressing a direction that is already held
 * moves it to the top rather than adding a second entry, so two sources holding
 * the same direction cannot leave it stuck down when one of them releases.
 */
export type Direction = -1 | 1;

export class PressStack {
  private held: Direction[] = [];

  press(direction: Direction): void {
    this.release(direction);
    this.held.push(direction);
  }

  release(direction: Direction): void {
    const at = this.held.indexOf(direction);
    if (at !== -1) this.held.splice(at, 1);
  }

  /** Window blur, tab hidden, or anything else that loses key-up events. */
  clear(): void {
    this.held.length = 0;
  }

  isHeld(direction: Direction): boolean {
    return this.held.includes(direction);
  }

  /** The steering value for this simulation step: -1, 0 or 1. */
  resolve(): number {
    const top = this.held[this.held.length - 1];
    return top === undefined ? 0 : top;
  }
}

/**
 * Fire, which is held or not (amendment 4.7.2). The same shape of thing as the
 * press stack, and here beside it for the same reason: both input sources write
 * to one of these and neither knows about the other.
 *
 * It keeps the **set of things holding it** rather than a count, for the reason
 * `press` above moves a direction instead of pushing it twice. A count would
 * drift: a key-down that arrives twice, or a key-up lost to a window blur,
 * leaves the button stuck on. Keyed by source - a key code, a pointer id - the
 * same holder pressing twice is still one holder, and clearing is exact.
 */
export class HoldSet {
  private readonly holders = new Set<string | number>();

  press(by: string | number): void {
    this.holders.add(by);
  }

  release(by: string | number): void {
    this.holders.delete(by);
  }

  clear(): void {
    this.holders.clear();
  }

  get held(): boolean {
    return this.holders.size > 0;
  }

  /** The fire value for this simulation step: 0 or 1. */
  resolve(): 0 | 1 {
    return this.holders.size > 0 ? 1 : 0;
  }
}
