/**
 * A fake verifier, served from inside the browser test.
 *
 * The client cannot climb without a server (amendment 4.1.1), so every spec
 * needs one. Running the real verifier would make the suite depend on a
 * process, a database and a port, and would leave runs behind in it. This
 * fulfils the routes a climb needs with a column that is deterministic and
 * entirely under the test's control - including how late a key arrives, which
 * is the only way to test buffering at all.
 *
 * The keys are not derived the way the server derives them (amendment 4.1.4
 * needs HMAC and a master seed). They do not have to be: the core takes
 * sixteen bytes and has no opinion about where they came from. What matters
 * here is that the same test produces the same column twice.
 */
import { SCENE_SLUGS } from "@cosmic-jump/bands";
import type { Page, Route } from "@playwright/test";

export const RUN_ID = "11111111-2222-4333-8444-555555555555";
/** What a submitted run is called once the server has stored it (Phase 3H). */
export const SUBMITTED_RUN_ID = "99999999-8888-4777-8666-555555555555";
export const PLAYER_TOKEN = "0123456789abcdef0123456789abcdef";
/** The Yeti session token this fake hands out (amendment 8.1). */
export const SESSION_TOKEN = "1".repeat(64);

/**
 * The climb anybody may play with no invite code (amendment 6, decision E).
 *
 * `OPEN_CLIMBS` on the real server, which is Yeti Jump and nothing else. A
 * number here rather than an import, because this file is a fake verifier and
 * importing the real one's tables would make it a worse fake.
 */
const OPEN_CLIMB = 10;

const ROWS_PER_CHUNK = 6;
const PREFETCH_CHUNKS = 2;

/** xorshift, so a key is stable for a given chunk and stream. */
const keyFor = (chunk: number, stream: number, salt: number): string => {
  let state = (chunk * 0x9e3779b1 + stream * 0x85ebca6b + salt * 0xc2b2ae35) >>> 0 || 1;
  let out = "";
  for (let i = 0; i < 16; i += 1) {
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    out += (state & 0xff).toString(16).padStart(2, "0");
  }
  return out;
};

interface TestBand {
  cumulative: [number, number, number, number];
  enemyPerMille: number;
  enemyCumulative: [number, number, number, number];
  spring: number;
  spacing: number;
  jitter: number;
  period: number;
  range: number;
  name: string;
  base: string;
  accent: string;
  weather: { kind: string | null; count: number };
}

/**
 * What each band looks like. Test data, deliberately not the real table: that
 * is server-side only, and a copy of it here would be one more place for it to
 * leak from. The bases are a plain ramp with a wide gap between them, so a
 * test can tell one band's field from another's by looking at it - which the
 * real ramp, designed for feel rather than for a test, does not guarantee.
 */
const BANDS: TestBand[] = [
  { cumulative: [100, 100, 100, 100], enemyPerMille: 0, enemyCumulative: [25, 50, 75, 100], spring: 40, spacing: 78, jitter: 22, period: 240, range: 54, name: "One", base: "#201014", accent: "#E8C36B", weather: { kind: "mote", count: 30 } },
  { cumulative: [82, 100, 100, 100], enemyPerMille: 0, enemyCumulative: [25, 50, 75, 100], spring: 38, spacing: 78, jitter: 22, period: 240, range: 54, name: "Two", base: "#302018", accent: "#FFD98B", weather: { kind: "mote", count: 20 } },
  { cumulative: [72, 90, 100, 100], enemyPerMille: 0, enemyCumulative: [25, 50, 75, 100], spring: 35, spacing: 78, jitter: 22, period: 240, range: 54, name: "Three", base: "#40301C", accent: "#E8A54C", weather: { kind: "streak", count: 50 } },
  { cumulative: [64, 82, 94, 100], enemyPerMille: 0, enemyCumulative: [25, 50, 75, 100], spring: 32, spacing: 78, jitter: 22, period: 240, range: 54, name: "Four", base: "#504020", accent: "#C9723B", weather: { kind: "rain", count: 60 } },
  { cumulative: [52, 80, 92, 100], enemyPerMille: 0, enemyCumulative: [25, 50, 75, 100], spring: 28, spacing: 78, jitter: 22, period: 210, range: 60, name: "Five", base: "#605024", accent: "#7FD4E9", weather: { kind: "rain", count: 80 } },
  { cumulative: [70, 90, 96, 100], enemyPerMille: 0, enemyCumulative: [25, 50, 75, 100], spring: 55, spacing: 78, jitter: 22, period: 240, range: 54, name: "Six", base: "#706028", accent: "#F2E2C5", weather: { kind: "mote", count: 8 } },
  { cumulative: [50, 80, 92, 100], enemyPerMille: 0, enemyCumulative: [25, 50, 75, 100], spring: 30, spacing: 78, jitter: 22, period: 180, range: 60, name: "Seven", base: "#807030", accent: "#A8DCE9", weather: { kind: "sleet", count: 50 } },
  { cumulative: [44, 70, 84, 100], enemyPerMille: 0, enemyCumulative: [25, 50, 75, 100], spring: 28, spacing: 78, jitter: 22, period: 180, range: 60, name: "Eight", base: "#908038", accent: "#F2F6FB", weather: { kind: "snow", count: 100 } },
  { cumulative: [44, 72, 86, 100], enemyPerMille: 0, enemyCumulative: [25, 50, 75, 100], spring: 34, spacing: 88, jitter: 20, period: 164, range: 70, name: "Nine", base: "#A09040", accent: "#FF9E6C", weather: { kind: "mote", count: 15 } },
  { cumulative: [38, 68, 84, 100], enemyPerMille: 0, enemyCumulative: [25, 50, 75, 100], spring: 40, spacing: 96, jitter: 18, period: 150, range: 70, name: "Ten", base: "#B0A048", accent: "#5CE8B1", weather: { kind: null, count: 0 } },
  { cumulative: [38, 68, 84, 100], enemyPerMille: 0, enemyCumulative: [25, 50, 75, 100], spring: 40, spacing: 96, jitter: 18, period: 150, range: 70, name: "Eleven", base: "#C0B050", accent: "#FFC24C", weather: { kind: null, count: 0 } },
];

/**
 * The real scene names. A spec is not the bundle, so it may know them, and
 * using them is what lets the delivered-art tests exercise delivered art. The
 * band's look still comes from the wire: a manifest's own name and colours are
 * ignored in favour of what the chunk said.
 */
const SLUGS = SCENE_SLUGS;

/**
 * One band's look, in the shape the client stores it. A spec that wants to see
 * a band without climbing to it hands this to the client's band registry,
 * which is exactly what a chunk does.
 */
export const bandIdentityFor = (index: number, base?: string): Record<string, unknown> => {
  const at = Math.min(index, BANDS.length - 1);
  const band = BANDS[at] as TestBand;
  return {
    name: band.name,
    base: base ?? band.base,
    accent: band.accent,
    platformSet: null,
    weather: band.weather,
    scene: SLUGS[at] as string,
  };
};

/** How many bands the fake server has looks for. Test data, not the real count. */
export const TEST_BAND_COUNT = BANDS.length;

const bandOnTheWire = (index: number, base: string | undefined, options: FakeServerOptions): unknown => {
  const at = Math.min(index, BANDS.length - 1);
  const band = BANDS[at] as TestBand;
  return {
    index,
    params: {
      // A test may ask for its own platform mix: the shipped low bands are
      // all rungs, and Phase 3D thorny and solid replace half-steps, so
      // without this they would have nothing to replace near the ground.
      cumulative: options.cumulative ?? band.cumulative,
      springPerMille: band.spring,
      spacing: band.spacing,
      jitter: band.jitter,
      movePeriod: band.period,
      moveRange: band.range,
      enemyPerMille: options.enemyPerMille ?? 0,
      enemyCumulative: options.enemyCumulative ?? [25, 50, 75, 100],
      // Zero by default, like the enemies: a pickup in the way of a test about
      // something else is noise, and a chunk that omitted these fields would be
      // a chunk the real server never sends.
      powerupPerMille: options.powerupPerMille ?? 0,
      powerupCumulative: options.powerupCumulative ?? [20, 40, 60, 80, 100, 100, 100],
      // Phase 3D's three, zero by default for the same reason as the two
      // above. A chunk that omitted them would be a chunk the real server
      // never sends, and the client would read undefined as a rate.
      angledPerCent: options.angledPerCent ?? 0,
      thornyPerCent: options.thornyPerCent ?? 0,
      solidPerCent: options.solidPerCent ?? 0,
    },
    identity: {
      name: band.name,
      base: base ?? band.base,
      accent: band.accent,
      platformSet: null,
      weather: band.weather,
      scene: SLUGS[at] as string,
    },
  };
};

export interface FakeServerOptions {
  /** Changes every key, so two tests can have different columns. */
  readonly salt?: number;
  /** Overrides every band's base colour, to prove the field follows it. */
  readonly base?: string;
  /**
   * Enemies per thousand eligible rows, in every band. Zero by default: most
   * specs are not about enemies, and a hazard in the way of a test about
   * something else is just noise.
   */
  readonly enemyPerMille?: number;
  /** Cumulative over [Pug, Squid, Robot, Pug with Helmet], ending at 100. */
  readonly enemyCumulative?: [number, number, number, number];
  /**
   * Pickups per thousand eligible rungs, in every band. Zero by default, for
   * the reason the enemies are.
   */
  readonly powerupPerMille?: number;
  /**
   * Cumulative over [Spring Shoes, Bubble, Halo, Ray Gun, Rocket, Crossbow,
   * Tiny Witch] - seven entries since amendment 4 v1.5. A test that wants one
   * pickup and nothing else sets its own weight to 100 and the ones before it
   * to 0, and repeats 100 for the ones after.
   */
  readonly powerupCumulative?: [number, number, number, number, number, number, number];
  /**
   * The share of each band's rungs that deflect, and of its half-steps that
   * are thorny or solid, as whole percentages (amendment 4.4, Phase 3D).
   * Zero by default, like the two rates above.
   */
  /** Cumulative over [static, moving, breakable, vanishing], ending at 100. */
  readonly cumulative?: [number, number, number, number];
  readonly angledPerCent?: number;
  readonly thornyPerCent?: number;
  readonly solidPerCent?: number;
  /**
   * Chunk indices to answer 404 for, however entitled the request is.
   *
   * The real verifier refuses a chunk by replaying the tape and finding the
   * request beyond the climber's own horizon (amendment 4.1.6 v1.2), and a 404
   * is deliberately the same answer as "past the summit". Reproducing the
   * replay here would be reproducing the server; what the **client** has to be
   * tested against is the answer, which is this.
   */
  readonly refuse?: readonly number[];
  /** Where the summit is, in metres. Omit for a column with no end in it. */
  readonly summitMetres?: number;
  /** Hold this chunk back by this many milliseconds, to force buffering. */
  readonly delay?: { readonly chunk: number; readonly ms: number };
  /**
   * Hold **every** chunk back by this many milliseconds: a normal connection
   * rather than a free one. A horizon only does anything when a request costs
   * something, so a test that asks whether a Rocket ever buffers has to pay.
   */
  readonly latencyMs?: number;
  /** Every route answers as if the server were down. */
  readonly offline?: boolean;
  /** Daily board entries, if a test needs a populated leaderboard. */
  readonly daily?: readonly unknown[];
  /**
   * The row the daily board calls this device's own, or none.
   *
   * The real server decides this from the session, and the page marks that
   * row with a "You" tag and pulls it up under the ten when it is below them.
   * A test that wants to see either needs a board that has an owner.
   */
  readonly dailyBest?: unknown;
  /**
   * Recent verified climbs, for the highlights feed under the board.
   *
   * Absent and the route answers with none, which is a climb nobody has
   * played yet - and the feed then draws nothing at all, which is what the
   * brief asks for rather than a placeholder.
   */
  readonly highlights?: readonly unknown[];
  /** A stored tape, for the watch-it-back path. */
  readonly storedTape?: Record<string, unknown>;
  /**
   * The invite code this fake server wants (Phase 3H, decision D).
   *
   * Absent by default, and then `/v1/invite/check` answers "no code needed" -
   * which is what every spec written before the play-test expects, and what a
   * dev server really does answer. A spec that sets it gets the real
   * behaviour: 401 on every route until the header carries the code.
   */
  readonly invite?: string;
  /**
   * Whether this fake server links wallets (amendment 7.1).
   *
   * **Absent by default, and then the four wallet routes answer 404** - which
   * is a server built before Phase 4, and is what every spec written before
   * it expects: the start screen hides the block outright and looks exactly
   * as it did. A spec that wants the button sets this.
   */
  readonly wallets?: boolean;
  /** An address already linked for this player when the spec starts. */
  readonly walletAddress?: string;
  /** What `/v1/wallet/link` answers instead of linking, to exercise a refusal. */
  readonly walletRejection?: string;
  /**
   * The wallet this device is already signed in as (amendment 8.1).
   *
   * Absent and `/v1/wallet/session` answers "nobody", which is what a Yeti
   * visitor who has not connected sees - and then a Yeti climb is refused
   * with 403 `WALLET_REQUIRED`, exactly as the real server refuses it. Set it
   * and the climb goes through.
   *
   * It only means anything with `wallets: true`: a server with no wallet
   * routes cannot sign anybody in and therefore does not refuse anybody
   * either (§8.1.3).
   */
  readonly sessionAddress?: string;
  /**
   * Rows for Yeti Jump's three height boards (amendment 8.4), per window.
   *
   * Absent and every window answers with an empty board, which is what the
   * live site says on the day the boards are cleared (§8.11) and what a spec
   * that only wants the page's shape should see. A window not named here is
   * empty, so a spec can give the all-time board rows and leave Today bare -
   * which is the arrangement a visitor most often meets.
   */
  readonly yetiBoard?: Partial<Record<string, readonly unknown[]>>;
  /**
   * What `/v1/yeti/profile/:address` answers with (amendment 8.5), merged
   * over a profile of a wallet that has never climbed.
   *
   * **The trophies are whatever a spec puts here**, because on the real
   * server they are whatever the verifier sends: the page holds no list of
   * badges and this fake must not hold one either, or a spec could pass while
   * the page quietly knew something it should not (§8.7.1).
   */
  readonly yetiProfile?: Record<string, unknown>;
  /**
   * Whether the submitted run is accepted as a summit (amendment 8.2.4).
   *
   * The server is what decides a summit - a climb the verifier refused is not
   * one - so the congratulations panel waits for this and for nothing on the
   * client's side.
   */
  readonly summitedSubmission?: boolean;
  /**
   * What `POST /v1/yeti/badges/note` answers (amendment 8 §8.8.10).
   *
   * Absent means the honest default for a server with no contract: a refusal,
   * which the page shows as "this climb is still being verified".
   *
   * **The fake holds no contract either.** A spec that wants a note supplies
   * the whole thing, exactly as the real server would, so nothing about the
   * badges leaks into this file.
   */
  readonly yetiMintNote?: Record<string, unknown>;
  /**
   * What the cabinet looks like after a mint, for `POST
   * /v1/yeti/badges/refresh`. Absent means the profile is unchanged.
   */
  readonly yetiProfileAfterMint?: Record<string, unknown>;
}

const chunkBody = (index: number, options: FakeServerOptions): unknown => {
  // A generous window of bands: a source that has not generated the rows
  // cannot know exactly which they fall in. Over-delivering is safe here - the
  // column only ever reads the band a row actually lands in - and it is why
  // the real server generates the column rather than guessing like this.
  const lowest = Math.max(0, Math.floor((index * ROWS_PER_CHUNK * 56) / 5000) - 1);
  const highest = Math.ceil(((index + 1) * ROWS_PER_CHUNK * 114) / 5000) + 1;
  const bands: unknown[] = [];
  for (let band = lowest; band <= highest; band += 1) {
    bands.push(bandOnTheWire(band, options.base, options));
  }

  const summitY = options.summitMetres === undefined ? null : -(options.summitMetres * 10);
  const carriesSummit = summitY !== null && (index + 1) * ROWS_PER_CHUNK * 114 >= -summitY;

  return {
    index,
    keys: [0, 1, 2].map((stream) => keyFor(index, stream, options.salt ?? 0)),
    bands,
    ...(carriesSummit ? { terminal: { rowIndex: index * ROWS_PER_CHUNK, y: summitY } } : {}),
  };
};

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/** What the fake verifier saw, for a test that cares what was sent. */
export interface ServerLog {
  readonly submissions: {
    tape: string;
    nickname: string;
    characterId?: string;
    /** The network log of the climb (Phase 3H, decision J). */
    latency?: Record<string, number>;
  }[];
  /** Feedback sent after a run (decision F), with the run it was about. */
  readonly feedback: { runId: string; text: string }[];
  /** Crash reports (decision G). */
  readonly crashes: { message: string; stack?: string; runId?: string }[];
  /** Every invite code offered, accepted or not. */
  readonly inviteAttempts: string[];
  /**
   * Every chunk asked for, in the order the requests arrived, with the tape
   * that came with it.
   *
   * A Rocket's burst is "seven chunks asked for at once" (4.5.4), which is a
   * fact about the requests rather than about the column, so a test that wants
   * to see it has to be able to see them. The tape is logged too, because
   * "every chunk request sends the tape so far" is a claim about every single
   * one of them and the only honest way to check it is to look at them all.
   */
  readonly chunks: { index: number; tape: string; atMs: number }[];
  /**
   * Every run opened, with the climb it asked for (amendment 5 and 6).
   *
   * Which climb a section opens its runs in is the difference between one
   * leaderboard and another, so a test has to be able to see what was asked
   * for rather than infer it from what came back.
   */
  readonly opens: { mode?: number }[];
  /** Every address a challenge was asked for (amendment 7.1). */
  readonly walletChallenges: string[];
  /** Every leaderboard fetched, with the climb it was asked for. */
  readonly boards: {
    kind: "daily" | "monthly" | "yeti" | "highlights";
    mode: string | null;
    window?: string;
  }[];
}

/** Installs the fake verifier. Call it before `page.goto`. */
export const installServer = async (
  page: Page,
  options: FakeServerOptions = {},
): Promise<ServerLog> => {
  const log: ServerLog = {
    submissions: [],
    chunks: [],
    feedback: [],
    crashes: [],
    inviteAttempts: [],
    opens: [],
    boards: [],
    walletChallenges: [],
  };
  const startedAt = Date.now();
  /**
   * The climb the one run was opened in, so a chunk request or a submission -
   * neither of which carries a climb - is gated the way the real server gates
   * it: by the climb of the run it names.
   */
  let openedMode = 0;
  /** The wallet this fake server has linked, if any (amendment 7.1). */
  let linkedAddress: string | null = options.walletAddress ?? null;
  /** The wallet this device is signed in as, if any (amendment 8.1). */
  let sessionAddress: string | null = options.sessionAddress ?? null;
  const json = (route: Route, body: unknown, status = 200): Promise<void> =>
    route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });

  await page.route("**/v1/**", async (route) => {
    if (options.offline) {
      await route.abort();
      return;
    }
    const path = new URL(route.request().url()).pathname;

    /**
     * The invite gate (Phase 3H, decision D), reproduced rather than
     * imitated: the real server answers 401 on every route that is part of
     * playing, and `/v1/invite/check` is how a client finds out it needs a
     * code at all. A spec that sets no code gets a server with no gate,
     * which is what a dev run is.
     */
    const offered = route.request().headers()["x-cosmic-jump-invite"] ?? "";
    const gated = options.invite !== undefined && options.invite !== "";
    /**
     * Which climb this request is about, as the real gate works it out
     * (amendment 6, decision E): the query says so for the boards and for
     * `invite/check`, the body says so for `open`, and this fake server has
     * exactly one run, opened in whatever climb it was asked for.
     */
    const query = new URL(route.request().url()).searchParams;
    const asked = query.get("mode");
    const posted = (() => {
      try {
        return (JSON.parse(route.request().postData() ?? "{}") as { mode?: number }).mode;
      } catch {
        return undefined;
      }
    })();
    const climb = asked !== null ? Number(asked) : (posted ?? openedMode);
    const openClimb = climb === OPEN_CLIMB;

    if (path.endsWith("/v1/invite/check")) {
      if (offered !== "") log.inviteAttempts.push(offered);
      if (!gated || openClimb) {
        await json(route, { required: false, ok: true });
        return;
      }
      if (offered !== options.invite) {
        await json(route, { error: "INVITE_REQUIRED" }, 401);
        return;
      }
      await json(route, { required: true, ok: true });
      return;
    }
    /*
     * Wallets (amendment 7.1). Outside the gate on the real server, for the
     * reason given there: the gate asks which climb, and a wallet belongs to
     * no climb. Absent unless the spec asked for them, so every spec written
     * before Phase 4 sees the start screen it has always seen.
     */
    if (path.includes("/v1/wallet/")) {
      if (options.wallets !== true) {
        await json(route, { error: "NOT_FOUND" }, 404);
        return;
      }
      if (path.endsWith("/v1/wallet/challenge")) {
        const body = JSON.parse(route.request().postData() ?? "{}") as {
          playerToken?: string;
          address: string;
        };
        log.walletChallenges.push(body.address);
        const expiresAt = Date.now() + 5 * 60 * 1000;
        await json(route, {
          playerToken: body.playerToken ?? PLAYER_TOKEN,
          nonce: "a".repeat(64),
          message: `Cosmic Jump - link your wallet\n\nAddress: ${body.address}\n\nIt is not a transaction, it costs no gas, and it moves nothing.`,
          expiresAt,
        });
        return;
      }
      /**
       * Yeti sessions (amendment 8.1). The same signature answered with a
       * session: the token is a fixed string here, because what the specs
       * care about is whether the page sends it and what the gate does, not
       * what it looks like.
       */
      if (path.endsWith("/v1/wallet/session")) {
        if (route.request().method() === "GET") {
          await json(route, {
            address: sessionAddress,
            expiresAt: sessionAddress === null ? null : Date.now() + 30 * 24 * 60 * 60 * 1000,
          });
          return;
        }
        const body = JSON.parse(route.request().postData() ?? "{}") as { address: string };
        sessionAddress = body.address;
        await json(route, {
          ok: true,
          session: {
            token: SESSION_TOKEN,
            address: sessionAddress,
            expiresAt: Date.now() + 30 * 24 * 60 * 60 * 1000,
          },
        });
        return;
      }
      if (path.endsWith("/v1/wallet/session/end")) {
        sessionAddress = null;
        await json(route, { address: null, expiresAt: null });
        return;
      }
      if (path.endsWith("/v1/wallet/unlink")) {
        linkedAddress = null;
        await json(route, { address: null, linkedAt: null });
        return;
      }
      if (path.endsWith("/v1/wallet/link")) {
        if (route.request().method() === "GET") {
          await json(route, {
            address: linkedAddress,
            linkedAt: linkedAddress === null ? null : 1,
          });
          return;
        }
        if (options.walletRejection !== undefined) {
          await json(route, { ok: false, rejection: options.walletRejection });
          return;
        }
        const body = JSON.parse(route.request().postData() ?? "{}") as { address: string };
        linkedAddress = body.address;
        await json(route, { ok: true, state: { address: linkedAddress, linkedAt: 1 } });
        return;
      }
    }

    /**
     * One of Yeti Jump's three height boards (amendment 8.2.2).
     *
     * **Public on the real server**: outside the invite gate, and a session
     * only decides which row comes back as `best`. Nothing here can be
     * refused for want of one, which is the point of a hackathon page, so
     * this fake refuses nothing either.
     */
    if (path.endsWith("/v1/yeti/leaderboard")) {
      const which = query.get("window") ?? "all";
      /**
       * Logged like the other two boards, so a spec can still ask "which
       * contest did this page read". The climb is not a query parameter here
       * - this route is climb 10's board and nothing else's - so it is
       * recorded as climb 10, which is what it is.
       */
      log.boards.push({ kind: "yeti", mode: String(OPEN_CLIMB), window: which });
      const entries = options.yetiBoard?.[which] ?? [];
      await json(route, {
        window: which,
        key: which === "day" ? "2026-11-25" : which === "month" ? "2026-11" : "",
        entries,
        best: null,
      });
      return;
    }

    /**
     * A badge's picture, at the opaque address a payload handed out
     * (§8.7.1). A drawing rather than the real one: what a spec can check is
     * that the page asks for the address it was given and draws what comes
     * back, and this fake must know no more about badges than the page does.
     */
    if (/\/v1\/yeti\/badge\/[0-9a-f]{32}$/.test(path)) {
      await route.fulfill({
        status: 200,
        contentType: "image/svg+xml",
        body:
          '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120" width="120" height="120">' +
          '<circle cx="60" cy="60" r="56" fill="#0a1c3b" stroke="#6fd3ff" stroke-width="4"/></svg>',
      });
      return;
    }

    /**
     * The eligibility note (§8.8.10). A refusal by default, because a server
     * that cannot sign one must not pretend it can.
     */
    if (path.endsWith("/v1/yeti/badges/note")) {
      await json(route, options.yetiMintNote ?? { ok: false, reason: "PENDING" });
      return;
    }

    /** The cabinet, re-read from the chain after a mint (§8.8.10). */
    if (path.endsWith("/v1/yeti/badges/refresh")) {
      const address = sessionAddress ?? "";
      await json(route, {
        address,
        name: `${address.slice(0, 6)}…${address.slice(-4)}`,
        named: false,
        runs: 0,
        summited: false,
        top: [],
        trophies: [],
        ...(options.yetiProfile ?? {}),
        ...(options.yetiProfileAfterMint ?? {}),
      });
      return;
    }

    /**
     * A wallet's public profile (amendment 8.5): public, outside the gate,
     * and answered for an address that has never played - a 404 would be
     * wrong, because the address is real and the wallet simply has not
     * climbed.
     */
    const profile = /\/v1\/yeti\/profile\/([^/]+)$/.exec(path);
    if (profile) {
      const address = decodeURIComponent(profile[1] ?? "");
      await json(route, {
        address,
        name: `${address.slice(0, 6)}\u2026${address.slice(-4)}`,
        named: false,
        runs: 0,
        summited: false,
        top: [],
        trophies: [],
        ...(options.yetiProfile ?? {}),
      });
      return;
    }

    // The crash route is outside the gate on the real server too: a device
    // that broke before it was let in is the report worth having. So is an
    // open climb, which is what the hackathon section is.
    if (gated && !openClimb && offered !== options.invite && !path.endsWith("/v1/crash")) {
      await json(route, { error: "INVITE_REQUIRED" }, 401);
      return;
    }


    if (path.endsWith("/v1/crash")) {
      log.crashes.push(
        JSON.parse(route.request().postData() ?? "{}") as {
          message: string;
          stack?: string;
          runId?: string;
        },
      );
      await json(route, { stored: true }, 202);
      return;
    }

    const feedback = /\/v1\/runs\/([^/]+)\/feedback$/.exec(path);
    if (feedback) {
      const body = JSON.parse(route.request().postData() ?? "{}") as { text: string };
      log.feedback.push({ runId: decodeURIComponent(feedback[1] ?? ""), text: body.text });
      await json(route, { stored: true });
      return;
    }

    if (path.endsWith("/v1/runs/open")) {
      const asked = JSON.parse(route.request().postData() ?? "{}") as { mode?: number };
      /**
       * A Yeti climb needs a signed-in wallet (amendment 8.1.3), and the
       * refusal is a **403** rather than a 401 because a 401 means the invite
       * code to this client. Only a server that can sign somebody in refuses
       * anybody: with `wallets` absent this fake has no session routes, so it
       * does not pretend to check - which is what every spec written before
       * Y1 relies on.
       */
      if (options.wallets === true && asked.mode === OPEN_CLIMB && sessionAddress === null) {
        await json(route, { rejection: "WALLET_REQUIRED" }, 403);
        return;
      }
      log.opens.push(asked.mode === undefined ? {} : { mode: asked.mode });
      openedMode = asked.mode ?? 0;
      const chunks: unknown[] = [];
      for (let index = 0; index < PREFETCH_CHUNKS; index += 1) chunks.push(chunkBody(index, options));
      // The climb is echoed, as the real server echoes it, so the tape the
      // client goes on to record carries the climb it actually opened.
      await json(route, {
        runId: RUN_ID,
        rulesVersion: 5,
        playerToken: PLAYER_TOKEN,
        ...(asked.mode === undefined ? {} : { mode: asked.mode }),
        chunks,
      });
      return;
    }

    const chunk = /\/v1\/runs\/[^/]+\/chunks\/(\d+)$/.exec(path);
    if (chunk) {
      const index = Number(chunk[1]);
      const body = JSON.parse(route.request().postData() ?? "{}") as { tape?: string };
      log.chunks.push({ index, tape: body.tape ?? "", atMs: Date.now() - startedAt });
      const summitY = options.summitMetres === undefined ? null : -(options.summitMetres * 10);
      if (summitY !== null && index * ROWS_PER_CHUNK * 56 > -summitY) {
        await json(route, { error: "NO_SUCH_CHUNK" }, 404);
        return;
      }
      if (options.refuse?.includes(index)) {
        await json(route, { error: "NO_SUCH_CHUNK" }, 404);
        return;
      }
      if (options.latencyMs) await sleep(options.latencyMs);
      if (options.delay && options.delay.chunk === index) await sleep(options.delay.ms);
      await json(route, chunkBody(index, options));
      return;
    }

    if (path.endsWith("/submit")) {
      log.submissions.push(
        JSON.parse(route.request().postData() ?? "{}") as {
          tape: string;
          nickname: string;
          characterId?: string;
          latency?: Record<string, number>;
        },
      );
      await json(route, {
        accepted: true,
        metres: 100,
        frames: 600,
        summited: options.summitedSubmission === true,
        rank: 1,
        flags: [],
        // What the stored run is called (Phase 3H): the result screen needs
        // it before it will offer the feedback box, because feedback is
        // attached to a run.
        runId: SUBMITTED_RUN_ID,
      });
      return;
    }

    if (path.endsWith("/tape")) {
      if (!options.storedTape) {
        await json(route, { error: "UNKNOWN_RUN" }, 404);
        return;
      }
      await json(route, options.storedTape);
      return;
    }

    if (path.includes("/leaderboard/daily/")) {
      log.boards.push({ kind: "daily", mode: new URL(route.request().url()).searchParams.get("mode") });
      await json(route, {
        day: "2026-09-16",
        opensAt: 0,
        closesAt: 1,
        entries: options.daily ?? [],
        best: options.dailyBest ?? null,
      });
      return;
    }

    /**
     * The newest verified climbs of one climb (the desktop panels brief, item
     * 3). Empty unless a spec supplies them, which is a climb nobody has
     * played yet and is what the feed has to draw nothing for.
     */
    if (path.endsWith("/v1/highlights")) {
      const mode = Number(query.get("mode") ?? "0");
      log.boards.push({ kind: "highlights", mode: query.get("mode") });
      await json(route, { mode, entries: options.highlights ?? [] });
      return;
    }

    if (path.includes("/leaderboard/monthly/")) {
      log.boards.push({ kind: "monthly", mode: new URL(route.request().url()).searchParams.get("mode") });
      await json(route, { month: "2026-09", entries: [], best: null });
      return;
    }

    await json(route, { error: "NOT_FOUND" }, 404);
  });

  return log;
};
