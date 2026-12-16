/**
 * What each band actually carries (owner decision E, Phase 3C).
 *
 *   pnpm rates:powerups                 20 columns to the summit
 *   pnpm rates:powerups --columns 50    more, for a tighter figure
 *
 * Decision E sets the rates and asks, in so many words, to "report how many
 * pickups each band actually carries". A rate is per **thousand eligible
 * rungs**, and eligible is a narrow thing - a durable rung, above the forced
 * opening rows, carrying no enemy - so the configured number says very little
 * about how many pickups a climber meets in a band. That depends on how many
 * of the band's rows are rungs at all, which is the platform mix, and on how
 * many of those carry an enemy, which is the enemy rate rising up the climb.
 *
 * So this walks real columns, built from master seeds with keys derived the way
 * amendment 4.1.4 says, all the way to the summit, and counts.
 *
 * Development tool, never shipped, and it writes nothing. It exists so that
 * tuning in 3D starts from a measurement rather than from the table.
 */
import { createHash } from "node:crypto";
import { BANDS, BAND_METRES } from "@cosmic-jump/bands";
import { Column, PX_PER_METRE, PlatformType, PowerUp } from "@cosmic-jump/core";
import { ServerColumn } from "../src/column.js";

const argOf = (name: string, fallback: number): number => {
  const at = process.argv.indexOf(name);
  if (at === -1) return fallback;
  const value = Number(process.argv[at + 1]);
  return Number.isFinite(value) ? value : fallback;
};

const columns = argOf("--columns", 20);

/**
 * The same deterministic master seeds the solver climbs.
 *
 * The label is an identifier fixed at launch. **Do not change these bytes.**
 * It is not copy and no player sees it: a new label means new seeds and new
 * columns, so the power-up rates this script reports would no longer be
 * measured over the same ground as the rates already recorded in
 * `DECISIONS.md`. The rename to Cosmic Jump left it alone.
 */
const masterSeedFor = (index: number): Uint8Array =>
  new Uint8Array(createHash("sha256").update(`sui-jump/rates/${index}`).digest());

const PICKUP_NAMES = ["", "shoes", "bubble", "halo", "ray", "rocket"];

interface Tally {
  rows: number;
  /** Durable rungs above the forced opening rows, carrying no enemy. */
  eligible: number;
  pickups: number;
  byType: number[];
}

const empty = (): Tally => ({ rows: 0, eligible: 0, pickups: 0, byType: [0, 0, 0, 0, 0, 0] });

const bands: Tally[] = [];
for (let i = 0; i <= BANDS.length; i += 1) bands.push(empty());

/** The forced-static opening rows carry no pickup, matching enemies. */
const FORCED_STATIC_ROWS = 5;

for (let index = 0; index < columns; index += 1) {
  const server = new ServerColumn(masterSeedFor(index));
  const column = new Column(server.source);
  for (let row = 0; ; row += 1) {
    if (!column.ensureRow(row)) break;
    if (row > column.topIndex) break;
    const at = column.rowAt(row);
    if (at.type === PlatformType.SUMMIT) break;
    const band = Math.min(
      bands.length - 1,
      Math.max(0, Math.floor(-at.y / PX_PER_METRE / BAND_METRES)),
    );
    const tally = bands[band] as Tally;
    tally.rows += 1;
    const durable = at.type === PlatformType.STATIC || at.type === PlatformType.MOVING;
    if (row > FORCED_STATIC_ROWS && durable && at.enemy === null) tally.eligible += 1;
    if (at.pickup === PowerUp.NONE) continue;
    tally.pickups += 1;
    tally.byType[at.pickup] = (tally.byType[at.pickup] ?? 0) + 1;
  }
}

const per = (part: number, whole: number): string =>
  whole === 0 ? "-" : (part / whole).toFixed(1);

console.log("");
console.log(`${columns} columns, floor to summit, shipped band table`);
console.log("");
console.log(
  "band   rows   eligible   pickups   per column   set /1000   measured /1000   " +
    "shoes  bubble  halo  ray  rocket",
);

let totalRows = 0;
let totalEligible = 0;
let totalPickups = 0;

for (const [index, tally] of bands.entries()) {
  if (tally.rows === 0) continue;
  totalRows += tally.rows;
  totalEligible += tally.eligible;
  totalPickups += tally.pickups;
  const configured = BANDS[index]?.powerupPerMille;
  const measured = tally.eligible === 0 ? 0 : Math.round((tally.pickups / tally.eligible) * 1000);
  console.log(
    String(index + 1).padStart(4) +
      String(tally.rows).padStart(7) +
      String(tally.eligible).padStart(11) +
      String(tally.pickups).padStart(10) +
      per(tally.pickups, columns).padStart(13) +
      String(configured ?? "-").padStart(12) +
      String(measured).padStart(17) +
      "   " +
      tally.byType
        .slice(1)
        .map((count, id) => `${PICKUP_NAMES[id + 1]} ${count}`)
        .join("  "),
  );
}

console.log("");
console.log(
  `${totalPickups} pickups on ${totalEligible} eligible rungs of ${totalRows} rows - ` +
    `${per(totalPickups, columns)} a climb, ` +
    `${Math.round((totalPickups / totalEligible) * 1000)} per thousand eligible, ` +
    `${Math.round((totalPickups / totalRows) * 1000)} per thousand rows.`,
);
console.log("");
