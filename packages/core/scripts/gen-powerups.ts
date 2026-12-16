/**
 * Regenerates fixtures/powerups.json (Phase 3C ground rule 3).
 *
 *   pnpm fixtures:powerups
 *
 * Regenerating it is a deliberate act, exactly as for platforms.json and
 * enemies.json. If a change moves a pickup, that is a change to every seed
 * anyone has played, not a fixture in need of refreshing. The recording itself
 * is in packages/core/test/powerupSnapshot.ts.
 */
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { SNAPSHOT_COLUMNS, SNAPSHOT_ROWS, snapshotAllPowerUps } from "../test/powerupSnapshot.js";

const columns = snapshotAllPowerUps();
const path = fileURLToPath(new URL("../../../fixtures/powerups.json", import.meta.url));
writeFileSync(
  path,
  `${JSON.stringify({ rows: SNAPSHOT_ROWS, columns: SNAPSHOT_COLUMNS, snapshot: columns }, null, 0)}\n`,
);
console.log(
  `wrote ${columns.length} columns, ${columns.reduce((n, c) => n + c.pickups, 0)} pickups on ` +
    `${columns.reduce((n, c) => n + c.rows, 0)} rows to ${path}`,
);
