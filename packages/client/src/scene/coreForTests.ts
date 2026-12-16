/**
 * A stable module specifier the browser test suite can import the simulation
 * through. It re-exports and does nothing else: the specs need a path that
 * survives the dev server, and hard-coding an absolute filesystem path into a
 * test makes the suite machine-specific.
 */
export {
  CLEAR_RIGHT,
  FNV_OFFSET_BASIS,
  FORE_CLEAR,
  activeWeapon,
  canFire,
  enemySpan,
  findTarget,
  foldFrame,
  runTape,
  statsOf,
  weaponOf,
} from "@cosmic-jump/core";
