/**
 * Days and months, in Brisbane (amendment 4.1.11).
 *
 * The daily board is "every run submitted that Australia/Brisbane day", and the
 * monthly board sums over the days of a calendar month there. Brisbane is
 * UTC+10 and has never observed daylight saving, so the whole calendar is a
 * fixed offset and no timezone database is needed. That is the only reason this
 * is arithmetic rather than a dependency, and it is worth knowing that it stops
 * being true the day Queensland adopts daylight saving.
 *
 * This replaces the round calendar of `DailySeedProvider`: rounds are retired,
 * but the day boundary they ran on is the one the boards still use.
 */

/** UTC+10, fixed. */
export const BRISBANE_OFFSET_MS = 10 * 60 * 60 * 1000;
export const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Written with explicit character classes so the same string can be dropped
 * straight into a JSON schema without escaping.
 */
export const DAY_PATTERN = "^[0-9]{4}-[0-9]{2}-[0-9]{2}$";
export const MONTH_PATTERN = "^[0-9]{4}-[0-9]{2}$";

const DAY = new RegExp(DAY_PATTERN);
const MONTH = new RegExp(MONTH_PATTERN);

/** The Brisbane calendar day containing a unix ms instant, as `YYYY-MM-DD`. */
export const dayAt = (atMs: number): string =>
  new Date(atMs + BRISBANE_OFFSET_MS).toISOString().slice(0, 10);

export const isDay = (day: string): boolean => DAY.test(day) && Number.isFinite(dayOpensAt(day));
export const isMonth = (month: string): boolean =>
  MONTH.test(month) && Number.isFinite(Date.parse(`${month}-01T00:00:00.000Z`));

/** Midnight in Brisbane at the start of a day, as unix ms. */
export const dayOpensAt = (day: string): number =>
  Date.parse(`${day}T00:00:00.000Z`) - BRISBANE_OFFSET_MS;

/** The half-open interval `[opensAt, closesAt)` a day covers. */
export const dayBounds = (day: string): { opensAt: number; closesAt: number } => {
  const opensAt = dayOpensAt(day);
  return { opensAt, closesAt: opensAt + DAY_MS };
};

/** The month a day belongs to, `YYYY-MM`. */
export const monthOf = (day: string): string => day.slice(0, 7);

/** Every day of a calendar month, in order. */
export const daysOfMonth = (month: string): string[] => {
  const first = new Date(`${month}-01T00:00:00.000Z`);
  const days: string[] = [];
  const target = first.getUTCMonth();
  for (let cursor = new Date(first); cursor.getUTCMonth() === target; ) {
    days.push(cursor.toISOString().slice(0, 10));
    cursor = new Date(cursor.getTime() + DAY_MS);
  }
  return days;
};
