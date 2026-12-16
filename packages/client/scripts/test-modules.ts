/**
 * The browser suite's one module, for a run against a production build
 * (Phase 3H, milestone 1).
 *
 * The specs import the simulation and its test helpers by **source path** -
 * `/src/scene/coreForTests.ts`, `/@fs/<absolute>/packages/core/test/autopilot.ts`
 * and so on - which works because the dev server transforms TypeScript as it
 * is asked for it. A production `dist` has no such thing: there is no
 * `/src` and nothing can compile a `.ts` on the way out.
 *
 * So this file is built once into a single ES module and the production
 * server answers **every** `.ts` request with it (see `static.ts`). It
 * exports the union of what those imports need, which is why one file can
 * stand in for five paths - and why the specs see exactly one copy of the
 * simulation, rather than a different instance per path.
 *
 * It is never part of the client bundle and never published: the build writes
 * it to `dist-test/`, which is gitignored, and the server mounts it only when
 * `COSMIC_JUMP_TEST_MODULES` is set, which the config refuses in production.
 */

/** The simulation itself, as `packages/core/src/index.ts` and as `coreForTests`. */
export * from "@cosmic-jump/core";
/** The documented test chunk source the golden fixtures were recorded against. */
export * from "../../core/test/source.js";
/** The autopilot, which drives a climb in a test without a player. */
export * from "../../core/test/autopilot.js";
/** The seam report, for the scene specs. */
export * from "../src/scene/seam.js";
