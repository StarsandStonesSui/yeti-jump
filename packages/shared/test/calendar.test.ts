import { describe, expect, it } from "vitest";
import {
  DAY_MS,
  dayAt,
  dayBounds,
  daysOfMonth,
  isDay,
  isMonth,
  monthOf,
} from "../src/calendar.js";

describe("the Brisbane calendar", () => {
  it("rolls the day over at 14:00 UTC, because Brisbane is UTC+10", () => {
    expect(dayAt(Date.parse("2026-09-16T13:59:59.999Z"))).toBe("2026-09-16");
    expect(dayAt(Date.parse("2026-09-16T14:00:00.000Z"))).toBe("2026-09-17");
  });

  it("never shifts for daylight saving, which Queensland does not observe", () => {
    // Midsummer in the southern hemisphere, where an eastern-states calendar
    // would be an hour out.
    expect(dayAt(Date.parse("2027-01-15T13:59:00.000Z"))).toBe("2027-01-15");
    expect(dayAt(Date.parse("2027-01-15T14:01:00.000Z"))).toBe("2027-01-16");
  });

  it("opens and closes a day on its own boundaries", () => {
    const bounds = dayBounds("2026-09-16");
    expect(bounds.opensAt).toBe(Date.parse("2026-09-15T14:00:00.000Z"));
    expect(bounds.closesAt).toBe(Date.parse("2026-09-16T14:00:00.000Z"));
    expect(bounds.closesAt - bounds.opensAt).toBe(DAY_MS);
    // An instant inside the day really is inside it.
    expect(dayAt(bounds.opensAt)).toBe("2026-09-16");
    expect(dayAt(bounds.closesAt - 1)).toBe("2026-09-16");
    expect(dayAt(bounds.closesAt)).toBe("2026-09-17");
  });

  it("knows a day and a month from something that only looks like one", () => {
    expect(isDay("2026-09-16")).toBe(true);
    expect(isDay("2026-9-16")).toBe(false);
    expect(isDay("2026-13-01")).toBe(false);
    expect(isDay("yesterday")).toBe(false);
    expect(isMonth("2026-09")).toBe(true);
    expect(isMonth("2026-9")).toBe(false);
    expect(isMonth("2026-09-16")).toBe(false);
  });

  it("takes a month from a day, and the days of a month back again", () => {
    expect(monthOf("2026-09-16")).toBe("2026-09");
    expect(daysOfMonth("2026-09")).toHaveLength(30);
    expect(daysOfMonth("2026-02")).toHaveLength(28);
    expect(daysOfMonth("2028-02")).toHaveLength(29);
    expect(daysOfMonth("2026-12").at(-1)).toBe("2026-12-31");
    expect(daysOfMonth("2026-01")[0]).toBe("2026-01-01");
  });
});
