/**
 * Regenerates fixtures/platforms.json (Phase 3 ground rule 3).
 *
 *   pnpm fixtures:platforms
 *
 * Regenerating it is a deliberate act. If a change moves a platform, that is
 * a change to every seed anyone has played, not a fixture that needs
 * refreshing. The recording itself is in packages/core/test/platformSnapshot.ts.
 */
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { SNAPSHOT_COLUMNS, SNAPSHOT_ROWS, snapshotAll } from "../test/platformSnapshot.js";

const columns = snapshotAll();
const path = fileURLToPath(new URL("../../../fixtures/platforms.json", import.meta.url));
writeFileSync(
  path,
  `${JSON.stringify({ rows: SNAPSHOT_ROWS, columns: SNAPSHOT_COLUMNS, snapshot: columns }, null, 0)}\n`,
);
console.log(
  `wrote ${columns.length} columns, ${columns.reduce((n, c) => n + c.rows, 0)} rows to ${path}`,
);
