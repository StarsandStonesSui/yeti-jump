/**
 * Carrying a device's stored data across the rename to Cosmic Jump.
 *
 * Browser storage belongs to the address, not to the player: there is no
 * account behind any of it, so what a phone has in `localStorage` is the only
 * copy. The keys were `sui-jump:*` and are now `cosmic-jump:*`, and without
 * this every play-tester would open the renamed game as a brand-new player -
 * a new token, so their personal bests and their board history are no longer
 * theirs; a fresh random nickname; and an invite screen asking for a code
 * again.
 *
 * **The whole old namespace moves, not a list of names.** A fixed list would
 * have had to be remembered and extended, and it would already have been
 * wrong: the remembered character is `sui-jump:character` for the game's own
 * climbs and `sui-jump:character:10` for a guest climb (amendment 6), so the
 * names are not knowable in advance. Every key under the old prefix is
 * carried across instead, which also covers the two sound settings and
 * anything a later build stored before the rename shipped.
 *
 * **It runs once, and it never overwrites.** A key that already has a value
 * under the new name is left alone and its old copy removed: the new value is
 * the newer one, by definition, because nothing writes the old names any more.
 * So a second run has nothing to do, and a player who used the renamed game
 * before an old tab wrote to a stale key does not lose the newer value.
 */

const OLD_PREFIX = "sui-jump:";
const NEW_PREFIX = "cosmic-jump:";

/**
 * Moves every `sui-jump:*` key to `cosmic-jump:*`.
 *
 * Every access is wrapped, the way `sound/engine.ts` wraps its own: a browser
 * that refuses storage - private mode, a blocked origin, cleared site data -
 * must land the player on a working game with defaults, not on a page that
 * threw before it drew a frame. A migration is the least important thing on
 * the page and must be the least able to break it.
 *
 * Returns the number of keys moved, which is what the browser test asserts.
 */
export const migrateStorage = (): number => {
  let moved = 0;
  try {
    // Collected before anything is written: removing keys while iterating
    // `localStorage.key(i)` by index skips entries, because the indices of
    // everything after a removal shift down by one.
    const old: string[] = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (key !== null && key.startsWith(OLD_PREFIX)) old.push(key);
    }

    for (const key of old) {
      try {
        const renamed = `${NEW_PREFIX}${key.slice(OLD_PREFIX.length)}`;
        const value = localStorage.getItem(key);
        // Only an untouched new key is written. `getItem` returning null for
        // the old key means it went away between the scan and here, in which
        // case there is nothing to carry.
        if (value !== null && localStorage.getItem(renamed) === null) {
          localStorage.setItem(renamed, value);
          moved += 1;
        }
        localStorage.removeItem(key);
      } catch {
        // One key that will not move - a quota refusal part-way through - must
        // not strand the rest. The old key stays, so the next load tries again.
      }
    }
  } catch {
    return moved;
  }
  return moved;
};

/* ------------------------- the keys two pages share (amendment 8.1) */

/**
 * The three keys that are read by **both** the game page and the Yeti landing
 * page, and so cannot be spelled twice.
 *
 * Connecting a wallet on `/yeti` has to sign the player in to the game at
 * `/yeti/play` (amendment 8.4): one session, read and written under one name.
 * Two copies of the string would be two sessions the day one of them was
 * mistyped, and the mistake would look like a wallet that would not stay
 * connected.
 *
 * The rest of the game's keys stay where they are read, in the module that
 * reads them. These are here because they are the shared ones.
 */
export const STORAGE_KEYS = {
  /** The anonymous player token (amendment 4.1.11). */
  player: "cosmic-jump:player",
  /** The invite code this device was given (Phase 3H, decision D). */
  invite: "cosmic-jump:invite",
  /**
   * The Yeti wallet session this device holds (amendment 8.1.1). A credential,
   * so it is never put in a URL and never logged; the API sends it in a
   * header.
   */
  yetiSession: "cosmic-jump:yeti-session",
} as const;
