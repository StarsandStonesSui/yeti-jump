import { describe, expect, it } from "vitest";
import { rowDifference, seamReport } from "../src/scene/seam.js";

/** One row of RGBA pixels, every pixel the same colour. */
const row = (value: number, width = 64): number[] => {
  const out: number[] = [];
  for (let i = 0; i < width; i += 1) out.push(value, value, value, 255);
  return out;
};

describe("seam detection", () => {
  it("measures the difference between two rows", () => {
    expect(rowDifference(row(10), row(10))).toBe(0);
    // Alpha is identical, so only three of every four channels differ.
    expect(rowDifference(row(0), row(40))).toBeCloseTo(30, 5);
  });

  it("passes a tile that loops cleanly", () => {
    const report = seamReport({
      first: row(60),
      second: row(61),
      last: row(60),
      penultimate: row(59),
    });
    expect(report.seamless).toBe(true);
    expect(report.joinDelta).toBe(0);
  });

  it("passes a gently graded tile whose ends still meet", () => {
    const report = seamReport({
      first: row(40),
      second: row(44),
      last: row(42),
      penultimate: row(38),
    });
    expect(report.seamless).toBe(true);
  });

  it("fails a deliberately broken tile", () => {
    // Light at the top, dark at the bottom: the loop point is a hard line.
    const report = seamReport({
      first: row(200),
      second: row(199),
      last: row(40),
      penultimate: row(41),
    });
    expect(report.seamless).toBe(false);
    expect(report.reason).toMatch(/join differs/);
    expect(report.joinDelta).toBeGreaterThan(100);
  });

  it("forgives a sharp join inside otherwise busy content", () => {
    // Content that changes this fast from row to row hides a join of the same size.
    const report = seamReport({
      first: row(120),
      second: row(40),
      last: row(140),
      penultimate: row(30),
    });
    expect(report.seamless).toBe(true);
  });
});
