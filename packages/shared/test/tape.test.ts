import { MAX_FRAMES } from "@cosmic-jump/core";
import { describe, expect, it } from "vitest";
import { fromBase64Url, toBase64Url } from "../src/base64url.js";
import {
  DEFAULT_FACTION,
  TAPE_VERSION,
  type Tape,
  TapeError,
  decodeTape,
  decodeTapeBytes,
  encodeTape,
} from "../src/tape.js";

class Random {
  private state: number;
  constructor(s: number) {
    this.state = s >>> 0 || 1;
  }
  below(n: number): number {
    this.state = (Math.imul(this.state, 1664525) + 1013904223) >>> 0;
    return this.state % n;
  }
}

const tapeOf = (steer: Int8Array, overrides: Partial<Tape> = {}): Tape => ({
  v: TAPE_VERSION,
  // v2 does not carry a seed; the field is reserved and written as zeros. The
  // encoder ignores whatever is here, and a decoded v2 tape reports "".
  seed: "",
  steer,
  fire: new Int8Array(steer.length),
  factionId: DEFAULT_FACTION,
  claimedMetres: 123,
  claimedFrames: steer.length,
  clientBuild: "a1b2c3d",
  ...overrides,
});

describe("base64url", () => {
  it("round-trips every input length", () => {
    const random = new Random(11);
    for (let length = 0; length < 200; length += 1) {
      const bytes = new Uint8Array(length);
      for (let i = 0; i < length; i += 1) bytes[i] = random.below(256);
      const text = toBase64Url(bytes);
      expect(text).not.toMatch(/[+/=]/);
      expect([...fromBase64Url(text)]).toEqual([...bytes]);
    }
  });

  it("rejects rubbish", () => {
    expect(() => fromBase64Url("A")).toThrow();
    expect(() => fromBase64Url("AB*D")).toThrow();
  });
});

describe("tape codec", () => {
  it("round-trips arbitrary tapes", () => {
    const random = new Random(99);
    for (let t = 0; t < 300; t += 1) {
      const frames = random.below(4000);
      const steer = new Int8Array(frames);
      let i = 0;
      while (i < frames) {
        const direction = random.below(3) - 1;
        const hold = 1 + random.below(60);
        for (let k = 0; k < hold && i < frames; k += 1, i += 1) steer[i] = direction;
      }
      const original = tapeOf(steer, { claimedMetres: random.below(50000), claimedFrames: frames });
      const decoded = decodeTape(encodeTape(original));
      expect(decoded.v).toBe(original.v);
      expect(decoded.seed).toBe(original.seed);
      expect(decoded.claimedMetres).toBe(original.claimedMetres);
      expect(decoded.claimedFrames).toBe(original.claimedFrames);
      expect(decoded.clientBuild).toBe(original.clientBuild);
      expect([...decoded.steer]).toEqual([...original.steer]);
    }
  });

  it("round-trips the empty tape", () => {
    const decoded = decodeTape(encodeTape(tapeOf(new Int8Array(0))));
    expect(decoded.steer.length).toBe(0);
  });

  it("keeps a three-minute run well under 4 KB", () => {
    const random = new Random(4242);
    const frames = 60 * 180;
    const steer = new Int8Array(frames);
    let i = 0;
    while (i < frames) {
      const direction = random.below(3) - 1;
      const hold = 10 + random.below(31);
      for (let k = 0; k < hold && i < frames; k += 1, i += 1) steer[i] = direction;
    }
    const encoded = encodeTape(tapeOf(steer, { claimedFrames: frames }));
    expect(encoded.length).toBeLessThan(4096);
  });

  it("gives identical bytes for identical tapes, and different bytes otherwise", () => {
    const steer = new Int8Array(500).fill(1);
    const a = encodeTape(tapeOf(steer));
    const b = encodeTape(tapeOf(steer));
    expect(a).toBe(b);
    const changed = Int8Array.from(steer);
    changed[250] = -1;
    expect(encodeTape(tapeOf(changed))).not.toBe(a);
  });

  it("exposes the decoded bytes for duplicate detection", () => {
    const text = encodeTape(tapeOf(new Int8Array(64).fill(-1)));
    const { bytes } = decodeTapeBytes(text);
    expect(bytes.length).toBeGreaterThan(36);
    expect([...fromBase64Url(text)]).toEqual([...bytes]);
  });

  describe("rejections", () => {
    const valid = encodeTape(tapeOf(new Int8Array(10)));

    it("rejects an oversized encoding", () => {
      expect(() => decodeTape("A".repeat(64 * 1024 + 1))).toThrow(
        expect.objectContaining({ rejection: "TOO_LARGE" }) as Error,
      );
    });

    it("rejects a tape longer than MAX_FRAMES", () => {
      const steer = new Int8Array(MAX_FRAMES + 100);
      expect(() => encodeTape(tapeOf(steer))).toThrow(
        expect.objectContaining({ rejection: "TOO_LARGE" }) as Error,
      );
    });

    it("rejects a steer value outside the allowed range", () => {
      const steer = Int8Array.from([0, 1, 7, -1]);
      expect(() => encodeTape(tapeOf(steer))).toThrow(TapeError);
    });

    it("rejects bad magic, version and flags", () => {
      const bytes = fromBase64Url(valid);
      const bend = (index: number, value: number): string => {
        const copy = Uint8Array.from(bytes);
        copy[index] = value;
        return toBase64Url(copy);
      };
      expect(() => decodeTape(bend(0, 0x58))).toThrow(/magic/);
      expect(() => decodeTape(bend(2, 4))).toThrow(/version/);
      expect(() => decodeTape(bend(3, 1))).toThrow(/reserved/);
    });

    it("rejects a truncated tape", () => {
      const bytes = fromBase64Url(valid);
      expect(() => decodeTape(toBase64Url(bytes.slice(0, 20)))).toThrow(/end of tape/);
    });
  });
});

describe("tape versions", () => {
  /**
   * A version 1 tape, written by hand in the layout the retired daily rounds
   * used. There are no v1 tapes in the fixtures - golden.json stores plain
   * run pairs rather than encoded tapes - so the only way to prove the decoder
   * still reads them is to build one.
   */
  const v1Tape = (seedHex: string, steer: Int8Array, build = "aaa1111"): string => {
    const bytes: number[] = [0x53, 0x54, 1, 0];
    for (let i = 0; i < 32; i += 1) bytes.push(parseInt(seedHex.slice(i * 2, i * 2 + 2), 16));
    const varint = (value: number): void => {
      let v = value;
      while (v >= 0x80) {
        bytes.push((v & 0x7f) | 0x80);
        v = Math.floor(v / 128);
      }
      bytes.push(v);
    };
    varint(99); // claimedMetres
    varint(steer.length); // claimedFrames
    bytes.push(build.length);
    for (const ch of build) bytes.push(ch.charCodeAt(0));
    // v1 runs to the end of the buffer, with no count.
    let index = 0;
    while (index < steer.length) {
      const direction = steer[index] as number;
      let run = 1;
      while (index + run < steer.length && steer[index + run] === direction) run += 1;
      bytes.push(direction + 1);
      varint(run);
      index += run;
    }
    return toBase64Url(Uint8Array.from(bytes));
  };

  const legacySeed = "a".repeat(64);

  it("still decodes a version 1 tape, and reports it as version 1", () => {
    const steer = Int8Array.from([0, 0, 1, 1, 1, -1, 0]);
    const tape = decodeTape(v1Tape(legacySeed, steer));
    expect(tape.v).toBe(1);
    expect(tape.seed).toBe(legacySeed);
    expect([...tape.steer]).toEqual([...steer]);
    expect(tape.claimedMetres).toBe(99);
    expect(tape.clientBuild).toBe("aaa1111");
  });

  it("gives a version 1 tape a fire track of zeros, so callers need not branch", () => {
    const steer = Int8Array.from([1, 1, -1, 0, 0, 0]);
    const tape = decodeTape(v1Tape(legacySeed, steer));
    expect(tape.fire.length).toBe(steer.length);
    expect([...tape.fire].every((value) => value === 0)).toBe(true);
    expect(tape.factionId).toBe(DEFAULT_FACTION);
  });

  it("decodes a range of version 1 tapes, including an empty one", () => {
    const random = new Random(4242);
    for (let trial = 0; trial < 40; trial += 1) {
      const length = random.below(400);
      const steer = new Int8Array(length);
      for (let i = 0; i < length; i += 1) steer[i] = (random.below(3) - 1) as number;
      const tape = decodeTape(v1Tape(legacySeed, steer));
      expect(tape.v).toBe(1);
      expect([...tape.steer]).toEqual([...steer]);
      expect(tape.fire.length).toBe(length);
    }
  });

  it("never writes version 1 or 2", () => {
    expect(TAPE_VERSION).toBe(3);
    const steer = Int8Array.from([0, 1]);
    expect(() => encodeTape(tapeOf(steer, { v: 1 }))).toThrow(/version/);
    expect(() => encodeTape(tapeOf(steer, { v: 2 }))).toThrow(/version/);
    // And what it does write announces itself as 3 (amendment 5).
    expect(fromBase64Url(encodeTape(tapeOf(steer)))[2]).toBe(3);
  });

  it("round-trips both tracks and the faction, at every length", () => {
    const random = new Random(99);
    for (let length = 0; length < 300; length += 1) {
      const steer = new Int8Array(length);
      const fire = new Int8Array(length);
      for (let i = 0; i < length; i += 1) {
        steer[i] = (random.below(3) - 1) as number;
        fire[i] = (random.below(2) as number);
      }
      const factionId = random.below(256);
      const back = decodeTape(encodeTape(tapeOf(steer, { fire, factionId })));
      expect([...back.steer], `steer at ${length}`).toEqual([...steer]);
      expect([...back.fire], `fire at ${length}`).toEqual([...fire]);
      expect(back.factionId).toBe(factionId);
      expect(back.modeId).toBe(0);
      expect(back.v).toBe(3);
      expect(back.seed).toBe("");
    }
  });

  it("round-trips the climb, which sits after the faction (amendment 5)", () => {
    const steer = Int8Array.from([0, 1, 1, -1]);
    for (const modeId of [0, 1, 2, 255]) {
      const text = encodeTape(tapeOf(steer, { factionId: 7, modeId }));
      const back = decodeTape(text);
      expect(back.modeId).toBe(modeId);
      expect(back.factionId).toBe(7);
      // Byte 36 starts the claimed figures; 123 and 4 are one varint byte
      // each, then the faction, then the climb.
      expect(fromBase64Url(text)[38]).toBe(7);
      expect(fromBase64Url(text)[39]).toBe(modeId);
    }
  });

  it("refuses a climb id that is not a byte", () => {
    const steer = Int8Array.from([0]);
    expect(() => encodeTape(tapeOf(steer, { modeId: 256 }))).toThrow(/modeId/);
    expect(() => encodeTape(tapeOf(steer, { modeId: -1 }))).toThrow(/modeId/);
  });

  it("still decodes a version 2 tape, as the classic climb", () => {
    // A v2 tape is a v3 tape without the climb byte. Built by removing it from
    // a v3 encoding and putting the version back to 2, which is exactly the
    // layout a client built before amendment 5 sends.
    const fire = Int8Array.from([0, 1, 1, 0]);
    const steer = Int8Array.from([1, 1, 0, -1]);
    const v3 = fromBase64Url(encodeTape(tapeOf(steer, { fire, factionId: 3, modeId: 0 })));
    const v2 = Uint8Array.from([...v3.slice(0, 39), ...v3.slice(40)]);
    v2[2] = 2;
    const back = decodeTape(toBase64Url(v2));
    expect(back.v).toBe(2);
    expect(back.modeId).toBe(0);
    expect(back.factionId).toBe(3);
    expect([...back.steer]).toEqual([...steer]);
    expect([...back.fire]).toEqual([...fire]);
  });

  it("refuses a fire track that does not match the steer track", () => {
    expect(() => encodeTape(tapeOf(Int8Array.from([0, 1, 0]), { fire: new Int8Array(2) }))).toThrow(
      /same length/,
    );
  });

  it("refuses a faction id that is not a byte", () => {
    const steer = Int8Array.from([0]);
    expect(() => encodeTape(tapeOf(steer, { factionId: 256 }))).toThrow(/factionId/);
    expect(() => encodeTape(tapeOf(steer, { factionId: -1 }))).toThrow(/factionId/);
  });

  it("rejects an unknown version as UNSUPPORTED_VERSION, not as bad encoding", () => {
    const bytes = fromBase64Url(encodeTape(tapeOf(Int8Array.from([0]))));
    bytes[2] = 7;
    try {
      decodeTape(toBase64Url(bytes));
      expect.unreachable("should have thrown");
    } catch (error) {
      expect(error).toBeInstanceOf(TapeError);
      expect((error as TapeError).rejection).toBe("UNSUPPORTED_VERSION");
    }
  });
});
