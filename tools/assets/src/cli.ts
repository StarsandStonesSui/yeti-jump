/**
 * pnpm assets:build | assets:check | assets:report (amendment 3 section 9).
 */
import { spawn } from "node:child_process";
import { PLATFORM_SETS, type PlatformSet } from "./bands.js";
import { type BuildOptions, type RunResult, build, check } from "./build.js";
import { count } from "./findings.js";
import { writeReport } from "./report.js";

const usage = `usage:
  pnpm assets:build [--band N]... [--set NAME]... [--player] [--fix-margins]
  pnpm assets:check
  pnpm assets:report`;

const parse = (args: string[]): BuildOptions => {
  const bands: number[] = [];
  const sets: PlatformSet[] = [];
  let player = false;
  let fixMargins = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] as string;
    if (arg === "--band") {
      const n = Number(args[++i]);
      if (!Number.isInteger(n) || n < 1 || n > 11) throw new Error(`--band takes 1 to 11, got ${args[i]}`);
      bands.push(n - 1);
    } else if (arg === "--set") {
      const set = args[++i] as PlatformSet;
      if (!(PLATFORM_SETS as readonly string[]).includes(set)) throw new Error(`--set takes ${PLATFORM_SETS.join(", ")}, got ${set}`);
      sets.push(set);
    } else if (arg === "--player") player = true;
    else if (arg === "--fix-margins") fixMargins = true;
    else throw new Error(`unknown option ${arg}\n${usage}`);
  }
  return { bands, sets, player, fixMargins };
};

const open = (path: string): void => {
  const [cmd, args] =
    process.platform === "win32" ? ["cmd", ["/c", "start", "", path]] : process.platform === "darwin" ? ["open", [path]] : ["xdg-open", [path]];
  spawn(cmd as string, args as string[], { detached: true, stdio: "ignore" }).unref();
};

const summarise = (result: RunResult, reportPath: string): void => {
  const c = count(result.scoped);
  for (const f of result.scoped) {
    if (f.level === "PASS") continue;
    console.log(`${f.level} ${f.file}  ${f.check}: ${f.value}`);
  }
  console.log(
    `\n${result.processed.length} processed, ${result.skipped.length} unchanged · ` +
      `${c.PASS} pass, ${c.INFO} info, ${c.WARN} warn, ${c.FAIL} fail`,
  );
  console.log(`report: ${reportPath}`);
  if (c.FAIL > 0) process.exitCode = 1;
};

const [command, ...rest] = process.argv.slice(2);
try {
  if (command === "build") {
    const result = await build(parse(rest));
    summarise(result, writeReport(result));
  } else if (command === "check") {
    const result = await check();
    summarise(result, writeReport(result));
  } else if (command === "report") {
    const result = await check();
    const path = writeReport(result);
    console.log(`report: ${path}`);
    open(path);
  } else {
    console.error(usage);
    process.exitCode = 2;
  }
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 2;
}
