/**
 * Everything the pipeline has to say, as data. The report is built from these,
 * and the exit code is decided by them, so there is one source of truth for
 * whether a run passed.
 */

/**
 * `INFO` sits between `PASS` and `WARN`: something the pipeline did that is
 * worth saying out loud, and is not a problem.
 *
 * It exists because a `PASS` is invisible - the report and the CLI both hide
 * them, and only the tally counts them - so "reported" and "passed" were the
 * same thing, which is fine for a measurement under its threshold and useless
 * for a decision the pipeline made on your behalf. Taking `reaching.png` as
 * the Squid's `reach` frame is exactly that: correct, deliberate, and
 * something you would want to see once.
 *
 * It never affects the exit code.
 */
export type Level = "PASS" | "INFO" | "WARN" | "FAIL";

export interface Finding {
  readonly level: Level;
  /** Repository-relative path of the raw file, or of the output for output-only checks. */
  readonly file: string;
  /** Short, stable name of the check, e.g. "margins" or "tileHeight". */
  readonly check: string;
  /** What was measured, in words a person can read. */
  readonly value: string;
  /** What to do about it. Empty for a PASS. */
  readonly remedy?: string;
  /** The sidecar key that would override this decision, where one exists. */
  readonly sidecar?: string;
}

export const pass = (file: string, check: string, value: string): Finding => ({
  level: "PASS",
  file,
  check,
  value,
});

export const info = (file: string, check: string, value: string): Finding => ({
  level: "INFO",
  file,
  check,
  value,
});

export const warn = (
  file: string,
  check: string,
  value: string,
  remedy: string,
  sidecar?: string,
): Finding => ({ level: "WARN", file, check, value, remedy, ...(sidecar ? { sidecar } : {}) });

export const fail = (
  file: string,
  check: string,
  value: string,
  remedy: string,
  sidecar?: string,
): Finding => ({ level: "FAIL", file, check, value, remedy, ...(sidecar ? { sidecar } : {}) });

export const count = (findings: readonly Finding[]): Record<Level, number> => {
  const totals: Record<Level, number> = { PASS: 0, INFO: 0, WARN: 0, FAIL: 0 };
  for (const finding of findings) totals[finding.level] += 1;
  return totals;
};

/** Raised inside a processor to stop that one file; the run carries on. */
export class FileFailure extends Error {
  constructor(readonly finding: Finding) {
    super(`${finding.file}: ${finding.check}: ${finding.value}`);
    this.name = "FileFailure";
  }
}
