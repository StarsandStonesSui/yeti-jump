/**
 * The private feedback page (Phase 3H, decision F).
 *
 *   https://<app>.fly.dev/admin
 *
 * Everything the owner's friends wrote, newest first, with the nickname,
 * height, character and date of the run it was written about and a link that
 * plays that climb back - and, below it, every crash report (decision G).
 *
 * **It is rendered by the server**, as one page of HTML with no JavaScript and
 * nothing fetched. Three reasons:
 *
 * - it must not be part of the game's bundle. The bundle is checked for
 *   disclosures (`pnpm check:bundle`) and shipped to every player; an admin
 *   screen inside it would be code every player downloads and a page every
 *   player can open the shell of.
 * - the owner is not a programmer. A page the browser asks for a password
 *   before showing is a thing they already understand, and there is no code
 *   to paste into a box, no session to lose and nothing to set up.
 * - it is a list. A list does not need a framework.
 *
 * The code arrives by HTTP Basic authentication, which is why the browser
 * prompts: the username is ignored and the password is the admin code. Over
 * HTTPS - which is all Fly serves - that is the code in a request header, the
 * same place the invite code travels. It is never in the URL, so it is not in
 * a server log or in the browser's history.
 */
import { readFileSync } from "node:fs";
import { fromThisSite, RateLimit } from "./security.js";
import { shortAddress } from "@cosmic-jump/shared";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { SubmittedRun } from "./db.js";
import { sameCode } from "./invite.js";
import { explainRun } from "./explain.js";
import { isDecision, standingOf } from "./standing.js";
import type { CrashEntry, FeedbackEntry, PlaytestStore } from "./playtest.js";
import type { Service } from "./service.js";

/**
 * How many Yeti runs the page lists (amendment 8.6.4).
 *
 * Enough that a day of play-testing fits, and bounded so that the page stays
 * a page: the ordering puts everything that needs the owner at the top, so a
 * cut at two hundred cuts clean runs first.
 */
const ADMIN_RUN_LIMIT = 200;

/** Its own header too, so a script or a test can ask without Basic auth. */
export const ADMIN_HEADER = "x-cosmic-jump-admin";

const REALM = 'Basic realm="Cosmic Jump play-test", charset="UTF-8"';

const headerValue = (request: FastifyRequest, name: string): string => {
  const raw = request.headers[name];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return typeof value === "string" ? value : "";
};

/** The password out of `Authorization: Basic ...`, or "". */
const basicPassword = (request: FastifyRequest): string => {
  const header = headerValue(request, "authorization");
  if (!/^basic /i.test(header)) return "";
  const decoded = Buffer.from(header.slice(6).trim(), "base64").toString("utf8");
  const colon = decoded.indexOf(":");
  return colon < 0 ? decoded : decoded.slice(colon + 1);
};

const brisbane = new Intl.DateTimeFormat("en-AU", {
  timeZone: "Australia/Brisbane",
  dateStyle: "medium",
  timeStyle: "short",
});

const escape = (text: string): string =>
  text.replace(/[&<>"']/g, (character) => {
    if (character === "&") return "&amp;";
    if (character === "<") return "&lt;";
    if (character === ">") return "&gt;";
    if (character === '"') return "&quot;";
    return "&#39;";
  });

const time = (frames: number): string => {
  const seconds = frames / 60;
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${(seconds - minutes * 60).toFixed(1).padStart(4, "0")}`;
};

const STYLE = `
  :root { color-scheme: dark; }
  body { margin: 0; padding: 24px 18px 64px; background: #0A0908; color: #F2E9DE;
         font: 15px/1.5 "Saira", system-ui, -apple-system, sans-serif; }
  main { max-width: 760px; margin: 0 auto; }
  h1 { font-size: 24px; font-weight: 400; margin: 0 0 4px; }
  h2 { font-size: 17px; font-weight: 400; margin: 40px 0 10px; letter-spacing: 0.04em; }
  .lede { opacity: 0.7; margin: 0 0 8px; font-size: 13px; }
  .card { border: 1px solid rgba(242,233,222,0.14); border-radius: 8px;
          padding: 14px 16px; margin: 0 0 12px; background: rgba(242,233,222,0.03); }
  .who { display: flex; flex-wrap: wrap; gap: 10px; align-items: baseline;
         font-size: 13px; opacity: 0.78; margin-bottom: 8px; }
  .who .name { opacity: 1; font-size: 15px; }
  .said { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
  .why ul { margin: 6px 0 0; padding-left: 20px; }
  .why li { margin: 4px 0; line-height: 1.45; }
  .why li.w2::marker { color: #FF6B6B; }
  .why code { font-size: 11px; opacity: 0.5; }
  .crash .said { font-family: ui-monospace, Menlo, Consolas, monospace; font-size: 13px; }
  details { margin-top: 8px; font-size: 12px; opacity: 0.8; }
  pre { white-space: pre-wrap; overflow-wrap: anywhere; margin: 6px 0 0; }
  a { color: #E8C36B; }
  .empty { opacity: 0.7; }
`;

const feedbackCard = (entry: FeedbackEntry): string => {
  const who = entry.nickname === "" ? "Someone" : entry.nickname;
  const parts = [
    `<span class="name">${escape(who)}</span>`,
    `<span>${entry.metres} m</span>`,
    `<span>${time(entry.frames)}</span>`,
  ];
  if (entry.characterId !== "") parts.push(`<span>${escape(entry.characterId)}</span>`);
  parts.push(`<span>${escape(brisbane.format(new Date(entry.createdAt)))}</span>`);
  if (entry.replayable) {
    parts.push(`<a href="/play?watch=${encodeURIComponent(entry.runId)}">Watch this climb</a>`);
  }
  return `<article class="card"><div class="who">${parts.join("")}</div><p class="said">${escape(entry.text)}</p></article>`;
};

const crashCard = (entry: CrashEntry): string => {
  const parts = [
    `<span class="name">${escape(entry.nickname === "" ? "Unknown player" : entry.nickname)}</span>`,
    `<span>${escape(brisbane.format(new Date(entry.createdAt)))}</span>`,
  ];
  if (entry.replayable) {
    parts.push(`<a href="/play?watch=${encodeURIComponent(entry.runId)}">Watch that climb</a>`);
  }
  const stack =
    entry.stack === ""
      ? ""
      : `<details><summary>Where it happened</summary><pre>${escape(entry.stack)}</pre></details>`;
  const browser = entry.userAgent === "" ? "" : `<details><summary>Device</summary><pre>${escape(entry.userAgent)}</pre></details>`;
  return `<article class="card crash"><div class="who">${parts.join("")}</div><p class="said">${escape(entry.message)}</p>${stack}${browser}</article>`;
};

/* --------------------------- the Yeti runs section (amendment 8.6.4) */

/**
 * Which Yeti runs a filter link asks for. `review` means "review and bot",
 * because the owner reading the queue wants both and in that order.
 */
export type YetiFilter = "all" | "review" | "bot";

const isYetiFilter = (value: unknown): value is YetiFilter =>
  value === "all" || value === "review" || value === "bot";

/**
 * Bot first, then review, then clean, then an unjudged run; newest first
 * inside each (amendment 8.6.4).
 *
 * The runs that need the owner are at the top, which is the whole ordering
 * decision: a page that put the newest run first would bury the one run in
 * fifty that somebody has to look at.
 */
const VERDICT_ORDER: Readonly<Record<string, number>> = { bot: 0, review: 1, clean: 2 };
const byVerdict = (a: SubmittedRun, b: SubmittedRun): number =>
  (VERDICT_ORDER[a.verdict] ?? 3) - (VERDICT_ORDER[b.verdict] ?? 3) || b.createdAt - a.createdAt;

/**
 * One Yeti run, with what the machine thought, what the owner decided, and the
 * buttons that decide it (amendment 8 §8.8.12).
 *
 * The buttons are plain forms that post and redirect. There is no JavaScript
 * on this page and there is not going to be: it is behind the admin code, it
 * is a list, and the three reasons at the top of this file still hold.
 */
const yetiCard = (run: SubmittedRun, filter: YetiFilter, blocked: boolean): string => {
  const who = run.walletAddress === "" ? "No wallet" : shortAddress(run.walletAddress);
  const verdict = run.verdict === "" ? "not judged" : run.verdict;
  const standing = standingOf(run.verdict, run.decision);
  const why = explainRun(run);
  const reasons = why.reasons
    .map(
      (reason) =>
        `<li class="w${reason.weight}">${escape(reason.text)} <code>${escape(reason.flag)}</code></li>`,
    )
    .join("");
  const explained =
    `<div class="why"><p class="said">${escape(why.summary)}</p>` +
    (reasons === "" ? "" : `<ul>${reasons}</ul>`) +
    "</div>";
  const parts = [
    `<span class="name" title="${escape(run.walletAddress)}">${escape(who)}</span>`,
    `<span class="verdict v-${escape(verdict.replace(/[^a-z]/g, ""))}">${escape(verdict)}</span>`,
    `<span>score ${run.verdictScore}</span>`,
    `<span>${run.metres} m</span>`,
    `<span>${time(run.frames)}</span>`,
  ];
  if (run.summited) parts.push(`<span>summit</span>`);
  if (run.characterId !== "") parts.push(`<span>${escape(run.characterId)}</span>`);
  parts.push(`<span>${escape(brisbane.format(new Date(run.createdAt)))}</span>`);
  if (run.rejection !== null) parts.push(`<span class="verdict v-bot">${escape(run.rejection)}</span>`);
  /**
   * What the owner decided, beside what the machine thought and never instead
   * of it. A run that has been decided says so, with the time, so the record
   * shows both.
   */
  if (run.decision !== "") {
    parts.push(
      `<span class="decided">${run.decision === "cleared" ? "cleared" : "confirmed as a bot"}` +
        ` ${escape(brisbane.format(new Date(run.decidedAt)))}</span>`,
    );
  }
  parts.push(`<span class="standing">counts as <strong>${escape(standing)}</strong></span>`);
  parts.push(`<a href="/admin/replay/${encodeURIComponent(run.id)}">Watch</a>`);

  const numbers = Object.entries(run.signals)
    .map(([key, value]) => `${key}: ${typeof value === "number" ? Math.round(value * 1000) / 1000 : value}`)
    .join("\n");

  /**
   * Clear, Confirm and Reverse, on **every** run (the brief's instruction,
   * wider than §8.6.6's wording). What that settles is in `standing.ts`:
   * Clear means "this was a person" whatever the verdict was.
   */
  const button = (decision: string, label: string, hint: string): string =>
    `<button type="submit" name="decision" value="${decision}" title="${escape(hint)}">${label}</button>`;
  const decide =
    `<form class="decide" method="post" action="/admin/yeti/runs/${encodeURIComponent(run.id)}/decide">` +
    `<input type="hidden" name="back" value="${escape(filter)}" />` +
    (run.decision === "cleared"
      ? ""
      : button("cleared", "Clear", "This was a person. It counts towards badges and out of the three.")) +
    (run.decision === "confirmed"
      ? ""
      : button("confirmed", "Confirm", "This was a bot. It counts towards the wallet's three and towards no badge.")) +
    (run.decision === ""
      ? ""
      : button("", "Reverse", "Undo the decision. The original verdict stands again.")) +
    "</form>";

  /**
   * Unblock, on a blocked wallet only (the owner's answer to open question 3,
   * accepted with this button as its condition).
   */
  const unblock =
    run.walletAddress === "" || !blocked
      ? ""
      : `<form class="decide" method="post" action="/admin/yeti/wallets/${encodeURIComponent(run.walletAddress)}/unblock">` +
        `<input type="hidden" name="back" value="${escape(filter)}" />` +
        `<span class="blocked">This wallet is blocked.</span>` +
        `<button type="submit" name="unblock" value="yes" title="Bot runs before this moment stop counting towards the three.">Unblock wallet</button>` +
        "</form>";

  return `<article class="card"><div class="who">${parts.join("")}</div>${explained}` +
    `<details><summary>The numbers</summary><pre>${escape(numbers)}</pre></details>${decide}${unblock}</article>`;
};

/**
 * The Yeti runs section (amendment 8 §8.6.4, §8.8.12).
 *
 * Ordered so that the runs which need the owner are at the top, filtered by
 * the link they followed, and headed by **how many are waiting** - which open
 * question 7 said becomes worth building the moment a run in review is a
 * player waiting. From Y2 it is: the mint gate is on, so an undecided review
 * run is somebody who has earned a badge and cannot mint it.
 */
const yetiSection = (
  runs: SubmittedRun[],
  filter: YetiFilter,
  blocked: ReadonlySet<string>,
  hidingUnverified: boolean,
): string => {
  const ordered = [...runs].sort(byVerdict);
  const shown =
    filter === "all"
      ? ordered
      : filter === "bot"
        ? ordered.filter((run) => run.verdict === "bot")
        : ordered.filter((run) => run.verdict === "bot" || run.verdict === "review");
  const counts = {
    bot: ordered.filter((run) => run.verdict === "bot").length,
    review: ordered.filter((run) => run.verdict === "review").length,
    clean: ordered.filter((run) => run.verdict === "clean").length,
  };
  /** Runs nobody has decided about, which are the ones somebody is waiting on. */
  const waiting = ordered.filter(
    (run) => run.decision === "" && run.verdict === "review" && run.rejection === null,
  ).length;
  const link = (value: YetiFilter, label: string): string =>
    value === filter
      ? `<strong>${label}</strong>`
      : `<a href="/admin?yeti=${value}">${label}</a>`;
  const body =
    shown.length === 0
      ? `<p class="empty">No Yeti runs match. ${ordered.length} in all.</p>`
      : shown.map((run) => yetiCard(run, filter, blocked.has(run.walletAddress))).join("");
  const wallets = blocked.size;
  return `
  <h2>Yeti runs</h2>
  <p class="lede">
    ${counts.bot} bot, ${counts.review} in review, ${counts.clean} clean, ${ordered.length} in all.
    ${wallets === 0 ? "No wallet is blocked." : `<strong>${wallets} ${wallets === 1 ? "wallet is" : "wallets are"} blocked.</strong>`}
  </p>
  <p class="lede">
    ${
      waiting === 0
        ? "Nobody is waiting on you."
        : `<strong>${waiting} ${waiting === 1 ? "run is" : "runs are"} waiting on you.</strong> Until you clear one, that wallet cannot mint the badge it has earned.`
    }
  </p>
  <p class="lede">
    <strong>Minting is gated</strong>: a run only counts towards a badge once it is clean, or you
    have cleared it, and three runs standing as bots block a wallet. <strong>The boards are
    ${hidingUnverified ? "hiding review and bot runs." : "unchanged"}</strong>${
      hidingUnverified
        ? ""
        : " - every run still shows, whatever its verdict. That switch is off until the thresholds have been checked against real people."
    } Nobody is ever told their verdict.
  </p>
  <p class="lede">
    Show: ${link("review", "review and bot")} · ${link("bot", "bot only")} · ${link("all", "all runs")}
  </p>
  ${body}`;
};

const page = (
  feedback: FeedbackEntry[],
  crashes: CrashEntry[],
  yeti: {
    runs: SubmittedRun[];
    filter: YetiFilter;
    blocked: ReadonlySet<string>;
    hidingUnverified: boolean;
  } | null,
): string => {
  const said =
    feedback.length === 0
      ? `<p class="empty">Nothing yet. Feedback appears here the moment somebody sends it.</p>`
      : feedback.map(feedbackCard).join("");
  const broke =
    crashes.length === 0
      ? `<p class="empty">No crashes. This is the list you want to be empty.</p>`
      : crashes.map(crashCard).join("");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="robots" content="noindex, nofollow" />
<title>Cosmic Jump play-test feedback</title>
<style>${STYLE}</style>
</head>
<body>
<main>
  <h1>Play-test feedback</h1>
  <p class="lede">Newest first. ${feedback.length} ${feedback.length === 1 ? "note" : "notes"}, ${crashes.length} ${crashes.length === 1 ? "crash" : "crashes"}. Times are Brisbane time.</p>
  <h2>What people said</h2>
  ${said}
  <h2>Crashes</h2>
  ${broke}
  ${yeti === null ? "" : yetiSection(yeti.runs, yeti.filter, yeti.blocked, yeti.hidingUnverified)}
</main>
</body>
</html>
`;
};

/**
 * Installs the page. With no admin code set there is no page at all: a dev run
 * has nothing to protect it with, and a page that answered without a code
 * because none was configured would be exactly the mistake the production
 * config refuses to allow (`config.ts` requires the code in production).
 */
/**
 * The replay viewer's page (amendment 8.6.5).
 *
 * A shell: a canvas, the controls, and one script tag pointing at the admin
 * bundle. **The bundle is not in the public build** - it is built to
 * `packages/client/dist-admin/` which the static handler does not serve, and
 * this route reads it from disk behind the admin code. So there is no hashed
 * asset under `/` to guess at and nothing about the viewer reaches a player.
 *
 * The run's data is fetched by the script from a second route, also behind the
 * code, rather than inlined here: the column of a long climb is a few hundred
 * kilobytes of keys, and a page that carried it would be a page the browser
 * re-downloaded on every reload.
 */
const replayPage = (runId: string, available: boolean): string => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="robots" content="noindex, nofollow" />
<title>Cosmic Jump — watch a Yeti run</title>
<style>${STYLE}${REPLAY_STYLE}</style>
</head>
<body>
<main class="replay">
  <h1>Watch a Yeti run</h1>
  <p class="lede"><a href="/admin?yeti=review">Back to the runs</a></p>
  ${
    available
      ? `<div class="stage"><canvas id="view" width="360" height="640"></canvas></div>
  <div class="controls">
    <button type="button" id="play">Play</button>
    <button type="button" id="slower">Slower</button>
    <span id="rate">1x</span>
    <button type="button" id="faster">Faster</button>
    <button type="button" id="back">&minus;1 frame</button>
    <button type="button" id="forward">+1 frame</button>
  </div>
  <input type="range" id="scrub" min="0" max="0" value="0" step="1" aria-label="Frame" />
  <div id="timeline" class="timeline" aria-hidden="true"></div>
  <p id="readout" class="readout">Loading…</p>
  <p id="hash" class="readout"></p>
  <div id="verdict" class="card"></div>
  <script type="module" src="/admin/replay/app.js"></script>
  <script type="application/json" id="run-id">${scriptJson(runId)}</script>`
      : `<p class="empty">The replay viewer has not been built on this server.
  Run <code>pnpm build:admin</code> and set <code>COSMIC_JUMP_ADMIN_BUNDLE</code> to
  <code>packages/client/dist-admin/replay.js</code>.</p>`
  }
</main>
</body>
</html>
`;

const REPLAY_STYLE = `
  .replay { max-width: 860px; }
  .stage { display: flex; justify-content: center; background: #05070E; border-radius: 8px;
           padding: 8px; margin: 0 0 12px; }
  canvas { image-rendering: pixelated; max-width: 100%; height: auto; }
  .controls { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin: 0 0 10px; }
  button { font: inherit; color: #F2E9DE; background: rgba(242,233,222,0.08);
           border: 1px solid rgba(242,233,222,0.25); border-radius: 6px; padding: 6px 12px;
           cursor: pointer; }
  button:hover { background: rgba(242,233,222,0.16); }
  input[type="range"] { width: 100%; margin: 0 0 6px; }
  .timeline { position: relative; height: 26px; border: 1px solid rgba(242,233,222,0.14);
              border-radius: 6px; margin: 0 0 12px; overflow: hidden; }
  .timeline .mark { position: absolute; top: 0; bottom: 0; width: 2px; }
  .timeline .mark.REACTION_FLOOR { background: #FF6B6B; }
  .timeline .mark.FIRE_REACTION { background: #FFD166; }
  .timeline .mark.PERFECT_LANDING { background: #6BD5FF; }
  .timeline .head { position: absolute; top: 0; bottom: 0; width: 1px; background: #F2E9DE; }
  .readout { font-family: ui-monospace, Menlo, Consolas, monospace; font-size: 13px; margin: 0 0 6px; }
  .verdict { text-transform: uppercase; letter-spacing: 0.06em; font-size: 12px;
             border: 1px solid rgba(242,233,222,0.3); border-radius: 999px; padding: 1px 8px; }
  .v-bot { color: #FF6B6B; border-color: #FF6B6B; }
  .v-review { color: #FFD166; border-color: #FFD166; }
  .v-clean { color: #7BE495; border-color: #7BE495; }
  .decide { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-top: 10px; }
  .decide button { font: inherit; color: #F2E9DE; background: rgba(242,233,222,0.08);
                   border: 1px solid rgba(242,233,222,0.25); border-radius: 6px;
                   padding: 5px 11px; cursor: pointer; }
  .decide button:hover { background: rgba(242,233,222,0.16); }
  .decided { color: #7BE495; }
  .standing { opacity: 0.6; }
  .blocked { color: #FF6B6B; }
  .bad { color: #FF6B6B; }
  .good { color: #7BE495; }
`;

export interface AdminYetiOptions {
  /** The runs, the verdicts and the replay data all come from here. */
  readonly service: Service;
  /**
   * The built replay viewer, read from disk and served behind the code
   * (amendment 8.6.5). Null means the page says it has not been built, which
   * is a development server nobody has run `pnpm build:admin` on.
   */
  readonly adminBundle?: string | null;
}

/**
 * JSON that is safe inside a `<script>` element (Y3, the wallet-safety
 * review's finding 1). `JSON.stringify` leaves `<` alone, so a value holding
 * `</script><script>…` would end the element and start one of its own. As
 * `\u003c` it is the same string to the JSON parser and nothing to the HTML
 * one.
 */
export const scriptJson = (value: unknown): string =>
  JSON.stringify(value).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026");

/** What a run id looks like. Anything else is not a run, and gets a 404. */
const RUN_ID = /^[A-Za-z0-9_-]{1,128}$/;

/** Wrong admin codes allowed per address before a fifteen-minute lockout. */
export const ADMIN_FAILURES_ALLOWED = 20;
const ADMIN_LOCKOUT_MS = 15 * 60 * 1000;

export const registerAdminRoutes = (
  app: FastifyInstance,
  store: PlaytestStore,
  adminCode: string | null | undefined,
  yeti?: AdminYetiOptions | null,
): void => {
  const code = (adminCode ?? "").trim();
  if (code === "") return;

  if (code.length < 24) {
    console.warn(
      "cosmic-jump: the admin code is shorter than 24 characters. A longer, random one is much " +
        "harder to guess; see docs/PLAYTEST.md, section 8.",
    );
  }

  /**
   * Wrong codes, counted per address (finding 11). Twenty wrong answers in
   * fifteen minutes and that address is refused even the right one until the
   * window passes, so the code cannot be guessed at the speed of a loop.
   */
  const failures = new RateLimit(ADMIN_FAILURES_ALLOWED, ADMIN_LOCKOUT_MS);

  const allowed = (request: FastifyRequest): boolean => {
    if (failures.blocked(request.ip)) return false;
    const given = headerValue(request, ADMIN_HEADER);
    if (given !== "" && sameCode(given.trim(), code)) return true;
    const password = basicPassword(request);
    if (password !== "" && sameCode(password.trim(), code)) return true;
    // Only an attempt counts as a failure; a browser's first, empty request
    // is how Basic auth asks for the code at all.
    if (given !== "" || password !== "") failures.take(request.ip);
    return false;
  };

  /**
   * A button press must come from the admin page itself (finding 2): another
   * website cannot make the owner's browser press Clear or Unblock while the
   * owner is signed in to this page.
   */
  const crossSite = (request: FastifyRequest, reply: FastifyReply): FastifyReply | null =>
    fromThisSite(request.headers) ? null : privately(reply).code(403).send("not from this site\n");

  const ask = (reply: FastifyReply): FastifyReply =>
    reply
      .code(401)
      .header("www-authenticate", REALM)
      .type("text/html; charset=utf-8")
      .send(
        `<!doctype html><meta charset="utf-8"><title>Cosmic Jump</title>` +
          `<body style="background:#0A0908;color:#F2E9DE;font:15px system-ui;padding:24px">` +
          `<p>This page needs the admin code.</p>` +
          `<p>Leave the user name blank and paste the admin code as the password.</p>`,
      );

  /** Every admin answer carries these: never cached, never indexed, no referrer. */
  const privately = (reply: FastifyReply): FastifyReply =>
    reply
      .header("cache-control", "no-store")
      .header("referrer-policy", "no-referrer")
      .header("x-robots-tag", "noindex, nofollow")
      // Never inside another site's frame (finding 2). The global headers say
      // the same; this keeps it true if those are ever loosened for a player page.
      .header("x-frame-options", "DENY");

  const handler = async (request: FastifyRequest, reply: FastifyReply): Promise<FastifyReply> => {
    if (!allowed(request)) return ask(reply);
    const asked = (request.query as { yeti?: unknown } | undefined)?.yeti;
    const filter: YetiFilter = isYetiFilter(asked) ? asked : "review";
    let section: Parameters<typeof page>[2] = null;
    if (yeti) {
      const runs = yeti.service.yetiRuns(ADMIN_RUN_LIMIT);
      // One lookup per wallet rather than one per run: a block is a fact
      // about a wallet and every row it has gives the same answer.
      const blocked = new Set<string>();
      for (const address of new Set(runs.map((run) => run.walletAddress))) {
        if (address !== "" && yeti.service.yetiWalletBlocked(address)) blocked.add(address);
      }
      section = { runs, filter, blocked, hidingUnverified: yeti.service.hidingUnverified };
    }
    return privately(reply).type("text/html; charset=utf-8").send(
      page(store.listFeedback(), store.listCrashes(), section),
    );
  };

  app.get("/admin", handler);
  // Two paths, one page: /admin is what the owner will type, and
  // /admin/feedback is what it is, for a link in the instructions.
  app.get("/admin/feedback", handler);

  /* ------------------ the owner's four buttons (amendment 8 §8.8.12) */

  if (yeti) {
    const decisions = yeti.service;
    /**
     * Back to the list the owner was looking at.
     *
     * A redirect rather than a rendered page, so that a refresh after a
     * decision does not decide it again - the oldest reason there is for
     * post-then-redirect, and worth having on a page whose buttons change
     * whether somebody can mint.
     */
    const back = (reply: FastifyReply, body: unknown): FastifyReply => {
      const asked = (body as { back?: unknown } | undefined)?.back;
      const filter: YetiFilter = isYetiFilter(asked) ? asked : "review";
      return privately(reply).redirect(`/admin?yeti=${filter}#top`, 303);
    };

    /**
     * The buttons' own scope, with a parser for what a form posts.
     *
     * The buttons are plain HTML forms, so the browser sends
     * `application/x-www-form-urlencoded` - and Fastify parses JSON and text
     * only, so without this every button answered 415. The parser is added
     * inside an encapsulated `register`, so it exists for these two routes
     * and nowhere else: every other route still takes JSON alone.
     * `URLSearchParams` is the platform's own decoder for the browser's own
     * encoding, so this takes no new dependency.
     */
    app.register(async (forms) => {
      forms.addContentTypeParser(
        "application/x-www-form-urlencoded",
        { parseAs: "string" },
        (_request, body, done) => {
          done(null, Object.fromEntries(new URLSearchParams(body as string)));
        },
      );

      /**
       * Clear, Confirm and Reverse, on every run.
       *
       * **The verdict is never overwritten**: the decision is a second column
       * beside it with its own time, so the record always shows both what the
       * machine thought and what the owner decided, and Reverse is simply an
       * empty decision.
       */
      forms.post<{ Params: { runId: string } }>(
        "/admin/yeti/runs/:runId/decide",
        async (request, reply) => {
          if (!allowed(request)) return ask(reply);
          const refused = crossSite(request, reply);
          if (refused !== null) return refused;
          const asked = (request.body as { decision?: unknown } | undefined)?.decision;
          const decision = isDecision(asked) ? asked : null;
          if (decision === null) return privately(reply).code(400).send("no such decision\n");
          decisions.decideYetiRun(request.params.runId, decision);
          return back(reply, request.body);
        },
      );

      /**
       * Unblock a wallet, and undo an unblock.
       *
       * The owner's answer to open question 3 accepted "three bot runs blocks a
       * wallet" **on condition** that the admin page can unblock any wallet at
       * their discretion. Y2 builds the block and this button together, or it
       * does not build the block: a rule that can stop a real person playing
       * and cannot be reversed from the page the owner actually uses is not a
       * rule that should ship.
       */
      forms.post<{ Params: { address: string } }>(
        "/admin/yeti/wallets/:address/unblock",
        async (request, reply) => {
          if (!allowed(request)) return ask(reply);
          const refused = crossSite(request, reply);
          if (refused !== null) return refused;
          const asked = (request.body as { unblock?: unknown } | undefined)?.unblock;
          decisions.unblockYetiWallet(request.params.address, asked !== "no");
          return back(reply, request.body);
        },
      );
    });
  }

  /* ------------------------ the replay viewer (amendment 8.6.5) */

  if (!yeti) return;
  const service = yeti.service;
  const bundle = yeti.adminBundle ?? null;

  /**
   * The viewer's page. Behind the code like everything else here, and it is
   * the **only** thing that names the script - so a player has no path to it
   * even if they knew it existed.
   */
  app.get<{ Params: { runId: string } }>("/admin/replay/:runId", async (request, reply) => {
    if (!allowed(request)) return ask(reply);
    if (!RUN_ID.test(request.params.runId)) return privately(reply).code(404).send("no such run\n");
    return privately(reply)
      .type("text/html; charset=utf-8")
      .send(replayPage(request.params.runId, bundle !== null));
  });

  /**
   * The viewer's script, read from `dist-admin` on every request.
   *
   * Re-read rather than held in memory: it changes only when somebody
   * rebuilds it, and a server that had to be restarted to pick up a rebuild
   * would be a server the owner restarts while debugging a replay.
   */
  app.get("/admin/replay/app.js", async (request, reply) => {
    if (!allowed(request)) return ask(reply);
    if (bundle === null) return privately(reply).code(404).send("not built\n");
    try {
      const body = readFileSync(bundle, "utf8");
      return privately(reply).type("text/javascript; charset=utf-8").send(body);
    } catch {
      return privately(reply).code(404).send("not built\n");
    }
  });

  /**
   * One run's replay data: the tape, its whole column, the signal moments,
   * and what the verifier recorded - including the **trace hash**, which the
   * viewer recomputes as it plays so that the owner can see the two agree
   * (amendment 8.6.5).
   */
  app.get<{ Params: { runId: string } }>("/admin/replay/:runId/data", async (request, reply) => {
    if (!allowed(request)) return ask(reply);
    if (!RUN_ID.test(request.params.runId)) return privately(reply).code(404).send({ error: "UNKNOWN_RUN" });
    const watchable = await service.watchable(request.params.runId);
    if (watchable === null) return privately(reply).code(404).send({ error: "UNKNOWN_RUN" });
    const { run, chunks, moments, factionId, mode } = watchable;
    return privately(reply).send({
      runId: run.id,
      tape: run.tape,
      chunks,
      moments,
      factionId,
      mode,
      characterId: run.characterId,
      metres: run.metres,
      frames: run.frames,
      traceHash: run.traceHash,
      summited: run.summited,
      verdict: run.verdict,
      verdictScore: run.verdictScore,
      flags: run.flags,
      signals: run.signals,
      walletAddress: run.walletAddress,
      rejection: run.rejection,
      createdAt: run.createdAt,
    });
  });
};
