/**
 * The pace signal (amendment 4.1.10).
 *
 * The server records the wall-clock time of each key request; the replay
 * records the frame at which the column first needed that chunk. Put side by
 * side they say whether the keys arrived at a rate a human climb could produce.
 *
 * Recorded, not enforced, like every signal in spec 6.2. The two shapes it is
 * meant to catch are named in the amendment: a client that fetched every chunk
 * up front, and one whose keys arrived far faster than the implied climb.
 */
import { PREFETCH_CHUNKS, ROCKET_FRAMES, TICK_HZ } from "@cosmic-jump/core";

/**
 * How far ahead of the furthest generated chunk an honest client may be. It
 * holds PREFETCH_CHUNKS ahead of the row the player stands on, and generation
 * itself runs a little ahead of that, so the allowance is the horizon itself.
 */
export const PACE_LEAD_ALLOWANCE = PREFETCH_CHUNKS;

/**
 * The Rocket's allowance (amendment 4.5.4, Phase 3C).
 *
 * A Rocket covers 2,000 px in just over four seconds, which the ordinary
 * two-chunk horizon cannot keep up with, so the client asks for the whole
 * burst at once. **Seven chunks fetched in one frame is exactly the shape
 * this signal is built to catch, and here it is legitimate.**
 *
 * The exemption cannot be forged: the replay knows the frame each Rocket
 * started, because the Rocket is in the simulation and the simulation comes
 * from the tape. A client that claims a Rocket it never picked up fails the
 * replay outright, and there is nothing to exempt.
 *
 * Six chunks of column fit in the burst's fixed 2,000 px at the tightest row
 * spacing a band can place; the lead allowance covers the rest.
 */
export const PACE_BURST_CHUNKS = 6;

/** Clock skew, request queueing and the frame the client issued on. */
export const PACE_TOLERANCE_MS = 2000;

export interface PaceSignals {
  /** Distinct chunks whose keys were fetched. */
  chunksRequested: number;
  /** Chunks the replay generated into. */
  chunksReached: number;
  /** Chunks fetched beyond the furthest one generated. */
  paceLeadChunks: number;
  /**
   * The smallest margin, in ms, between when a key was fetched and the earliest
   * it could honestly have been wanted. Negative means a key arrived before the
   * climb could have asked for it.
   */
  paceSlackMs: number;
  /** Key requests excused because a Rocket was burning (amendment 4.5.4). */
  burstRequests: number;
}

export interface PaceResult {
  signals: PaceSignals;
  flags: string[];
}

export interface PaceInput {
  /** Frame each chunk was first generated into, from the replay. */
  readonly chunkFrames: readonly number[];
  /** Chunk index to the wall-clock ms of the first request for it. */
  readonly keyRequests: ReadonlyMap<number, number>;
  readonly openedAt: number;
  /**
   * The frame each Rocket burst began on, from the replay (amendment 4.5.4).
   * Keys fetched inside a burst are excluded from the slack comparison, and
   * the lead allowance is raised while one is running.
   */
  readonly rocketFrames?: readonly number[];
}

/**
 * The earliest frame of play at which chunk `c` could honestly be wanted: the
 * frame the column reached chunk `c - PREFETCH_CHUNKS`, because that is when a
 * client holding the horizon would first ask for it.
 */
const earliestFrameFor = (chunkFrames: readonly number[], chunk: number): number =>
  chunkFrames[Math.max(0, chunk - PREFETCH_CHUNKS)] ?? 0;

/**
 * Whether a request made at `atMs` after the run opened fell inside a Rocket
 * burst. In wall-clock ms, because that is the only clock a request has.
 *
 * It is generous at both ends by `PACE_TOLERANCE_MS`, for the same reason the
 * slack comparison is: the client issues the burst on the Rocket's first frame
 * but the requests arrive over the next few hundred milliseconds, and the
 * server's clock is not the client's.
 */
const insideBurst = (rocketFrames: readonly number[], sinceOpenMs: number): boolean => {
  for (const frame of rocketFrames) {
    const fromMs = (frame * 1000) / TICK_HZ - PACE_TOLERANCE_MS;
    const toMs = ((frame + ROCKET_FRAMES) * 1000) / TICK_HZ + PACE_TOLERANCE_MS;
    if (sinceOpenMs >= fromMs && sinceOpenMs <= toMs) return true;
  }
  return false;
};

export const pace = (input: PaceInput): PaceResult => {
  const { chunkFrames, keyRequests, openedAt } = input;
  const rocketFrames = input.rocketFrames ?? [];
  const requested = [...keyRequests.keys()].sort((a, b) => a - b);
  const reached = chunkFrames.length;
  const furthestRequested = requested.length === 0 ? -1 : (requested[requested.length - 1] as number);
  const leadChunks = Math.max(0, furthestRequested - (reached - 1));

  let slackMs = Number.POSITIVE_INFINITY;
  let burstRequests = 0;
  for (const chunk of requested) {
    // Chunks the replay never generated into have no frame to compare with.
    // Fetching them is what the lead rule is for.
    if (chunk >= reached) continue;
    const at = keyRequests.get(chunk) as number;
    const sinceOpen = at - openedAt;
    // A Rocket's burst is seven chunks in one frame, which is this signal's
    // own definition of suspicious and is legitimate (amendment 4.5.4). The
    // burst comes from the replay, so it cannot be claimed without being
    // climbed.
    if (insideBurst(rocketFrames, sinceOpen)) {
      burstRequests += 1;
      continue;
    }
    const earliestMs = (earliestFrameFor(chunkFrames, chunk) * 1000) / TICK_HZ;
    const slack = sinceOpen - earliestMs;
    if (slack < slackMs) slackMs = slack;
  }
  if (!Number.isFinite(slackMs)) slackMs = 0;

  // The lead allowance is raised only for a run that really did fly.
  const burstAllowance = rocketFrames.length > 0 ? PACE_BURST_CHUNKS : 0;

  const flags: string[] = [];
  if (
    leadChunks > PACE_LEAD_ALLOWANCE + burstAllowance ||
    slackMs < -PACE_TOLERANCE_MS
  ) {
    flags.push("PACE_MISMATCH");
  }

  return {
    signals: {
      chunksRequested: requested.length,
      chunksReached: reached,
      paceLeadChunks: leadChunks,
      paceSlackMs: Math.round(slackMs),
      /** Requests excused because a Rocket was burning. */
      burstRequests,
    },
    flags,
  };
};
