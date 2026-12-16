/**
 * The play-test: the invite code, feedback, crash reports and the private
 * feedback page (Phase 3H, decisions D to G).
 *
 * These are the milestone's acceptance criteria. Each one is about a refusal
 * as much as about a success: a gate that lets everyone in, a feedback box
 * with no length cap and a crash route with no rate limit are all worse than
 * not having them.
 */
import { INVITE_HEADER } from "@cosmic-jump/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ADMIN_HEADER } from "../src/admin.js";
import { MAX_CRASHES_PER_HOUR, PlaytestStore } from "../src/playtest.js";
import { buildServer } from "../src/server.js";
import { type Harness, harness, playOverHttp } from "./helpers.js";

process.env.COSMIC_JUMP_LOG_LEVEL = "silent";

const INVITE = "climb-together-2026";
/**
 * A run id with no run behind it. Feedback always names a climb (decision F),
 * and a page test that only wants a row on the page does not need to play
 * one - what it does need is for the page to cope with a note whose run is
 * not in the table, which is what this is.
 */
const LOOSE_RUN = "00000000-1111-4222-8333-444444444444";
const ADMIN = "owner-only-9f3k2j";

let h: Harness;
let playtest: PlaytestStore;
let app: ReturnType<typeof buildServer>;

beforeEach(() => {
  h = harness();
  playtest = new PlaytestStore(h.store.handle);
  app = buildServer(h.service, { inviteCode: INVITE, adminCode: ADMIN, playtest });
});

afterEach(async () => {
  await app.close();
  h.store.close();
});

const withCode = { [INVITE_HEADER]: INVITE };

describe("the invite code", () => {
  it("refuses to open a run without it", async () => {
    const response = await app.inject({ method: "POST", url: "/v1/runs/open", payload: {} });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({ error: "INVITE_REQUIRED" });
  });

  it("opens a run with it", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/v1/runs/open",
      payload: {},
      headers: withCode,
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toHaveProperty("runId");
  });

  it("refuses a wrong code, however close", async () => {
    for (const wrong of [`${INVITE}x`, INVITE.slice(0, -1), INVITE.toUpperCase(), ""]) {
      const response = await app.inject({
        method: "POST",
        url: "/v1/runs/open",
        payload: {},
        headers: { [INVITE_HEADER]: wrong },
      });
      expect(response.statusCode, wrong).toBe(401);
    }
  });

  it("guards every route that is part of playing", async () => {
    // Opening, climbing, submitting, watching a climb back and both
    // leaderboards. A gate on `open` alone would be no gate: a client that
    // kept a run id could carry on without one.
    const guarded: [string, string][] = [
      ["POST", "/v1/runs/anything/chunks/3"],
      ["POST", "/v1/runs/anything/submit"],
      ["GET", "/v1/runs/anything/tape"],
      ["GET", "/v1/leaderboard/daily/2026-09-16"],
      ["GET", "/v1/leaderboard/monthly/2026-09"],
      // And the highlights feed, which is nicknames and heights and therefore
      // exactly as private as the board it sits under.
      ["GET", "/v1/highlights"],
    ];
    for (const [method, url] of guarded) {
      const response = await app.inject({ method: method as "GET", url, payload: {} });
      expect(response.statusCode, url).toBe(401);
    }
  });

  it("leaves the health check, the key and crash reports outside the gate", async () => {
    // The host calls the health check; amendment 4.8.2 publishes the key on
    // purpose; and a crash report from a device that never got in is the one
    // the owner most wants.
    expect((await app.inject({ method: "GET", url: "/healthz" })).statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: "/v1/verifier/key" })).statusCode).toBe(200);
    const crash = await app.inject({
      method: "POST",
      url: "/v1/crash",
      payload: { message: "it broke before I could type the code" },
    });
    expect(crash.statusCode).toBe(202);
  });

  it("tells a client whether a code is needed at all", async () => {
    const asked = await app.inject({ method: "GET", url: "/v1/invite/check" });
    expect(asked.statusCode).toBe(401);
    const withIt = await app.inject({
      method: "GET",
      url: "/v1/invite/check",
      headers: withCode,
    });
    expect(withIt.json()).toEqual({ required: true, ok: true });
  });

  it("has no gate at all when no code is configured", async () => {
    // A dev run, and every other test in this suite. The production config
    // refuses to start without a code, so this cannot be a live server.
    const open = buildServer(h.service, { playtest });
    try {
      const check = await open.inject({ method: "GET", url: "/v1/invite/check" });
      expect(check.json()).toEqual({ required: false, ok: true });
      const run = await open.inject({ method: "POST", url: "/v1/runs/open", payload: {} });
      expect(run.statusCode).toBe(200);
    } finally {
      await open.close();
    }
  });
});

describe("feedback", () => {
  const playAndSubmit = async (): Promise<string> => {
    const run = await playOverHttp(app, h, { headers: withCode });
    const submitted = await app.inject({
      method: "POST",
      url: `/v1/runs/${run.runId}/submit`,
      payload: { tape: run.tape, nickname: "Climber" },
      headers: withCode,
    });
    const body = submitted.json() as { accepted: boolean; runId?: string };
    expect(body.accepted).toBe(true);
    expect(body.runId).toBeTruthy();
    return body.runId as string;
  };

  it("stores a note against the run it is about", async () => {
    const runId = await playAndSubmit();
    const sent = await app.inject({
      method: "POST",
      url: `/v1/runs/${runId}/feedback`,
      payload: { text: "The thorns are brutal in band four." },
      headers: withCode,
    });
    expect(sent.statusCode).toBe(200);

    const stored = playtest.feedbackForRun(runId);
    expect(stored?.text).toBe("The thorns are brutal in band four.");
    // And it carries the run with it, which is what the page shows.
    expect(stored?.nickname).toBe("Climber");
    expect(stored?.metres).toBeGreaterThan(0);
    expect(stored?.replayable).toBe(true);
  });

  it("caps it at five hundred characters", async () => {
    const runId = await playAndSubmit();
    const tooLong = await app.inject({
      method: "POST",
      url: `/v1/runs/${runId}/feedback`,
      payload: { text: "x".repeat(501) },
      headers: withCode,
    });
    expect(tooLong.statusCode).toBe(400);
    expect(playtest.feedbackForRun(runId)).toBeNull();

    const atTheLimit = await app.inject({
      method: "POST",
      url: `/v1/runs/${runId}/feedback`,
      payload: { text: "y".repeat(500) },
      headers: withCode,
    });
    expect(atTheLimit.statusCode).toBe(200);
    expect(playtest.feedbackForRun(runId)?.text.length).toBe(500);
  });

  it("refuses an empty note and an unknown run", async () => {
    const runId = await playAndSubmit();
    const empty = await app.inject({
      method: "POST",
      url: `/v1/runs/${runId}/feedback`,
      payload: { text: "   " },
      headers: withCode,
    });
    expect(empty.statusCode).toBe(400);

    const nowhere = await app.inject({
      method: "POST",
      url: "/v1/runs/11111111-2222-4333-8444-555555555555/feedback",
      payload: { text: "about a run that does not exist" },
      headers: withCode,
    });
    expect(nowhere.statusCode).toBe(404);
  });

  it("needs the invite code", async () => {
    const runId = await playAndSubmit();
    const sent = await app.inject({
      method: "POST",
      url: `/v1/runs/${runId}/feedback`,
      payload: { text: "no code, no note" },
      headers: {},
    });
    expect(sent.statusCode).toBe(401);
  });

  it("lets a second thought replace the first", async () => {
    // The box is on the result screen; somebody who writes a sentence, sends
    // it and thinks of a better one should get the better one, not both.
    const runId = await playAndSubmit();
    for (const text of ["first thought", "second, better thought"]) {
      const sent = await app.inject({
        method: "POST",
        url: `/v1/runs/${runId}/feedback`,
        payload: { text },
        headers: withCode,
      });
      expect(sent.statusCode).toBe(200);
    }
    expect(playtest.listFeedback()).toHaveLength(1);
    expect(playtest.feedbackForRun(runId)?.text).toBe("second, better thought");
  });
});

describe("crash reports", () => {
  const crash = (payload: Record<string, unknown>, ip = "10.0.0.9") =>
    app.inject({
      method: "POST",
      url: "/v1/crash",
      payload,
      remoteAddress: ip,
      headers: { "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)" },
    });

  it("stores the message, the stack and the browser", async () => {
    const response = await crash({
      message: "TypeError: cannot read properties of null",
      stack: "at climb (index.js:1:1)",
    });
    expect(response.statusCode).toBe(202);
    const [stored] = playtest.listCrashes();
    expect(stored?.message).toContain("TypeError");
    expect(stored?.stack).toContain("climb");
    expect(stored?.userAgent).toContain("iPhone");
  });

  it("caps the size of what it will take", async () => {
    expect((await crash({ message: "x".repeat(301) })).statusCode).toBe(400);
    expect((await crash({ message: "ok", stack: "y".repeat(2001) })).statusCode).toBe(400);
    expect((await crash({})).statusCode).toBe(400);
  });

  it("rate-limits one address", async () => {
    // A page that throws on every frame would otherwise write sixty rows a
    // second. The gap between two reports is counted as well as the hour's
    // total, so the burst is stopped before the count is.
    let accepted = 0;
    for (let i = 0; i < MAX_CRASHES_PER_HOUR + 5; i += 1) {
      const response = await crash({ message: `crash ${i}` }, "10.0.0.50");
      if (response.statusCode === 202) accepted += 1;
    }
    expect(accepted).toBeLessThan(MAX_CRASHES_PER_HOUR);
    expect(accepted).toBeGreaterThan(0);
  });

  it("does not exist on a server with nowhere to put one", async () => {
    // Better a refusal than a route that accepts a crash report and drops it.
    const bare = buildServer(h.service, { inviteCode: INVITE });
    try {
      const response = await bare.inject({
        method: "POST",
        url: "/v1/crash",
        payload: { message: "nowhere to go" },
      });
      expect(response.statusCode).toBe(404);
    } finally {
      await bare.close();
    }
  });
});

describe("the feedback page", () => {
  it("refuses without the admin code", async () => {
    const response = await app.inject({ method: "GET", url: "/admin" });
    expect(response.statusCode).toBe(401);
    // So a browser asks for it rather than showing a blank refusal.
    expect(response.headers["www-authenticate"]).toContain("Basic");
    expect(response.body).not.toContain("What people said");
  });

  it("refuses a wrong admin code, and the invite code", async () => {
    const wrong = await app.inject({
      method: "GET",
      url: "/admin",
      headers: { [ADMIN_HEADER]: "not-the-code" },
    });
    expect(wrong.statusCode).toBe(401);
    // The invite code is every player's. It is not the owner's key.
    const player = await app.inject({
      method: "GET",
      url: "/admin",
      headers: { [ADMIN_HEADER]: INVITE },
    });
    expect(player.statusCode).toBe(401);
  });

  it("shows the feedback with the admin code, by header or by browser prompt", async () => {
    playtest.addFeedback({
      runId: LOOSE_RUN,
      text: "the Tiny Witch is wonderful",
      ip: "::1",
      at: Date.now(),
    });
    const basic = `Basic ${Buffer.from(`:${ADMIN}`).toString("base64")}`;
    for (const headers of [{ [ADMIN_HEADER]: ADMIN }, { authorization: basic }]) {
      const response = await app.inject({ method: "GET", url: "/admin", headers });
      expect(response.statusCode).toBe(200);
      expect(response.headers["content-type"]).toContain("text/html");
      expect(response.body).toContain("the Tiny Witch is wonderful");
      expect(response.body).toContain("What people said");
      // Nothing about it should be cached or indexed.
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(response.headers["x-robots-tag"]).toContain("noindex");
    }
  });

  it("lists crash reports on the same page", async () => {
    playtest.addCrash({
      message: "RangeError: out of memory",
      stack: "at paint",
      userAgent: "Android Chrome",
      runId: "",
      ip: "::1",
      at: Date.now(),
    });
    const response = await app.inject({
      method: "GET",
      url: "/admin/feedback",
      headers: { [ADMIN_HEADER]: ADMIN },
    });
    expect(response.statusCode).toBe(200);
    expect(response.body).toContain("RangeError");
    expect(response.body).toContain("Android Chrome");
  });

  it("links a note to the climb it was written about", async () => {
    const run = await playOverHttp(app, h, { headers: withCode });
    const submitted = await app.inject({
      method: "POST",
      url: `/v1/runs/${run.runId}/submit`,
      payload: { tape: run.tape, nickname: "Watcher" },
      headers: withCode,
    });
    const runId = (submitted.json() as { runId: string }).runId;
    playtest.addFeedback({ runId, text: "watch this bit", ip: "::1", at: Date.now() });

    const response = await app.inject({
      method: "GET",
      url: "/admin",
      headers: { [ADMIN_HEADER]: ADMIN },
    });
    expect(response.body).toContain(`/play?watch=${runId}`);
    expect(response.body).toContain("Watcher");
  });

  it("escapes what it was sent", async () => {
    // Everything on this page was typed by somebody else.
    playtest.addFeedback({
      runId: LOOSE_RUN,
      text: `<script>alert("not today")</script>`,
      ip: "::1",
      at: Date.now(),
    });
    const response = await app.inject({
      method: "GET",
      url: "/admin",
      headers: { [ADMIN_HEADER]: ADMIN },
    });
    expect(response.body).not.toContain("<script>alert");
    expect(response.body).toContain("&lt;script&gt;");
  });

  it("does not exist without an admin code", async () => {
    const open = buildServer(h.service, { playtest });
    try {
      const response = await open.inject({ method: "GET", url: "/admin" });
      // Not an unprotected page: no page.
      expect(response.statusCode).toBe(404);
    } finally {
      await open.close();
    }
  });
});

describe("what a stored run now carries", () => {
  it("tags every run as a play-test run, and keeps the network log", async () => {
    const run = await playOverHttp(app, h, { headers: withCode });
    const latency = { requests: 9, medianMs: 120, worstMs: 480, framesWaited: 36, refusals: 0 };
    const submitted = await app.inject({
      method: "POST",
      url: `/v1/runs/${run.runId}/submit`,
      payload: { tape: run.tape, nickname: "Climber", latency },
      headers: withCode,
    });
    const runId = (submitted.json() as { runId: string }).runId;

    const stored = h.store.runById(runId);
    expect(stored?.playtest).toBe(true);
    expect(stored?.latency).toEqual(latency);
  });

  it("stores nothing for a client that reports no latency", async () => {
    const run = await playOverHttp(app, h, { headers: withCode });
    const submitted = await app.inject({
      method: "POST",
      url: `/v1/runs/${run.runId}/submit`,
      payload: { tape: run.tape, nickname: "Older" },
      headers: withCode,
    });
    const runId = (submitted.json() as { runId: string }).runId;
    expect(h.store.runById(runId)?.latency).toEqual({});
  });

  it("refuses a latency report that is not one", async () => {
    const run = await playOverHttp(app, h, { headers: withCode });
    const submitted = await app.inject({
      method: "POST",
      url: `/v1/runs/${run.runId}/submit`,
      payload: {
        tape: run.tape,
        nickname: "Liar",
        latency: { requests: -1, medianMs: 0, worstMs: 0, framesWaited: 0, refusals: 0 },
      },
      headers: withCode,
    });
    expect(submitted.statusCode).toBe(400);
  });
});
