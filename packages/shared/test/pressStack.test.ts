import { describe, expect, it } from "vitest";
import { PressStack } from "../src/pressStack.js";

type Event = ["press" | "release", -1 | 1] | ["clear"];

const play = (events: Event[]): number => {
  const stack = new PressStack();
  for (const event of events) {
    if (event[0] === "clear") stack.clear();
    else if (event[0] === "press") stack.press(event[1]);
    else stack.release(event[1]);
  }
  return stack.resolve();
};

describe("press stack", () => {
  const cases: { name: string; events: Event[]; expected: number }[] = [
    { name: "nothing held", events: [], expected: 0 },
    { name: "one press", events: [["press", -1]], expected: -1 },
    { name: "press and release", events: [["press", -1], ["release", -1]], expected: 0 },
    {
      name: "rolling from left to right without releasing left",
      events: [["press", -1], ["press", 1]],
      expected: 1,
    },
    {
      name: "releasing the newer of two held directions falls back to the older",
      events: [["press", -1], ["press", 1], ["release", 1]],
      expected: -1,
    },
    {
      name: "releasing the older of two held directions keeps the newer",
      events: [["press", -1], ["press", 1], ["release", -1]],
      expected: 1,
    },
    {
      name: "releasing out of order leaves nothing held",
      events: [["press", -1], ["press", 1], ["release", -1], ["release", 1]],
      expected: 0,
    },
    {
      name: "releasing a direction that was never pressed is a no-op",
      events: [["press", 1], ["release", -1]],
      expected: 1,
    },
    {
      name: "blur mid-hold clears everything",
      events: [["press", -1], ["press", 1], ["clear"]],
      expected: 0,
    },
    {
      name: "a direction pressed twice is still released once",
      events: [["press", 1], ["press", 1], ["release", 1]],
      expected: 0,
    },
    {
      name: "re-pressing a held direction moves it back to the top",
      events: [["press", -1], ["press", 1], ["press", -1], ["release", -1]],
      expected: 1,
    },
    {
      name: "auto-repeat is indistinguishable from one press",
      events: [["press", -1], ["press", -1], ["press", -1], ["press", -1]],
      expected: -1,
    },
  ];

  for (const testCase of cases) {
    it(testCase.name, () => {
      expect(play(testCase.events)).toBe(testCase.expected);
    });
  }

  it("reports what is held for the on-screen controls", () => {
    const stack = new PressStack();
    stack.press(-1);
    expect(stack.isHeld(-1)).toBe(true);
    expect(stack.isHeld(1)).toBe(false);
    stack.press(1);
    expect(stack.isHeld(-1)).toBe(true);
    stack.clear();
    expect(stack.isHeld(-1)).toBe(false);
  });
});
