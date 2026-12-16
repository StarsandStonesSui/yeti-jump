import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Spec 3.1 lists what may not appear inside packages/core. A comment saying so
 * is not a guard; this is. It reads the source, strips comments, and looks.
 */
const srcDir = fileURLToPath(new URL("../src", import.meta.url));
const files = readdirSync(srcDir)
  .filter((name) => name.endsWith(".ts"))
  .map((name) => ({ name, code: strip(readFileSync(`${srcDir}/${name}`, "utf8")) }));

function strip(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\/\/[^\n]*/g, " ");
}

const FORBIDDEN: { pattern: RegExp; why: string }[] = [
  { pattern: /Math\s*\.\s*random/, why: "Math.random" },
  { pattern: /Date\s*\.\s*now/, why: "Date.now" },
  { pattern: /\bnew\s+Date\b/, why: "new Date" },
  { pattern: /performance\s*\.\s*now/, why: "performance.now" },
  { pattern: /getRandomValues/, why: "crypto.getRandomValues" },
  { pattern: /Math\s*\.\s*(sin|cos|tan|sqrt|pow|log|exp|atan2|hypot|cbrt)\b/, why: "a transcendental function" },
  { pattern: /\bglobalThis\b/, why: "globalThis" },
  { pattern: /\bwindow\b|\bdocument\b|\bprocess\b/, why: "a host global" },
  { pattern: /\bsetTimeout\b|\bsetInterval\b|\brequestAnimationFrame\b/, why: "a timer" },
  { pattern: /\bfetch\b|\brequire\s*\(|\bimport\s*\(/, why: "I/O or a dynamic import" },
  // Amendment 4 ground rule: key derivation lives in the verifier. Core takes
  // sixteen raw bytes and seeds from them, which is why it can stay portable.
  { pattern: /from\s+["']node:/, why: "a node built-in" },
  { pattern: /\bcreateHash\b|\bcreateHmac\b|\bsubtle\b|\brandomBytes\b/, why: "a crypto primitive" },
  { pattern: /\*\*/, why: "the exponentiation operator" },
];

describe("core purity", () => {
  it("finds the source files", () => {
    expect(files.length).toBeGreaterThanOrEqual(6);
  });

  for (const { pattern, why } of FORBIDDEN) {
    it(`uses no ${why}`, () => {
      const offenders = files.filter((file) => pattern.test(file.code)).map((file) => file.name);
      expect(offenders).toEqual([]);
    });
  }

  it("keeps every non-integer literal in the constants table", () => {
    const offenders = files
      .filter((file) => file.name !== "constants.ts")
      .filter((file) => /(^|[^\w.])\d+\.\d+/.test(file.code))
      .map((file) => file.name);
    expect(offenders).toEqual([]);
  });

  it("has no runtime dependencies", () => {
    const manifest = JSON.parse(
      readFileSync(fileURLToPath(new URL("../package.json", import.meta.url)), "utf8"),
    ) as { dependencies?: Record<string, string> };
    expect(Object.keys(manifest.dependencies ?? {})).toEqual([]);
  });
});
