/**
 * Feedback and crash reports (Phase 3H, decisions F and G).
 *
 * Both are play-test machinery rather than part of the game, so they live in
 * their own module and their own tables, sharing the one connection the rest
 * of the storage uses. Nothing here is ranked, signed or replayed: it is what
 * the owner's friends said, and what broke while they said it.
 *
 * At launch the whole module can go, or stay, without anything in the
 * simulation or the leaderboard caring.
 */
import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";

/** One piece of feedback, with the run it was written about. */
export interface FeedbackEntry {
  id: string;
  /** The submitted run, or "" when the run was never accepted. */
  runId: string;
  text: string;
  createdAt: number;
  /** From the run, for the page. Empty when the run is unknown. */
  nickname: string;
  metres: number;
  frames: number;
  characterId: string;
  /** Whether that run can be watched back: it is in the runs table. */
  replayable: boolean;
}

export interface CrashEntry {
  id: string;
  createdAt: number;
  message: string;
  stack: string;
  /** The browser's own description of itself. Truncated. */
  userAgent: string;
  runId: string;
  nickname: string;
  replayable: boolean;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS feedback (
  id         TEXT PRIMARY KEY,
  run_id     TEXT NOT NULL,
  text       TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  ip         TEXT NOT NULL
);
-- One piece of feedback per run (decision F: "stored with that run"). A
-- second send corrects the first rather than filling the page with drafts.
-- Not a partial index: SQLite will only resolve an upsert against a unique
-- index whose WHERE clause the statement repeats, and a feedback row with no
-- run is something the route does not allow in the first place.
CREATE UNIQUE INDEX IF NOT EXISTS feedback_run ON feedback (run_id);
CREATE INDEX IF NOT EXISTS feedback_newest ON feedback (created_at DESC);

CREATE TABLE IF NOT EXISTS crashes (
  id         TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  message    TEXT NOT NULL,
  stack      TEXT NOT NULL,
  user_agent TEXT NOT NULL,
  run_id     TEXT NOT NULL,
  ip         TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS crashes_newest ON crashes (created_at DESC);
CREATE INDEX IF NOT EXISTS crashes_by_ip ON crashes (ip, created_at DESC);
`;

/**
 * How many crash reports one address may file in an hour, and how close
 * together (decision G).
 *
 * A crash loop is the thing being guarded against: a page that throws on
 * every frame would otherwise write sixty rows a second. Twenty an hour is
 * far more than a real play-test produces and still bounded, and the client
 * sends at most a few per page load anyway. These are limits on a new route,
 * not a change to the ones spec 6.2 sets for play.
 */
export const MAX_CRASHES_PER_HOUR = 20;
export const MIN_CRASH_GAP_MS = 2_000;
const HOUR_MS = 60 * 60 * 1000;

/** How much of a browser's self-description is worth keeping. */
const USER_AGENT_CHARS = 200;

/** The newest first, and not more than a page of them. */
const PAGE = 200;

export class PlaytestStore {
  constructor(private readonly db: Database.Database) {
    this.db.exec(SCHEMA);
  }

  /**
   * Stores a piece of feedback against a run. A second one for the same run
   * replaces the first: the box is on the result screen, and someone who
   * writes a sentence, sends it and then thinks of a better one should get
   * the better one rather than both.
   */
  addFeedback(input: { runId: string; text: string; ip: string; at: number }): FeedbackEntry {
    if (input.runId === "") {
      // Feedback belongs to a climb (decision F). The route refuses an
      // unknown run before it gets here, and this is the second lock.
      throw new Error("cosmic-jump: feedback must name the run it is about");
    }
    const id = randomUUID();
    this.db
      .prepare(
        `INSERT INTO feedback (id, run_id, text, created_at, ip)
         VALUES (@id, @run_id, @text, @created_at, @ip)
         ON CONFLICT (run_id) DO UPDATE
           SET text = excluded.text, created_at = excluded.created_at, ip = excluded.ip`,
      )
      .run({
        id,
        run_id: input.runId,
        text: input.text,
        created_at: input.at,
        ip: input.ip,
      });
    const stored = this.feedbackForRun(input.runId);
    return (
      stored ?? { ...EMPTY_FEEDBACK, id, runId: input.runId, text: input.text, createdAt: input.at }
    );
  }

  feedbackForRun(runId: string): FeedbackEntry | null {
    if (runId === "") return null;
    const row = this.db
      .prepare(`${FEEDBACK_SELECT} WHERE f.run_id = ?`)
      .get(runId) as FeedbackRow | undefined;
    return row ? toFeedback(row) : null;
  }

  /** Every piece of feedback, newest first (decision F). */
  listFeedback(limit = PAGE): FeedbackEntry[] {
    const rows = this.db
      .prepare(`${FEEDBACK_SELECT} ORDER BY f.created_at DESC LIMIT ?`)
      .all(limit) as FeedbackRow[];
    return rows.map(toFeedback);
  }

  /**
   * Whether this address may file another crash report. Counted in the
   * database rather than in memory, because a crash loop that restarts the
   * page restarts anything held in memory with it.
   */
  crashAllowed(ip: string, at: number): boolean {
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS count, COALESCE(MAX(created_at), 0) AS lastAt FROM crashes
         WHERE ip = ? AND created_at > ?`,
      )
      .get(ip, at - HOUR_MS) as { count: number; lastAt: number };
    if (row.count >= MAX_CRASHES_PER_HOUR) return false;
    return at - row.lastAt >= MIN_CRASH_GAP_MS;
  }

  addCrash(input: {
    message: string;
    stack: string;
    userAgent: string;
    runId: string;
    ip: string;
    at: number;
  }): void {
    this.db
      .prepare(
        `INSERT INTO crashes (id, created_at, message, stack, user_agent, run_id, ip)
         VALUES (@id, @created_at, @message, @stack, @user_agent, @run_id, @ip)`,
      )
      .run({
        id: randomUUID(),
        created_at: input.at,
        message: input.message,
        stack: input.stack,
        user_agent: input.userAgent.slice(0, USER_AGENT_CHARS),
        run_id: input.runId,
        ip: input.ip,
      });
  }

  listCrashes(limit = PAGE): CrashEntry[] {
    const rows = this.db
      .prepare(
        `SELECT c.*, r.nickname AS nickname, r.id AS joined_id FROM crashes c
         LEFT JOIN runs r ON r.id = c.run_id
         ORDER BY c.created_at DESC LIMIT ?`,
      )
      .all(limit) as CrashRow[];
    return rows.map((row) => ({
      id: row.id,
      createdAt: row.created_at,
      message: row.message,
      stack: row.stack,
      userAgent: row.user_agent,
      runId: row.run_id,
      nickname: row.nickname ?? "",
      replayable: row.joined_id !== null,
    }));
  }

  counts(): { feedback: number; crashes: number } {
    const feedback = this.db.prepare(`SELECT COUNT(*) AS n FROM feedback`).get() as { n: number };
    const crashes = this.db.prepare(`SELECT COUNT(*) AS n FROM crashes`).get() as { n: number };
    return { feedback: feedback.n, crashes: crashes.n };
  }
}

/**
 * The join that gives a piece of feedback its run. A `LEFT JOIN`, because
 * feedback outlives a rejected run and because a run id the client invented
 * must not take the page down.
 */
const FEEDBACK_SELECT = `
  SELECT f.*, r.nickname AS nickname, r.metres AS metres, r.frames AS frames,
         r.character_id AS character_id, r.id AS joined_id
  FROM feedback f
  LEFT JOIN runs r ON r.id = f.run_id`;

interface FeedbackRow {
  id: string;
  run_id: string;
  text: string;
  created_at: number;
  ip: string;
  nickname: string | null;
  metres: number | null;
  frames: number | null;
  character_id: string | null;
  joined_id: string | null;
}

interface CrashRow {
  id: string;
  created_at: number;
  message: string;
  stack: string;
  user_agent: string;
  run_id: string;
  ip: string;
  nickname: string | null;
  joined_id: string | null;
}

const EMPTY_FEEDBACK: FeedbackEntry = {
  id: "",
  runId: "",
  text: "",
  createdAt: 0,
  nickname: "",
  metres: 0,
  frames: 0,
  characterId: "",
  replayable: false,
};

const toFeedback = (row: FeedbackRow): FeedbackEntry => ({
  id: row.id,
  runId: row.run_id,
  text: row.text,
  createdAt: row.created_at,
  nickname: row.nickname ?? "",
  metres: row.metres ?? 0,
  frames: row.frames ?? 0,
  characterId: row.character_id ?? "",
  replayable: row.joined_id !== null,
});
