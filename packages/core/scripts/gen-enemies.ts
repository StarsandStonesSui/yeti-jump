/**
 * Regenerates fixtures/enemies.json (Phase 3B ground rule 3).
 *
 *   pnpm fixtures:enemies
 *
 * Regenerating it is a deliberate act, exactly as for platforms.json. If a
 * change moves an enemy, that is a change to every seed anyone has played,
 * not a fixture in need of refreshing. The recording itself is in
 * packages/core/test/enemySnapshot.ts.
 */
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { SNAPSHOT_COLUMNS, SNAPSHOT_ROWS, snapshotAllEnemies } from "../test/enemySnapshot.js";

const columns = snapshotAllEnemies();
const path = fileURLToPath(new URL("../../../fixtures/enemies.json", import.meta.url));
writeFileSync(
  path,
  `${JSON.stringify({ rows: SNAPSHOT_ROWS, columns: SNAPSHOT_COLUMNS, snapshot: columns }, null, 0)}\n`,
);
console.log(
  `wrote ${columns.length} columns, ${columns.reduce((n, c) => n + c.enemies, 0)} enemies on ` +
    `${columns.reduce((n, c) => n + c.rows, 0)} rows to ${path}`,
);
