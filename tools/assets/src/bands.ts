/**
 * Amendment 3 section 2. The pipeline owns this table and writes manifests from
 * it. It must match amendment 1 exactly; a test compares it with the manifests
 * the client already ships, so the two cannot drift apart unnoticed.
 */

export const PLATFORM_SETS = ["green", "arid", "storm", "ice"] as const;
export type PlatformSet = (typeof PLATFORM_SETS)[number];

export interface BandEntry {
  /** Zero-based, as the manifest schema has it. Band 01 is index 0. */
  readonly index: number;
  readonly name: string;
  readonly base: string;
  readonly accent: string;
  /** Null for the summit, whose only platform is drawn in code. */
  readonly platformSet: PlatformSet | null;
}

export const BAND_TABLE: readonly BandEntry[] = [
  { index: 0, name: "Dawn Meadow", base: "#4A5038", accent: "#E8C36A", platformSet: "green" },
  { index: 1, name: "High Summer", base: "#5A5226", accent: "#FFD98A", platformSet: "green" },
  { index: 2, name: "Dust Season", base: "#5A4326", accent: "#E8A54B", platformSet: "arid" },
  { index: 3, name: "Autumn Squall", base: "#3E4436", accent: "#C9723A", platformSet: "arid" },
  { index: 4, name: "Thunderhead", base: "#242C33", accent: "#7FD4E8", platformSet: "storm" },
  { index: 5, name: "Above the Storm", base: "#3A4C5E", accent: "#F2E2C4", platformSet: "green" },
  { index: 6, name: "First Frost", base: "#2A3A42", accent: "#A8DCE8", platformSet: "ice" },
  { index: 7, name: "Blizzard", base: "#1C2733", accent: "#F2F6FA", platformSet: "storm" },
  { index: 8, name: "Stratosphere", base: "#171C2E", accent: "#FF9E6B", platformSet: "ice" },
  { index: 9, name: "Aurora", base: "#0E0B1C", accent: "#5CE8B0", platformSet: "ice" },
  // Amendment 4.2.3: band 11 was "Summit", which announced the ending in the
  // one place a player is guaranteed to look. Its manifest ships to the
  // browser, so the name in it matters.
  { index: 10, name: "Starfield", base: "#050508", accent: "#FFC24B", platformSet: null },
];

/** Band 10's second accent. Not part of the manifest schema; recorded for the report. */
export const AURORA_SECOND_ACCENT = "#B57FE8";

/** Contrast references for the player check (section 4.6). */
export const DARKEST_BACKGROUND = "#050508";
export const BRIGHTEST_BACKGROUND = "#5A5226";
/** The platform edge colour a gold character would merge with. */
export const PLATFORM_GOLD = "#FFC24B";

export const hexToRgb = (hex: string): [number, number, number] => {
  const value = Number.parseInt(hex.slice(1), 16);
  return [(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff];
};
