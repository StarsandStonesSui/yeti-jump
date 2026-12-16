/**
 * The invite code (Phase 3H, decision D; amendment 6, decision E).
 *
 * One shared code for the play-test, set as a host secret and read from the
 * environment. The game asks for it once per device and remembers it; the
 * server refuses to open a run, hand over a chunk, accept a submission or
 * show a leaderboard without it.
 *
 * It is not authentication and does not pretend to be. There are no accounts
 * yet (amendment 4.1.11), the code is shared by everyone the owner sends it
 * to, and anyone who has it can pass it on. What it does is keep the
 * play-test private from anyone who has not been given the address *and* the
 * code, which is what the owner asked for.
 *
 * **With no code configured the gate does not exist.** A dev run and every
 * unit test are unguarded, which is why nothing in the existing suite had to
 * change; production refuses to start without one (`config.ts`), so there the
 * gate is always on.
 *
 * ### The gate is per climb (amendment 6, decision E)
 *
 * It used to be one switch for the whole server. It is now asked **of a
 * climb**, because that is the shape the question actually has: Yeti Jump is
 * a hackathon section anybody may play, and the rest of the play-test is
 * still private. Every guarded route can say which climb it is acting on -
 * from the body, from the query, or from the run named in its path - and
 * `OPEN_CLIMBS` is the one list that decides.
 *
 * **A climb that is not named, or cannot be found, is gated.** An unknown
 * run id, a malformed query, a route that cannot tell: all of them fall back
 * to asking for the code, because the failure that costs nothing is the one
 * that asks a hackathon visitor for a code they can get, and the failure that
 * costs something is the one that hands a private column to a stranger.
 */
import { timingSafeEqual } from "node:crypto";
import { Mode } from "@cosmic-jump/core";
import { INVITE_HEADER, LEGACY_INVITE_HEADER, type InviteCheckResponse } from "@cosmic-jump/shared";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

/**
 * The climbs anybody may play, with no code (amendment 6, decision E).
 *
 * **Yeti Jump, and nothing else.** It is a collaboration built to be shown to
 * people who have never heard of this play-test - judges, the CLAY community,
 * anyone handed the link - and a code in front of it defeats the point. The
 * first climb and the Cinder Dominion stay private, which is what the invite
 * gate was built for.
 *
 * It is a list in the code rather than a setting in the environment on
 * purpose: which parts of the game are public is a decision worth reading in
 * a diff and worth a test, and it is one line to change. Nothing derives it
 * from `isGuestMode` - a guest climb is not automatically a public one, and
 * the next collaboration may well want the gate.
 *
 * **What being open does not open.** A public climb still hands its column
 * out chunk by chunk as the climber earns it (amendment 4.1.6), still refuses
 * a tape that over-reaches, still rate-limits opens and submissions per
 * address, and still carries none of the band table into the client. Nothing
 * about the private climbs is reachable through it: their boards, their runs
 * and their columns are all asked for by climb, and this list does not
 * contain them.
 */
export const OPEN_CLIMBS: readonly number[] = [Mode.YETI];

/** Whether a climb may be played with no invite code. */
export const isOpenClimb = (climb: number | null | undefined): boolean =>
  climb !== null && climb !== undefined && OPEN_CLIMBS.includes(climb);

/**
 * Which climb a request is acting on, or null when it cannot be told.
 *
 * Each guarded route supplies one of these. Returning null is always safe: it
 * means "ask for the code".
 */
export type ClimbOfRequest = (request: FastifyRequest) => number | null;

/**
 * Constant-time comparison, after making the two the same length.
 *
 * `timingSafeEqual` throws on a length mismatch, and a plain `!==` would leak
 * how much of a guess was right. Hashing both sides to a fixed width is the
 * usual way out; this one pads instead, which leaks the code's **length** and
 * nothing else - and the length of a code the owner hands out in a message is
 * not the secret.
 */
export const sameCode = (given: string, wanted: string): boolean => {
  // Bytes, not characters: padding by character count would truncate a
  // multi-byte code mid-sequence, and two different codes sharing a prefix
  // could then pad to the same bytes.
  const a = Buffer.from(given, "utf8");
  const b = Buffer.from(wanted, "utf8");
  const width = Math.max(a.byteLength, b.byteLength, 1);
  const padded = Buffer.alloc(width);
  const against = Buffer.alloc(width);
  a.copy(padded);
  b.copy(against);
  return timingSafeEqual(padded, against) && a.byteLength === b.byteLength;
};

export class InviteGate {
  /** Empty means no gate at all. */
  private readonly code: string;

  constructor(code: string | null | undefined) {
    this.code = (code ?? "").trim();
  }

  get required(): boolean {
    return this.code !== "";
  }

  /**
   * Whether a request carries the code. True for every request when unset.
   *
   * Either header name is accepted (the rename to Cosmic Jump): the current
   * one wins, and a cached pre-rename client still sending
   * `x-sui-jump-invite` is answered rather than sent back to the code screen
   * for a code it already has.
   */
  accepts(request: FastifyRequest): boolean {
    if (!this.required) return true;
    const header = request.headers[INVITE_HEADER] ?? request.headers[LEGACY_INVITE_HEADER];
    const given = Array.isArray(header) ? header[0] : header;
    return typeof given === "string" && sameCode(given.trim(), this.code);
  }

  /**
   * A Fastify `onRequest` hook for the routes that need the code.
   *
   * `onRequest` rather than `preHandler`, so the refusal comes **before** the
   * body is read and validated: a caller with no code should not be able to
   * tell a wrong tape from a wrong code, and a 64 KB body should not be
   * parsed for a request that was never going to be answered.
   *
   * 401 with `INVITE_REQUIRED` for both a missing code and a wrong one. The
   * client cannot tell them apart and does not need to: either way it asks
   * for the code again.
   */
  readonly guard = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    if (this.accepts(request)) return;
    await reply.code(401).send({ error: "INVITE_REQUIRED" });
  };

  /**
   * The same hook, for a route that can say which climb it is acting on
   * (amendment 6, decision E).
   *
   * An open climb passes with no code; everything else is `guard`. The climb
   * is resolved per request rather than per route because one route serves
   * every climb - the boards, the chunks and the submissions are all one
   * route each - and a second set of addresses for the public climb would be
   * a second surface to keep in step and to get wrong.
   *
   * **A caller that names an open climb it has no business naming gets
   * nothing for it.** `mode` in a query or a body only ever selects the
   * public climb's own board or opens a run in it, which is precisely what
   * is public; and where the climb comes from a stored run it cannot be
   * spoofed at all, because the server read it rather than the caller.
   */
  guarding(climbOf: ClimbOfRequest): (request: FastifyRequest, reply: FastifyReply) => Promise<void> {
    return async (request, reply) => {
      if (!this.required) return;
      if (isOpenClimb(climbOf(request))) return;
      if (this.accepts(request)) return;
      await reply.code(401).send({ error: "INVITE_REQUIRED" });
    };
  }
}

/**
 * `GET /v1/invite/check[?mode=]`: is this code right, and is one needed at
 * all **for this climb**?
 *
 * The client calls it on start-up, before anything else. A 200 means play; a
 * 401 means ask for the code. Answering "no code needed" on a server with
 * none set is what lets the same client run against a dev server, a unit
 * test's fake server and the real thing without knowing which it is talking
 * to.
 *
 * **`mode` is optional and absent means the first climb** (amendment 6,
 * decision E), so a client built before any of this asks the question it
 * always asked and gets the answer it always got. A client in the Yeti Jump
 * section asks about climb 10 and is told no code is needed, which is what
 * keeps the gate screen from ever appearing there.
 *
 * It is a 200 rather than a 401 for an open climb **even when the code sent
 * is wrong**: the question is about the climb, and a visitor with a stale
 * code in their browser from some other day should not be stopped at a door
 * that is open.
 */
export const registerInviteRoutes = (app: FastifyInstance, gate: InviteGate): void => {
  app.get(
    "/v1/invite/check",
    {
      schema: {
        querystring: {
          type: "object",
          additionalProperties: false,
          properties: { mode: { type: "integer", minimum: 0, maximum: 255 } },
        },
      },
    },
    async (request, reply) => {
      const { mode } = request.query as { mode?: number };
      if (!gate.required || isOpenClimb(mode ?? Mode.CLASSIC)) {
        const answer: InviteCheckResponse = { required: false, ok: true };
        return answer;
      }
      if (!gate.accepts(request)) return reply.code(401).send({ error: "INVITE_REQUIRED" });
      const answer: InviteCheckResponse = { required: true, ok: true };
      return answer;
    },
  );
};
