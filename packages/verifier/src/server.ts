/**
 * HTTP surface (spec 6.1, replaced by amendment 4.1.6). Fastify, JSON schema
 * validation on every route, no authentication before wallets.
 *
 * The daily round routes are gone. A client opens a run, collects chunk keys as
 * it climbs, and submits against that run id.
 */
import { MAX_FRAMES, Mode } from "@cosmic-jump/core";
import { addSecurityHeaders, RateLimit } from "./security.js";
import {
  CHARACTER_ID_PATTERN,
  CRASH_MESSAGE_MAX_CHARS,
  CRASH_STACK_MAX_CHARS,
  DAY_PATTERN,
  FEEDBACK_MAX_CHARS,
  MAX_TAPE_CHARS,
  MONTH_PATTERN,
  NICKNAME_PATTERN,
  PLAYER_TOKEN_PATTERN,
  type RunLatency,
  SESSION_HEADER,
  SUI_ADDRESS_PATTERN,
  WALLET_NONCE_PATTERN,
  WALLET_SIGNATURE_MAX_CHARS,
  type WalletLinkRequest,
  YETI_BOARD_WINDOWS,
  isYetiBoardWindow,
} from "@cosmic-jump/shared";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import { registerAdminRoutes } from "./admin.js";
import { setting } from "./config.js";
import { type ClimbOfRequest, InviteGate, registerInviteRoutes } from "./invite.js";
import type { PlaytestStore } from "./playtest.js";
import type { Service } from "./service.js";
import { serveClient, type YetiPage } from "./static.js";
import type { Wallets } from "./wallet.js";

/**
 * What the server serves besides the API (Phase 3H). Absent in a unit test and
 * in a dev run, where the client comes from Vite on its own port.
 */
export interface ServerOptions {
  /** The built client, served from this same origin (decision A). */
  readonly clientDir?: string | null;
  /** The browser suite's test-helper bundle. Never set in production. */
  readonly testModules?: string | null;
  /**
   * The shared invite code (decision D). Empty or absent means no gate, which
   * is a dev run and every unit test; production refuses to start without one.
   */
  readonly inviteCode?: string | null;
  /**
   * The admin code for the feedback page (decision F). Without it there is no
   * page, not an unprotected one.
   */
  readonly adminCode?: string | null;
  /**
   * Where feedback and crash reports go (decisions F and G). Without it those
   * routes do not exist: a server with nowhere to put a crash report should
   * refuse it rather than accept it and drop it.
   */
  readonly playtest?: PlaytestStore | null;
  /**
   * Wallet linking (amendment 7.1). Absent means the three wallet routes do
   * not exist, which is a server built before Phase 4 and every test that does
   * not care. A client asking an older server gets a 404 and shows no button,
   * which is the same shape `/v1/invite/check` already relies on.
   */
  readonly wallets?: Wallets | null;
  /**
   * The built admin replay viewer (amendment 8.6.5), at a path **outside**
   * the directory the static handler serves.
   *
   * Absent means the viewer's page says it has not been built, which is a
   * development server nobody has run `pnpm build:admin` on. It is never
   * served without the admin code, and the admin code is what makes the page
   * that names it exist at all.
   */
  readonly adminBundle?: string | null;
  /**
   * What the server writes into the Yeti pages as it serves them (Y3,
   * §8.9.5 and §8.9.8): the network, the notice line and, after the reveal,
   * the badges. Absent serves them from disk as they are.
   */
  readonly yetiPage?: ((html: string, page: YetiPage) => string) | null;
}

const RUN_ID = { type: "string", minLength: 1, maxLength: 64 } as const;
/**
 * A climb id on the wire (amendment 5): a small integer, validated as a
 * known climb by the service rather than here, so adding a climb is one row in
 * core and not also an edit to every route's schema.
 */
const MODE = { type: "integer", minimum: 0, maximum: 255 } as const;
const PLAYER_QUERY = {
  type: "object",
  properties: {
    player: { type: "string", pattern: PLAYER_TOKEN_PATTERN },
    // Which climb's board. Absent is the classic climb's, so an older
    // client reading the boards still reads the board it always did.
    mode: MODE,
  },
} as const;

export const buildServer = (service: Service, options: ServerOptions = {}): FastifyInstance => {
  const app = Fastify({
    logger: { level: setting(process.env, "LOG_LEVEL") ?? "info" },
    // Fly terminates TLS and forwards the caller's address in
    // `X-Forwarded-For`. Without this every request looks like it came from
    // the proxy, and one IP's rate limit would be everyone's.
    //
    // **One hop, not `true`** (Y3, the wallet-safety review's finding 7).
    // `true` believes the left-most address, which the caller writes
    // themselves; Fly appends the address it actually saw, so the last entry
    // is the one to trust. The domain's DNS is not proxied by Cloudflare
    // (PLAYTEST.md §13), so Fly's proxy is the only hop.
    trustProxy: (_address: string, hop: number) => hop < 1,
  });
  addSecurityHeaders(app);

  /**
   * Per-address limits on the routes that cost something to answer (Y3, the
   * wallet-safety review's finding 6): a challenge writes a row, a sign-in
   * checks a signature, a note reads the chain and signs. Generous for a
   * person - nobody signs in thirty times a minute - and a wall for a loop.
   */
  const limit = (max: number, windowMs: number) => {
    const counted = new RateLimit(max, windowMs);
    return async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
      if (!counted.take(request.ip)) await reply.code(429).send({ error: "RATE_LIMITED" });
    };
  };
  const MINUTE = 60_000;
  const challengeLimit = limit(30, MINUTE);
  const signInLimit = limit(30, MINUTE);
  const noteLimit = limit(20, MINUTE);
  const refreshLimit = limit(20, MINUTE);

  /**
   * Liveness, for the host's health check (Phase 3H, milestone 1).
   *
   * It touches the database, because a process that is listening but cannot
   * read its own storage is not healthy and that is precisely the failure a
   * mounted volume can produce. Nothing about the column is in the answer.
   */
  app.get("/healthz", async (_request, reply) => {
    try {
      service.ready();
    } catch {
      return reply.code(503).send({ ok: false });
    }
    return { ok: true };
  });

  /** So anyone can check a signature over a record (amendment 4.8.2). */
  app.get("/v1/verifier/key", async () => ({
    algorithm: "ed25519",
    publicKey: service.publicKeyHex,
  }));

  /**
   * The invite code (Phase 3H, decision D; amendment 6, decision E).
   *
   * The gate goes on every route that is part of playing: opening a run,
   * collecting chunks, submitting, watching a climb back and reading a
   * leaderboard. Four routes are deliberately outside it - the health check,
   * which the host calls; `/v1/invite/check`, which is how a client learns it
   * needs a code; the public signing key and a run's signed record, which
   * amendment 4.8.2 publishes on purpose and which say nothing about the
   * column; and the crash report, for the reason given at that route.
   *
   * **Each guarded route now says which climb it is acting on**, because an
   * open climb needs no code (`OPEN_CLIMBS`). The resolvers are the four
   * lines below and they are the whole of it: a climb named in a body, a
   * climb named in a query, and a climb read off the run a path names. A
   * route that cannot tell hands back null and is gated as it always was.
   */
  const gate = new InviteGate(options.inviteCode);
  registerInviteRoutes(app, gate);

  /**
   * The Yeti session token a request carries, or "" (amendment 8.1.1).
   *
   * A header, like the invite code, and for the same two reasons: a query
   * parameter is written into every server log and into the browser's own
   * history, and a cookie would be a session to keep and something that
   * follows a link out of the game.
   */
  const sessionToken = (request: FastifyRequest): string => {
    const raw = request.headers[SESSION_HEADER];
    const value = Array.isArray(raw) ? raw[0] : raw;
    return typeof value === "string" ? value.trim() : "";
  };

  /**
   * The wallet a request is signed in as, or `undefined` when this server
   * cannot tell because it has no wallet routes (amendment 8.1.3).
   *
   * The distinction is the one `OpenInput.walletAddress` documents: `""` is
   * "looked, nobody is signed in", which refuses a Yeti climb, and
   * `undefined` is "cannot check", which is a development server and every
   * unit test that does not care - a server that cannot sign anybody in must
   * not refuse everybody.
   */
  const walletOf = (request: FastifyRequest): string | undefined => {
    if (!options.wallets) return undefined;
    return options.wallets.resolve(sessionToken(request)) ?? "";
  };

  /**
   * Wallets (amendment 7.1). Three routes, and they exist only when the server
   * was built with a `Wallets` (Phase 4A milestone 2).
   *
   * **They sign nothing, submit nothing and spend nothing.** The wallet signs
   * a personal message; the server checks it. No transaction is built, the
   * address needs no balance, and the server's own Sui key is not loaded.
   *
   * **They are outside the invite gate**, with `/v1/crash` and
   * `/v1/invite/check`, and the reason is that the gate asks *which climb*
   * (amendment 6, decision E) and a wallet belongs to no climb. Gating on the
   * first climb would refuse Yeti Jump's players, who need no code; gating on
   * a climb named in the body would mean pretending a wallet has one. Nothing
   * here reveals anything about a column, and a challenge row is swept an hour
   * after it dies.
   *
   * **Every verdict is a 200**, as `open`'s are: a refused signature is an
   * answer the player is shown, not a transport failure.
   */
  if (options.wallets) {
    const wallets = options.wallets;
    const PLAYER = { type: "string", pattern: PLAYER_TOKEN_PATTERN } as const;
    const ADDRESS = { type: "string", pattern: SUI_ADDRESS_PATTERN } as const;

    /** What this player has linked. Null address when none, which is not an error. */
    app.get(
      "/v1/wallet/link",
      {
        schema: {
          querystring: {
            type: "object",
            required: ["player"],
            properties: { player: PLAYER },
          },
        },
      },
      async (request) => {
        const { player } = request.query as { player: string };
        return wallets.state(player);
      },
    );

    /**
     * A challenge to sign. The address is in it, so the signature that comes
     * back is good for this address and this player and no other.
     */
    app.post(
      "/v1/wallet/challenge",
      {
        preHandler: challengeLimit,
        schema: {
          body: {
            type: "object",
            additionalProperties: false,
            // The token is optional: a player who has not climbed yet does
            // not have one, and the answer carries the one they should keep.
            required: ["address"],
            // What the signature will be for (Y3, finding 5). Absent is a
            // link, which is what every Cosmic Jump client sends.
            properties: {
              playerToken: PLAYER,
              address: ADDRESS,
              purpose: { type: "string", enum: ["link", "session"] },
            },
          },
        },
      },
      async (request) => {
        const body = request.body as {
          playerToken?: string;
          address: string;
          purpose?: "link" | "session";
        };
        return wallets.challenge(body.playerToken ?? null, body.address, body.purpose ?? "link");
      },
    );

    /** The signature, checked. */
    app.post(
      "/v1/wallet/link",
      {
        preHandler: signInLimit,
        schema: {
          body: {
            type: "object",
            additionalProperties: false,
            required: ["playerToken", "address", "signature", "nonce"],
            properties: {
              playerToken: PLAYER,
              address: ADDRESS,
              signature: { type: "string", minLength: 1, maxLength: WALLET_SIGNATURE_MAX_CHARS },
              nonce: { type: "string", pattern: WALLET_NONCE_PATTERN },
            },
          },
        },
      },
      async (request) => {
        const body = request.body as { playerToken: string } & WalletLinkRequest;
        return await wallets.link(body.playerToken, {
          address: body.address,
          signature: body.signature,
          nonce: body.nonce,
        });
      },
    );

    /* ------------------------------- Yeti sessions (amendment 8.1) */

    /**
     * Sign in: the same signature check, answered with a **session**
     * (amendment 8.1.2).
     *
     * A session is what carries one signature forward so that a player is not
     * asked to sign before every climb. It writes no `wallet_links` row and
     * has no `ADDRESS_TAKEN`: a wallet may hold as many sessions as it has
     * devices, which is what makes signing in on a laptop work when the phone
     * is already signed in (§8.1.4).
     *
     * Still no transaction, still no gas, still nothing submitted anywhere.
     */
    app.post(
      "/v1/wallet/session",
      {
        preHandler: signInLimit,
        schema: {
          body: {
            type: "object",
            additionalProperties: false,
            required: ["playerToken", "address", "signature", "nonce"],
            properties: {
              playerToken: PLAYER,
              address: ADDRESS,
              signature: { type: "string", minLength: 1, maxLength: WALLET_SIGNATURE_MAX_CHARS },
              nonce: { type: "string", pattern: WALLET_NONCE_PATTERN },
            },
          },
        },
      },
      async (request) => {
        const body = request.body as { playerToken: string } & WalletLinkRequest;
        return await wallets.session(body.playerToken, {
          address: body.address,
          signature: body.signature,
          nonce: body.nonce,
        });
      },
    );

    /**
     * Whether a stored token is still signed in, and until when.
     *
     * The token is in the **header**, never the query, for the reason the
     * invite code is (§8.1.1): a query parameter is written into every server
     * log and into the browser's own history. Reading it slides the session's
     * expiry forward, which is what makes thirty days "from last use".
     */
    app.get("/v1/wallet/session", async (request) =>
      wallets.sessionState(sessionToken(request)),
    );

    /**
     * Sign out, this device only. Every run stays exactly where it is: a Yeti
     * run belongs to the address, never to the session (§8.1.4).
     */
    app.post("/v1/wallet/session/end", async (request) =>
      wallets.endSession(sessionToken(request)),
    );

    /** Disconnect. Keeps every run, every rank and every point (§7.1.4). */
    app.post(
      "/v1/wallet/unlink",
      {
        schema: {
          body: {
            type: "object",
            additionalProperties: false,
            required: ["playerToken"],
            properties: { playerToken: PLAYER },
          },
        },
      },
      async (request) => {
        const body = request.body as { playerToken: string };
        return wallets.unlink(body.playerToken);
      },
    );
  }

  /** The climb a body names, for `open`. Absent is the first climb. */
  const climbInBody: ClimbOfRequest = (request) =>
    (request.body as { mode?: number } | undefined)?.mode ?? Mode.CLASSIC;
  /**
   * The climb a query names, for the two boards. Read before the schema has
   * coerced it, so it is a string here and `Number` is what reads it; a query
   * that is not a whole number is null, and null is gated.
   */
  const climbInQuery: ClimbOfRequest = (request) => {
    const raw = (request.query as { mode?: unknown } | undefined)?.mode;
    if (raw === undefined) return Mode.CLASSIC;
    const climb = Number(raw);
    return Number.isInteger(climb) ? climb : null;
  };
  /** The climb of the run a path names, for chunks, submissions and replays. */
  const climbOfRun = (key: "runId" | "id"): ClimbOfRequest => {
    return (request) => {
      const id = (request.params as Record<string, unknown> | undefined)?.[key];
      return typeof id === "string" ? service.climbOf(id) : null;
    };
  };

  /**
   * `open` is the one route whose climb is in the **body**, so its guard runs
   * as a `preHandler` rather than an `onRequest`: the body has to be parsed
   * before the question can be asked. The trade the original hook was making
   * - refuse before reading a 64 KB tape - does not apply here, because this
   * body is a token and a number and nothing else.
   */
  const openGuard = gate.guarding(climbInBody);

  app.post(
    "/v1/runs/open",
    {
      preHandler: openGuard,
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          properties: {
            playerToken: { type: "string", pattern: PLAYER_TOKEN_PATTERN },
            // The climb (amendment 5). Optional, so a client built before it
            // still opens the classic climb.
            mode: MODE,
          },
        },
      },
    },
    async (request, reply) => {
      const body = (request.body ?? {}) as { playerToken?: string; mode?: number };
      const wallet = walletOf(request);
      const opened = await service.open({
        ip: request.ip,
        ...(body.playerToken === undefined ? {} : { playerToken: body.playerToken }),
        ...(body.mode === undefined ? {} : { mode: body.mode }),
        ...(wallet === undefined ? {} : { walletAddress: wallet }),
      });
      // A climb that does not exist is the client's mistake, not a limit.
      if (!opened.ok && opened.rejection === "MODE_MISMATCH") {
        return reply.code(400).send({ rejection: opened.rejection });
      }
      /**
       * The climb needs a signed-in wallet and this request has none, or has
       * one that has expired (amendment 8.1.3).
       *
       * **403**, and the choice of code is load-bearing rather than
       * pedantic. A 401 would be the obvious reading - a missing or stale
       * credential - but **401 already means something else to this client**:
       * every request carries the invite code, and the client turns any 401
       * into "the owner has changed the code, ask for it again" (`api.ts`).
       * A wallet-less Yeti climb answered with a 401 would show a Yeti
       * player an invite-code screen for a climb that needs no code.
       *
       * So: 403, "understood, and refused because this climb needs a
       * wallet". The client clears any stored session token and offers
       * Connect. The player is asked **before** the climb starts, and no
       * later request in a climb can produce this (amendment 8.1.3).
       */
      if (!opened.ok && opened.rejection === "WALLET_REQUIRED") {
        return reply.code(403).send({ rejection: opened.rejection });
      }
      // Rate limiting is a transport-level condition; every other verdict is
      // an application-level answer and comes back as 200.
      if (!opened.ok) return reply.code(429).send({ rejection: opened.rejection });
      return opened.run;
    },
  );

  /**
   * A chunk's keys, bounded by the tape so far (amendment 4.1.6 v1.2).
   *
   * **A POST, and it was a GET.** The request now carries the tape, which is
   * the only statement about the player's height the server can trust, and a
   * tape is far too long to put in a URL: `MAX_TAPE_CHARS` is 64 KB where a
   * safe URL is two. The route is not cacheable any more either, which is
   * honest - the answer depends on the climb, not only on the index.
   *
   * The GET is **gone rather than deprecated**. Leaving it would leave the
   * hole this closes wide open, and the only caller is this project's own
   * client.
   */
  app.post(
    "/v1/runs/:runId/chunks/:index",
    {
      onRequest: gate.guarding(climbOfRun("runId")),
      schema: {
        params: {
          type: "object",
          required: ["runId", "index"],
          properties: { runId: RUN_ID, index: { type: "string", pattern: "^[0-9]{1,7}$" } },
        },
        body: {
          type: "object",
          additionalProperties: false,
          // Optional, and an absent tape is read as an empty one: that puts
          // the player on row 0, which entitles them to exactly the chunks
          // `open` already handed over and to nothing else.
          properties: { tape: { type: "string", maxLength: MAX_TAPE_CHARS } },
        },
      },
    },
    async (request, reply) => {
      const { runId, index } = request.params as { runId: string; index: string };
      const body = (request.body ?? {}) as { tape?: string };
      const chunk = await service.chunk(runId, Number(index), body.tape);
      // 404 covers "no such run", "past the summit" AND "beyond what your
      // tape entitles you to", deliberately: a client that could tell them
      // apart could binary-search for the summit, which is the leak this
      // route exists to close.
      if (chunk === null) return reply.code(404).send({ error: "NO_SUCH_CHUNK" });
      return chunk;
    },
  );

  app.post(
    "/v1/runs/:runId/submit",
    {
      onRequest: gate.guarding(climbOfRun("runId")),
      schema: {
        params: { type: "object", required: ["runId"], properties: { runId: RUN_ID } },
        body: {
          type: "object",
          required: ["tape", "nickname"],
          additionalProperties: false,
          properties: {
            tape: { type: "string", minLength: 1, maxLength: MAX_TAPE_CHARS },
            nickname: { type: "string", pattern: NICKNAME_PATTERN },
            // Optional, so an older client still submits (amendment 4.7.2).
            characterId: { type: "string", pattern: CHARACTER_ID_PATTERN },
            /**
             * The climb's network log (Phase 3H, decision J). Optional, and
             * every field bounded: it is stored for tuning and read by
             * nobody at run time, so the only thing the schema has to do is
             * keep a client from writing a novel into the column.
             */
            latency: {
              type: "object",
              additionalProperties: false,
              required: ["requests", "medianMs", "worstMs", "framesWaited", "refusals"],
              properties: {
                requests: { type: "integer", minimum: 0, maximum: 100_000 },
                medianMs: { type: "integer", minimum: 0, maximum: 600_000 },
                worstMs: { type: "integer", minimum: 0, maximum: 600_000 },
                framesWaited: { type: "integer", minimum: 0, maximum: 10_000_000 },
                refusals: { type: "integer", minimum: 0, maximum: 100_000 },
              },
            },
          },
        },
      },
    },
    async (request, reply) => {
      const { runId } = request.params as { runId: string };
      const body = request.body as {
        tape: string;
        nickname: string;
        characterId?: string;
        latency?: RunLatency;
      };
      const verdict = await service.submit({
        runId,
        tape: body.tape,
        nickname: body.nickname,
        ...(body.characterId === undefined ? {} : { characterId: body.characterId }),
        ...(body.latency === undefined ? {} : { latency: body.latency }),
        ip: request.ip,
      });
      if (verdict.rejection === "RATE_LIMITED") return reply.code(429).send(verdict);
      return verdict;
    },
  );

  app.get(
    "/v1/runs/:id/tape",
    {
      onRequest: gate.guarding(climbOfRun("id")),
      schema: { params: { type: "object", required: ["id"], properties: { id: RUN_ID } } },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const record = service.tapeFor(id);
      if (!record) return reply.code(404).send({ error: "UNKNOWN_RUN" });
      return {
        id: record.id,
        // The run it was played on, so a watcher can fetch the same column
        // and replay it rather than merely decode it (amendment 4.8.3).
        openRunId: record.openRunId,
        day: record.day,
        nickname: record.nickname,
        metres: record.metres,
        frames: record.frames,
        maxFrames: MAX_FRAMES,
        tape: record.tape,
        // The costume, so a replay wears what the climber wore. Empty for a
        // run recorded before v1.2, which falls back to the faction in the
        // tape (amendment 4.7.2).
        characterId: record.characterId,
      };
    },
  );

  app.get(
    "/v1/runs/:id/record",
    { schema: { params: { type: "object", required: ["id"], properties: { id: RUN_ID } } } },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const signed = service.recordFor(id);
      if (!signed) return reply.code(404).send({ error: "UNKNOWN_RUN" });
      return { ...signed, algorithm: "ed25519", publicKey: service.publicKeyHex };
    },
  );

  app.get(
    "/v1/leaderboard/daily/:day",
    {
      onRequest: gate.guarding(climbInQuery),
      schema: {
        params: {
          type: "object",
          required: ["day"],
          properties: { day: { type: "string", pattern: DAY_PATTERN } },
        },
        querystring: PLAYER_QUERY,
      },
    },
    async (request, reply) => {
      const { day } = request.params as { day: string };
      const { player, mode } = request.query as { player?: string; mode?: number };
      const board = service.dailyBoard(day, player ?? "", mode ?? 0);
      if (!board) return reply.code(404).send({ error: "UNKNOWN_DAY" });
      return board;
    },
  );

  /**
   * The newest verified climbs of one climb (the desktop panels brief, item 3).
   *
   * **Read-only, and behind the same gate as the board it sits under**: the
   * same `climbInQuery` guard, so Cosmic Jump's highlights need the invite code
   * and Yeti Jump's do not, exactly as their boards do. Nothing here writes and
   * nothing here is a verdict.
   *
   * It exists because no board answers "has anyone played lately": a board is
   * sorted by height and capped, so a climb from five minutes ago that did not
   * reach the top is not on one at all.
   */
  app.get(
    "/v1/highlights",
    {
      onRequest: gate.guarding(climbInQuery),
      schema: { querystring: { type: "object", properties: { mode: MODE } } },
    },
    async (request, reply) => {
      const { mode } = request.query as { mode?: number };
      const feed = await service.highlights(mode ?? Mode.CLASSIC);
      if (!feed) return reply.code(404).send({ error: "UNKNOWN_CLIMB" });
      return feed;
    },
  );

  app.get(
    "/v1/leaderboard/monthly/:month",
    {
      onRequest: gate.guarding(climbInQuery),
      schema: {
        params: {
          type: "object",
          required: ["month"],
          properties: { month: { type: "string", pattern: MONTH_PATTERN } },
        },
        querystring: PLAYER_QUERY,
      },
    },
    async (request, reply) => {
      const { month } = request.params as { month: string };
      const { player, mode } = request.query as { player?: string; mode?: number };
      const board = service.monthlyBoard(month, player ?? "", mode ?? 0);
      if (!board) return reply.code(404).send({ error: "UNKNOWN_MONTH" });
      return board;
    },
  );

  /* --------------------------------- the Yeti boards (amendment 8.2.2) */

  /**
   * One of Yeti Jump's three height boards, one entry per wallet.
   *
   * **Public, and outside the invite gate**, which is not a new exception:
   * Yeti Jump is in `OPEN_CLIMBS`, so its boards have needed no code since
   * amendment 6, and this is the same board asked for in a shape the landing
   * page can read. A visitor with no wallet sees all of it (§8.1.5), which is
   * the point of a hackathon page.
   *
   * The session, where there is one, only decides which row comes back as
   * `best`. Nothing on this route can be refused for want of one.
   */
  app.get(
    "/v1/yeti/leaderboard",
    {
      schema: {
        querystring: {
          type: "object",
          properties: {
            window: { type: "string", enum: [...YETI_BOARD_WINDOWS] },
          },
        },
      },
    },
    async (request) => {
      const { window } = request.query as { window?: string };
      const which = isYetiBoardWindow(window) ? window : "all";
      return await service.yetiBoard(which, Date.now(), walletOf(request) ?? "");
    },
  );

  /* ------------------------------ the public profile (amendment 8.5) */

  /**
   * One wallet's public profile.
   *
   * **Public, outside the gate, and read-only**: anyone can open it with no
   * wallet, no session and no code, because a judge following a name off the
   * board must land somewhere that needs nothing of them. There is nothing
   * here to protect - no route on this page writes anything.
   *
   * An address that has never played is answered with a profile, not a 404:
   * the address is real, the wallet simply has not climbed. An address that
   * is not an address at all is a 400 from the schema, which is a different
   * thing and is said differently.
   *
   * **This route is where the secret badge is decided** (§8.7.1): for a wallet
   * that has not summited the Summit slot is absent from the answer entirely.
   */
  app.get(
    "/v1/yeti/profile/:address",
    {
      schema: {
        params: {
          type: "object",
          required: ["address"],
          properties: { address: { type: "string", pattern: SUI_ADDRESS_PATTERN } },
        },
      },
    },
    async (request) => {
      const { address } = request.params as { address: string };
      /**
       * The session is read, and **nothing is refused for want of one**: it
       * decides only whether this reader is the wallet the page is about,
       * which is what the Summit slot waits for until Y2's mint makes it
       * public (the owner's answer to open question 10).
       */
      return await service.yetiProfile(address, walletOf(request) ?? "");
    },
  );

  /**
   * One badge's picture, at the opaque address its own payload gave out
   * (§8.7.1).
   *
   * The art is **not in the public build**: there is no `/badges/` folder to
   * walk and no file name to guess. The address is derived from the server's
   * secret, and the only way to learn one is to be handed it inside an answer
   * that had already revealed the badge. That is a secret until it is shared,
   * which §8.7.2 says plainly and nobody should plan as though it were more.
   *
   * An unknown address is a 404 that says nothing about how many there are.
   */
  app.get(
    "/v1/yeti/badge/:token",
    {
      schema: {
        params: {
          type: "object",
          required: ["token"],
          properties: { token: { type: "string", pattern: "^[0-9a-f]{32}$" } },
        },
      },
    },
    async (request, reply) => {
      const { token } = request.params as { token: string };
      const art = service.badgeArt(token);
      if (art === null) return reply.code(404).send({ error: "NOT_FOUND" });
      return reply
        .type(art.type)
        // A day: the picture behind an address that never changes while the
        // secret does not.
        .header("cache-control", "public, max-age=86400")
        .header("x-content-type-options", "nosniff")
        .send(art.body);
    },
  );

  /* ------------------------------- minting a badge (amendment 8 §8.8.10) */

  /**
   * The eligibility note, and the transaction it belongs to.
   *
   * **It needs the wallet's own session**, because the note names an address
   * and a note for an address the caller does not hold would be a note the
   * contract refuses anyway. A caller with no session is told the same thing
   * a caller who does not qualify is told, which is nothing useful.
   *
   * **The answer is the whole call, described in data** (§8.8.10): a target
   * and a list of typed arguments. The client turns it into one `moveCall`
   * and knows nothing about the contract - not a package id, not a module
   * name, not a function name, not an argument order - which is what keeps
   * the secret badge out of the bundle and makes the two badges identical
   * code on the client side.
   *
   * **A refusal says one thing and never a reason** (§8.6.1).
   */
  app.post(
    "/v1/yeti/badges/note",
    {
      preHandler: noteLimit,
      schema: {
        body: {
          type: "object",
          required: ["slot"],
          additionalProperties: false,
          properties: { slot: { type: "string", enum: ["climber", "summit"] } },
        },
      },
    },
    async (request, reply) => {
      const address = walletOf(request) ?? "";
      if (address === "") {
        // Not a 401: the client already treats a 401 as "the invite code is
        // wrong" (Y1's decision G), and this is not that. A refusal here is
        // the same refusal a wallet that does not qualify gets.
        return reply.send({ ok: false, reason: "PENDING" });
      }
      const { slot } = request.body as { slot: "climber" | "summit" };
      return await service.yetiMintNote(address, slot);
    },
  );

  /**
   * Re-reads the chain for one wallet, after it has minted.
   *
   * **It needs that wallet's own session**, which is the whole point: a
   * forced read skips the cache, and a stranger able to force one could make
   * this server hammer a public node on demand.
   */
  app.post("/v1/yeti/badges/refresh", { preHandler: refreshLimit }, async (request, reply) => {
    const address = walletOf(request) ?? "";
    if (address === "") return reply.code(403).send({ error: "WALLET_REQUIRED" });
    return await service.yetiProfile(address, address, { fresh: true });
  });

  /* ----------------------------------------- the play-test (Phase 3H, F, G) */

  const playtest = options.playtest ?? null;
  if (playtest !== null) {
    /**
     * Feedback on a run (decision F).
     *
     * Against a run rather than free-standing: the owner reads "this is what
     * they said about *that* climb", and the page links to the climb itself.
     * An unknown run is a 404 rather than a stored orphan.
     */
    app.post(
      "/v1/runs/:id/feedback",
      {
        onRequest: gate.guarding(climbOfRun("id")),
        schema: {
          params: { type: "object", required: ["id"], properties: { id: RUN_ID } },
          body: {
            type: "object",
            required: ["text"],
            additionalProperties: false,
            properties: {
              text: { type: "string", minLength: 1, maxLength: FEEDBACK_MAX_CHARS },
            },
          },
        },
      },
      async (request, reply) => {
        const { id } = request.params as { id: string };
        const { text } = request.body as { text: string };
        if (service.tapeFor(id) === null) return reply.code(404).send({ error: "UNKNOWN_RUN" });
        const trimmed = text.trim();
        if (trimmed === "") return reply.code(400).send({ error: "EMPTY_FEEDBACK" });
        playtest.addFeedback({ runId: id, text: trimmed, ip: request.ip, at: Date.now() });
        return { stored: true };
      },
    );

    /**
     * A crash report (decision G).
     *
     * **Outside the invite gate**, deliberately. The report that matters most
     * is the one from a device that broke before it got anywhere, and a game
     * that crashed while asking for the code would have nothing to send. The
     * protection is instead the shape of what it accepts: three bounded
     * fields, a rate limit per address and nothing echoed back.
     */
    app.post(
      "/v1/crash",
      {
        schema: {
          body: {
            type: "object",
            required: ["message"],
            additionalProperties: false,
            properties: {
              message: { type: "string", minLength: 1, maxLength: CRASH_MESSAGE_MAX_CHARS },
              stack: { type: "string", maxLength: CRASH_STACK_MAX_CHARS },
              runId: RUN_ID,
            },
          },
        },
      },
      async (request, reply) => {
        const body = request.body as { message: string; stack?: string; runId?: string };
        const at = Date.now();
        if (!playtest.crashAllowed(request.ip, at)) {
          return reply.code(429).send({ error: "RATE_LIMITED" });
        }
        const agent = request.headers["user-agent"];
        playtest.addCrash({
          message: body.message,
          stack: body.stack ?? "",
          userAgent: typeof agent === "string" ? agent : "",
          runId: body.runId ?? "",
          ip: request.ip,
          at,
        });
        // Nothing useful to say back. The game has already shown the player
        // its own apology; this route exists so the owner finds out.
        return reply.code(202).send({ stored: true });
      },
    );

    /**
     * The admin page, and with it the Yeti runs section and the replay viewer
     * (amendment 8.6.4, 8.6.5). Both are behind the same code the feedback
     * page already uses, and neither is linked from anywhere a player can
     * reach.
     */
    registerAdminRoutes(app, playtest, options.adminCode, {
      service,
      adminBundle: options.adminBundle ?? null,
    });
  }

  /**
   * The built client, last of all (Phase 3H, decision A).
   *
   * After every API route, so a path the API owns is answered by the API and
   * never looked for on disk - and so adding a route later cannot be shadowed
   * by a file that happens to share its name.
   */
  if (options.clientDir) {
    serveClient(app, {
      root: options.clientDir,
      testModules: options.testModules ?? undefined,
      yetiPage: options.yetiPage ?? undefined,
    });
  }

  return app;
};
