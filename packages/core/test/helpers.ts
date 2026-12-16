import { createHash } from "node:crypto";

export { autoFire, autoTape } from "./autopilot.js";

/** Deterministic test seeds. Node crypto is fine here; it is not core code. */
export const seedOf = (n: number | string): string =>
  createHash("sha256").update(String(n)).digest("hex");

/** A tiny LCG so tape generation in tests is itself reproducible. */
export class TestRandom {
  private state: number;
  constructor(seed: number) {
    this.state = (seed >>> 0) || 1;
  }
  next(): number {
    this.state = (Math.imul(this.state, 1664525) + 1013904223) >>> 0;
    return this.state;
  }
  below(n: number): number {
    return this.next() % n;
  }
}

/** Random but human-shaped input: directions held for a run of frames. */
export const makeTape = (random: TestRandom, frames: number): Int8Array => {
  const steer = new Int8Array(frames);
  let i = 0;
  while (i < frames) {
    const direction = random.below(3) - 1;
    const hold = 1 + random.below(40);
    for (let k = 0; k < hold && i < frames; k += 1, i += 1) steer[i] = direction;
  }
  return steer;
};

