/**
 * Which climbs need a signed-in wallet (amendment 8.1.3).
 *
 * **Yeti Jump, and nothing else.** The hackathon entry is the part of the
 * project that is about Sui, and every Yeti run belongs to a wallet, so a
 * climb there begins with a wallet or it does not begin. Cosmic Jump's climbs
 * are untouched: a wallet is optional there and connecting one changes nothing
 * about play (amendment 7.1).
 *
 * It is a list in the code rather than a setting in the environment, for the
 * reason `OPEN_CLIMBS` is one (amendment 6, decision E): which parts of the
 * game need what is a decision worth reading in a diff and worth a test, and
 * it is one line to change.
 *
 * **The two gates are independent**, and Yeti Jump is the one climb that is
 * each way round: `OPEN_CLIMBS` says it needs no invite code, this says it
 * needs a wallet, and the first climb is the other way about. Nothing derives
 * either list from the other, and nothing derives them from `isGuestMode`.
 *
 * **Asked once, at `open`.** Amendment 8.1.3: no later request in a climb
 * asks for a session, so there is no point at which an expiring session can
 * interrupt a climb in progress. The run carries its address from the moment
 * it is opened, which is also what makes the address unforgeable.
 */
import { Mode } from "@cosmic-jump/core";

export const WALLET_CLIMBS: readonly number[] = [Mode.YETI];

/** Whether a climb may only be played by a signed-in wallet. */
export const needsWallet = (climb: number | null | undefined): boolean =>
  climb !== null && climb !== undefined && WALLET_CLIMBS.includes(climb);
