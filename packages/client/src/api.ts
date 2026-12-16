/**
 * Verifier client (spec 7.3, amendment 4.1.6).
 *
 * A run is opened before the first frame and its column arrives chunk by
 * chunk as the climb goes up. There is no offline play (amendment 4.1.1): a
 * column the server did not issue cannot be verified and has no mode to
 * belong to, so when the server cannot be reached the game says so.
 */
import {
  type ChunkKeys,
  type CrashReportRequest,
  type DailyBoardResponse,
  type HighlightsResponse,
  INVITE_HEADER,
  type InviteCheckResponse,
  type MonthlyBoardResponse,
  type OpenRunResponse,
  type RunLatency,
  SESSION_HEADER,
  type SubmitRunResponse,
  type WalletChallengeResponse,
  type WalletLinkRequest,
  type WalletLinkResponse,
  type WalletSessionResponse,
  type WalletSessionState,
  type WalletState,
  type YetiBoardResponse,
  type YetiBoardWindow,
  type YetiMintNoteResponse,
  type YetiProfileResponse,
} from "@cosmic-jump/shared";

/**
 * A chunk request has three outcomes and the difference matters. `gone` means
 * the server says there is nothing there - the climb has run out of column -
 * and the client must stop asking. `unreachable` means try again.
 */
export type ChunkResult =
  | { readonly state: "ok"; readonly chunk: ChunkKeys }
  | { readonly state: "gone" }
  | { readonly state: "unreachable" };

export interface StoredTape {
  id: string;
  /** The opened run it was played on, so its column can be fetched again. */
  openRunId: string;
  day: string;
  nickname: string;
  metres: number;
  frames: number;
  tape: string;
  /**
   * The costume it was climbed in, or "" for a run recorded before v1.2 -
   * which falls back to the faction in the tape (amendment 4.7.2).
   */
  characterId?: string;
}

/**
 * A board's query string: whose best to report, and which climb's board
 * (amendment 5). The classic climb is left out, so the URL for it is the one
 * this client has always asked for.
 */
const boardQuery = (player: string | null, mode: number): string => {
  const parts: string[] = [];
  if (player !== null) parts.push(`player=${encodeURIComponent(player)}`);
  if (mode !== 0) parts.push(`mode=${mode}`);
  return parts.length === 0 ? "" : `?${parts.join("&")}`;
};

export class Api {
  private online = true;

  /**
   * The invite code this device was given (Phase 3H, decision D). Sent with
   * every request; empty against a server that asks for none, which is a dev
   * run and the browser suite.
   */
  private invite = "";

  /**
   * The Yeti session token this device holds (amendment 8.1.1), or "".
   *
   * Sent with every request, like the invite code, and for the same reason it
   * travels in a header: a query parameter would be written into every server
   * log and into the browser's own history. A server that does not care about
   * it ignores it, so there is no need to decide per route.
   */
  private session = "";

  /**
   * Called when the server refuses the code mid-session - which happens when
   * the owner changes it. The game asks for it again rather than looking
   * broken.
   */
  onInviteRefused: (() => void) | null = null;

  /**
   * Called when a climb is refused for want of a signed-in wallet
   * (amendment 8.1.3). Only `open` can produce it, and only for Yeti Jump.
   */
  onWalletRequired: (() => void) | null = null;

  constructor(private readonly base: string = "/v1") {}

  get reachable(): boolean {
    return this.online;
  }

  get inviteCode(): string {
    return this.invite;
  }

  setInviteCode(code: string): void {
    this.invite = code.trim();
  }

  get sessionToken(): string {
    return this.session;
  }

  /** The Yeti session this device is signed in with, or "" for none. */
  setSessionToken(token: string): void {
    this.session = token.trim();
  }

  /** null on any failure; `status` says what the server actually answered. */
  private async request<T>(
    path: string,
    init?: RequestInit,
  ): Promise<{ body: T | null; status: number }> {
    try {
      const response = await fetch(`${this.base}${path}`, {
        ...init,
        headers: {
          "content-type": "application/json",
          ...(this.invite === "" ? {} : { [INVITE_HEADER]: this.invite }),
          ...(this.session === "" ? {} : { [SESSION_HEADER]: this.session }),
          ...(init?.headers ?? {}),
        },
      });
      this.online = true;
      // The code was right when the game started and is not now: the owner
      // has changed it. Every caller already copes with a null body; this is
      // what turns that into "ask for the code" rather than "something went
      // wrong".
      if (response.status === 401) {
        this.onInviteRefused?.();
        return { body: null, status: 401 };
      }
      if (!response.ok && response.status >= 500) return { body: null, status: response.status };
      return { body: (await response.json()) as T, status: response.status };
    } catch {
      this.online = false;
      return { body: null, status: 0 };
    }
  }

  /**
   * Whether this server wants an invite code **for this climb**, and whether
   * it likes the one this device holds (decision D; amendment 6, decision E).
   *
   * Called before anything else. Anything other than a 401 means play: a
   * server with no code set says so, and an older server that has never
   * heard of this route answers 404, which is also "play".
   *
   * The climb is sent because the gate is per climb: Yeti Jump is open and
   * the rest of the play-test is not. The first climb is sent as **no climb
   * at all**, which is exactly what this client sent before any of this
   * existed, so an older server answers the question it has always answered.
   */
  async inviteState(climb = 0): Promise<{ required: boolean; ok: boolean }> {
    const query = climb === 0 ? "" : `?mode=${encodeURIComponent(String(climb))}`;
    const { body, status } = await this.request<InviteCheckResponse>(`/invite/check${query}`);
    if (status === 401) return { required: true, ok: false };
    if (status === 200 && body !== null) return { required: body.required, ok: body.ok };
    return { required: false, ok: true };
  }

  /**
   * Opens a run. The token is the anonymous player identity of amendment
   * 4.1.11: not an account, just something for a month's days to add up
   * against. The server issues one when the client has none.
   */
  /**
   * Opens a run of one climb (amendment 5). The classic climb is sent as no
   * climb at all, which is exactly what this client sent before the climbs
   * existed, so a server that has not been updated yet still opens it.
   */
  async openRun(playerToken: string | null, mode = 0): Promise<OpenRunResponse | null> {
    const { body, status } = await this.request<{ rejection?: string } & OpenRunResponse>(
      "/runs/open",
      {
        method: "POST",
        body: JSON.stringify({
          ...(playerToken === null ? {} : { playerToken }),
          ...(mode === 0 ? {} : { mode }),
        }),
      },
    );
    /**
     * The climb needs a signed-in wallet and this device has none, or has one
     * that has gone stale (amendment 8.1.3).
     *
     * **A 403, not a 401**, because a 401 means the invite code to this
     * client. The game asks the player to connect rather than looking broken,
     * and it happens here - before the climb starts - which is the whole
     * point of checking only at `open`.
     */
    if (status === 403 && body?.rejection === "WALLET_REQUIRED") {
      this.onWalletRequired?.();
      return null;
    }
    if (status !== 200) return null;
    return body;
  }

  /**
   * One chunk's keys, with the tape so far (amendment 4.1.6 v1.2).
   *
   * A POST because the tape is the body: the server bounds what it will hand
   * over by replaying the climb, and a 64 KB tape does not fit in a URL. A
   * 404 still means "there is nothing above here" as far as this client is
   * concerned, and that is all it should mean to it - an honest client never
   * asks for a chunk it has not climbed to, so a refusal is a bug here rather
   * than a condition to recover from.
   */
  async chunk(runId: string, index: number, tape = ""): Promise<ChunkResult> {
    const { body, status } = await this.request<ChunkKeys>(
      `/runs/${encodeURIComponent(runId)}/chunks/${index}`,
      { method: "POST", body: JSON.stringify(tape === "" ? {} : { tape }) },
    );
    if (status === 404) return { state: "gone" };
    if (status !== 200 || body === null) return { state: "unreachable" };
    return { state: "ok", chunk: body };
  }

  /**
   * null when the verdict could not be obtained; the run is not lost.
   *
   * `characterId` rides alongside the tape rather than inside it, because the
   * costume is cosmetic and the tape is what the simulation reads (amendment
   * 4.7.2). It is sent only when there is one, so the body stays exactly what
   * an older server accepts.
   */
  async submit(
    runId: string,
    tape: string,
    nickname: string,
    characterId = "",
    latency?: RunLatency,
  ): Promise<SubmitRunResponse | null> {
    const { body } = await this.request<SubmitRunResponse>(
      `/runs/${encodeURIComponent(runId)}/submit`,
      {
        method: "POST",
        body: JSON.stringify({
          tape,
          nickname,
          ...(characterId ? { characterId } : {}),
          // The network log of the climb (Phase 3H, decision J). Beside the
          // tape, never inside it: it describes the delivery of the column,
          // not the climb, and no score depends on it.
          ...(latency === undefined ? {} : { latency }),
        }),
      },
    );
    return body;
  }

  /**
   * What the player thought of that run (Phase 3H, decision F). True when the
   * server stored it; false when it did not, which the result screen says
   * plainly rather than pretending to have sent it.
   */
  async sendFeedback(runId: string, text: string): Promise<boolean> {
    const { status } = await this.request<{ stored: boolean }>(
      `/runs/${encodeURIComponent(runId)}/feedback`,
      { method: "POST", body: JSON.stringify({ text }) },
    );
    return status === 200;
  }

  /**
   * An uncaught error (decision G). Fire and forget: a game that is already
   * broken must not also hang waiting to say so, and nothing in the game
   * reads the answer.
   */
  async reportCrash(report: CrashReportRequest): Promise<void> {
    await this.request<{ stored: boolean }>("/crash", {
      method: "POST",
      body: JSON.stringify(report),
    });
  }

  async dailyBoard(
    day: string,
    player: string | null,
    mode = 0,
  ): Promise<DailyBoardResponse | null> {
    const query = boardQuery(player, mode);
    const { body } = await this.request<DailyBoardResponse>(
      `/leaderboard/daily/${encodeURIComponent(day)}${query}`,
    );
    return body;
  }

  async monthlyBoard(
    month: string,
    player: string | null,
    mode = 0,
  ): Promise<MonthlyBoardResponse | null> {
    const query = boardQuery(player, mode);
    const { body } = await this.request<MonthlyBoardResponse>(
      `/leaderboard/monthly/${encodeURIComponent(month)}${query}`,
    );
    return body;
  }

  /**
   * The newest verified climbs of one climb (the desktop panels brief, item 3).
   *
   * The smallest read-only route the highlights feed could be built on, and the
   * one thing no board answers: a board is sorted by height and capped, so a
   * climb from five minutes ago that did not reach the top is not on one.
   *
   * The names come back ready to show - a nickname in Cosmic Jump, a SuiNS
   * name or a shortened address in Yeti Jump - so nothing here decides which.
   * Null when it could not be had, which the panel treats as "say nothing".
   */
  async highlights(mode = 0): Promise<HighlightsResponse | null> {
    const query = mode === 0 ? "" : `?mode=${encodeURIComponent(String(mode))}`;
    const { body, status } = await this.request<HighlightsResponse>(`/highlights${query}`);
    if (status !== 200) return null;
    return body;
  }

  /** A stored tape, so any run can be watched back. */
  async storedTape(runId: string): Promise<StoredTape | null> {
    const { body } = await this.request<StoredTape>(`/runs/${encodeURIComponent(runId)}/tape`);
    return body;
  }

  /* -------------------------------------------- wallets (amendment 7.1) */

  /**
   * What this player has linked, or null when the server has no wallet routes.
   *
   * **Null is not an error and is not "no wallet".** A server built before
   * Phase 4 answers 404, and the start screen shows no Connect button at all
   * rather than one that cannot work - the same shape `inviteState` already
   * relies on.
   */
  async walletState(playerToken: string): Promise<WalletState | null> {
    const { body, status } = await this.request<WalletState>(
      `/wallet/link?player=${encodeURIComponent(playerToken)}`,
    );
    if (status !== 200) return null;
    return body;
  }

  /**
   * A challenge to sign. The token may be null: a player who has not climbed
   * yet has none, and the answer carries the one to keep.
   */
  async walletChallenge(
    playerToken: string | null,
    address: string,
    purpose: "link" | "session" = "link",
  ): Promise<WalletChallengeResponse | null> {
    const { body, status } = await this.request<WalletChallengeResponse>("/wallet/challenge", {
      method: "POST",
      body: JSON.stringify({
        ...(playerToken === null ? {} : { playerToken }),
        address,
        // A link sends nothing new, so Cosmic Jump's request is as it was.
        ...(purpose === "session" ? { purpose } : {}),
      }),
    });
    if (status !== 200) return null;
    return body;
  }

  /** The signature, for the server to check. Null when it could not be asked. */
  async walletLink(
    playerToken: string,
    request: WalletLinkRequest,
  ): Promise<WalletLinkResponse | null> {
    const { body, status } = await this.request<WalletLinkResponse>("/wallet/link", {
      method: "POST",
      body: JSON.stringify({ playerToken, ...request }),
    });
    if (status !== 200) return null;
    return body;
  }

  /** Disconnect. Keeps every run, every rank and every point (amendment 7.1.4). */
  async walletUnlink(playerToken: string): Promise<boolean> {
    const { status } = await this.request<WalletState>("/wallet/unlink", {
      method: "POST",
      body: JSON.stringify({ playerToken }),
    });
    return status === 200;
  }

  /* ----------------------------- Yeti sessions (amendment 8.1) */

  /**
   * Signs in: the same signature, answered with a session (amendment 8.1.2).
   *
   * A session is what lets a player climb Yeti Jump again without signing
   * again, and what makes their runs theirs on a second device - the runs
   * belong to the address, and the session is how the server knows the
   * address is this player's.
   */
  async walletSession(
    playerToken: string,
    request: WalletLinkRequest,
  ): Promise<WalletSessionResponse | null> {
    const { body, status } = await this.request<WalletSessionResponse>("/wallet/session", {
      method: "POST",
      body: JSON.stringify({ playerToken, ...request }),
    });
    if (status !== 200) return null;
    return body;
  }

  /**
   * Whether the stored token is still signed in. Null means the server has no
   * session routes at all, which is a server built before Y1.
   */
  async sessionState(): Promise<WalletSessionState | null> {
    const { body, status } = await this.request<WalletSessionState>("/wallet/session");
    if (status !== 200) return null;
    return body;
  }

  /** Signs out this device. Every run stays where it is (amendment 8.1.4). */
  async endSession(): Promise<boolean> {
    const { status } = await this.request<WalletSessionState>("/wallet/session/end", {
      method: "POST",
      body: JSON.stringify({}),
    });
    return status === 200;
  }

  /**
   * One of Yeti Jump's three height boards (amendment 8.2.2). Public: no
   * session, no code, nothing of the reader's.
   */
  async yetiBoard(window: YetiBoardWindow): Promise<YetiBoardResponse | null> {
    const { body, status } = await this.request<YetiBoardResponse>(
      `/yeti/leaderboard?window=${encodeURIComponent(window)}`,
    );
    if (status !== 200) return null;
    return body;
  }

  /**
   * One wallet's public profile (amendment 8.5). Public: no session, no code,
   * nothing of the reader's, and nothing on it writes.
   *
   * A wallet that has never played is answered with a profile, not a 404, so
   * null here means the server could not be reached or refused the address.
   */
  async yetiProfile(address: string): Promise<YetiProfileResponse | null> {
    const { body, status } = await this.request<YetiProfileResponse>(
      `/yeti/profile/${encodeURIComponent(address)}`,
    );
    if (status !== 200) return null;
    return body;
  }

  /* ------------------------------ minting a badge (amendment 8 §8.8.10) */

  /**
   * Asks the server whether this wallet may mint a badge, and for the
   * transaction if it may.
   *
   * **The answer is the whole call, described in data**: a target and a list
   * of typed arguments. Nothing about the contract is in this file or in any
   * other the client builds - not a package id, not a module name, not a
   * function name, not an argument order - so there is no branch here for
   * which badge is being minted and nothing in the bundle differs between
   * them (§8.7.1).
   *
   * `slot` comes from the cabinet the server sent, never from a list held
   * here.
   */
  async yetiMintNote(slot: string): Promise<YetiMintNoteResponse | null> {
    const { body, status } = await this.request<YetiMintNoteResponse>("/yeti/badges/note", {
      method: "POST",
      body: JSON.stringify({ slot }),
    });
    if (status !== 200) return null;
    return body;
  }

  /**
   * Re-reads the chain for this wallet's own badges, after a mint.
   *
   * It needs this wallet's own session, so nobody else can make the server
   * go and ask a public node.
   */
  async yetiRefresh(): Promise<YetiProfileResponse | null> {
    const { body, status } = await this.request<YetiProfileResponse>("/yeti/badges/refresh", {
      method: "POST",
      body: JSON.stringify({}),
    });
    if (status !== 200) return null;
    return body;
  }
}
