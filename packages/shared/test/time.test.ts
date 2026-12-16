import { MAX_FRAMES } from "@cosmic-jump/core";
import { describe, expect, it } from "vitest";
import { formatTime } from "../src/time.js";

describe("run time", () => {
  it("renders mm:ss.ss", () => {
    expect(formatTime(0)).toBe("00:00.00");
    expect(formatTime(60)).toBe("00:01.00");
    expect(formatTime(90)).toBe("00:01.50");
    expect(formatTime(3600)).toBe("01:00.00");
    expect(formatTime(15143)).toBe("04:12.38");
  });

  it("never renders a whole second as a fraction below it", () => {
    for (let seconds = 0; seconds < 600; seconds += 1) {
      expect(formatTime(seconds * 60)).toMatch(/\.00$/);
    }
  });

  it("holds up at the run cap", () => {
    expect(formatTime(MAX_FRAMES)).toBe("30:00.00");
  });

  it("is defensive about rubbish", () => {
    expect(formatTime(-5)).toBe("00:00.00");
    expect(formatTime(Number.NaN)).toBe("00:00.00");
  });
});
