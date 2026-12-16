/**
 * Run time (amendment 3). Frames are the authoritative measure; this is only
 * how they are shown.
 */
import { TICK_HZ } from "@cosmic-jump/core";

const CENTISECONDS_PER_MINUTE = 6000;

/**
 * mm:ss.ss from a frame count. Computed in integer centiseconds so it cannot
 * drift, and so a whole number of seconds never renders as ".99".
 */
export const formatTime = (frames: number): string => {
  const safe = Number.isFinite(frames) && frames > 0 ? Math.round(frames) : 0;
  const centiseconds = Math.round((safe * 100) / TICK_HZ);
  const minutes = Math.floor(centiseconds / CENTISECONDS_PER_MINUTE);
  const seconds = Math.floor((centiseconds % CENTISECONDS_PER_MINUTE) / 100);
  const rest = centiseconds % 100;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}.${String(
    rest,
  ).padStart(2, "0")}`;
};
