/**
 * A few facts about Yeti Jump's own deployment, kept in the database (Y3).
 *
 * - **Which network it last ran on**, so that switching empties the badge
 *   cache, whose rows say what a wallet holds on the old network (§8.9.5).
 * - **When it first ran on each network**, which is the line the reset draws:
 *   Yeti rows from before the switch go, and a run somebody finished in the
 *   minute between the switch and the reset stays (§8.9.9).
 * - **The Summit reveal's latch** (§8.9.8).
 *
 * Nothing here is Cosmic Jump's.
 */
import type Database from "better-sqlite3";

export class YetiState {
  constructor(private readonly db: Database.Database) {
    db.exec(`CREATE TABLE IF NOT EXISTS yeti_state (
      key   TEXT PRIMARY KEY,
      value TEXT NOT NULL
    )`);
  }

  get(key: string): string | null {
    const row = this.db.prepare("SELECT value FROM yeti_state WHERE key = ?").get(key) as
      | { value: string }
      | undefined;
    return row?.value ?? null;
  }

  set(key: string, value: string): void {
    this.db
      .prepare(
        "INSERT INTO yeti_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      )
      .run(key, value);
  }

  /** Writes a value only if there is none. A latch. */
  setOnce(key: string, value: string): void {
    this.db.prepare("INSERT OR IGNORE INTO yeti_state (key, value) VALUES (?, ?)").run(key, value);
  }

  /**
   * Called once at start-up with the network the server is running on.
   *
   * **A change of network empties `badge_mints`**: those rows were read from
   * the other network's contract and are keyed by address alone. The first
   * start on a network also records when, for the reset.
   */
  startOn(network: "testnet" | "mainnet", at: number): { switched: boolean; since: number } {
    const before = this.get("network");
    const switched = before !== null && before !== network;
    this.db.transaction(() => {
      // A first start counts as a change: rows from before this code are
      // from whichever network ran then, and the cache costs nothing to refill.
      if (before !== network) this.db.prepare("DELETE FROM badge_mints").run();
      this.set("network", network);
      this.setOnce(`network_since:${network}`, String(at));
    })();
    return { switched, since: Number(this.get(`network_since:${network}`)) };
  }
}
