/**
 * Configuration, and what a production process refuses to start without
 * (Phase 3H, ground rule 3 and milestone 1).
 *
 * The rule is that no secret is in the repository, which means every secret
 * has to arrive from the environment - and a server that fell back to a
 * default when one was missing would be a server that published a public
 * signing key and said so in a warning nobody reads. So in production it
 * stops, and these are the tests that it does.
 */
import { describe, expect, it, vi } from "vitest";
import { REQUIRED_IN_PRODUCTION, loadConfig } from "../src/config.js";

/** Secrets of the right shape. Only this test ever sees them. */
const SECRET = "test-only-server-secret-aaaaaaaaaaaa";
const INVITE = "test-only-invite-bbbbbbbb";
const ADMIN = "test-only-admin-cccccccc";

/** Everything a production start needs, so a test can vary one at a time. */
const PRODUCTION = {
  COSMIC_JUMP_ENV: "production",
  COSMIC_JUMP_SERVER_SECRET: SECRET,
  COSMIC_JUMP_INVITE_CODE: INVITE,
  COSMIC_JUMP_ADMIN_CODE: ADMIN,
};

/**
 * An environment with nothing inherited. `loadConfig` reads `process.env` by
 * default, and a test that let a real one through would pass or fail
 * according to what the machine happened to have set.
 */
const env = (extra: Record<string, string> = {}): NodeJS.ProcessEnv => ({
  COSMIC_JUMP_DB: ":memory:",
  ...extra,
});

describe("configuration", () => {
  it("refuses to start in production with no server secret", () => {
    expect(() => loadConfig(env({ COSMIC_JUMP_ENV: "production" }))).toThrow(
      /COSMIC_JUMP_SERVER_SECRET/,
    );
  });

  it("says how to set what is missing", () => {
    // The owner is not a programmer. The error is the instruction.
    let message = "";
    try {
      loadConfig(env({ COSMIC_JUMP_ENV: "production" }));
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain("fly secrets set");
    expect(message).toContain("COSMIC_JUMP_SERVER_SECRET=...");
    expect(message).toContain("refusing to start");
  });

  it("names every missing setting at once", () => {
    // Not one per deployment. Whatever the required list grows to, a single
    // failed start says all of it.
    const names = [...REQUIRED_IN_PRODUCTION];
    expect(names.length).toBeGreaterThan(0);
    let message = "";
    try {
      loadConfig(env({ COSMIC_JUMP_ENV: "production" }));
    } catch (error) {
      message = (error as Error).message;
    }
    for (const name of names) expect(message).toContain(`COSMIC_JUMP_${name}`);
  });

  it("treats an empty secret as a missing one", () => {
    expect(() =>
      loadConfig(env({ COSMIC_JUMP_ENV: "production", COSMIC_JUMP_SERVER_SECRET: "" })),
    ).toThrow(/COSMIC_JUMP_SERVER_SECRET/);
  });

  it("reads NODE_ENV as well, which is what a container sets", () => {
    expect(() => loadConfig(env({ NODE_ENV: "production" }))).toThrow(/refusing to start/);
  });

  it("starts in production with its secrets set", () => {
    const config = loadConfig(env(PRODUCTION));
    expect(config.production).toBe(true);
    expect(config.serverSecret).toBe(SECRET);
    expect(config.inviteCode).toBe(INVITE);
    expect(config.adminCode).toBe(ADMIN);
  });

  it("refuses to start in production without the invite or admin code", () => {
    // Phase 3H, decisions D and F. A production server with no invite code
    // would be the play-test open to the whole internet, and one with no
    // admin code would have no feedback page at all - both of them silently.
    for (const missing of ["COSMIC_JUMP_INVITE_CODE", "COSMIC_JUMP_ADMIN_CODE"]) {
      const broken: Record<string, string> = { ...PRODUCTION };
      delete broken[missing];
      expect(() => loadConfig(env(broken)), missing).toThrow(new RegExp(missing));
    }
  });

  it("tags runs as play-test unless told plainly otherwise", () => {
    // Decision E. A misspelt value reads as "on", because a play-test run
    // wrongly left out of a launch board is a missing row, and a launch board
    // full of play-test runs is what the tag exists to prevent.
    expect(loadConfig(env()).playtest).toBe(true);
    expect(loadConfig(env({ COSMIC_JUMP_PLAYTEST: "yes-please" })).playtest).toBe(true);
    for (const off of ["0", "false", "off", "OFF"]) {
      expect(loadConfig(env({ COSMIC_JUMP_PLAYTEST: off })).playtest, off).toBe(false);
    }
  });

  it("binds every interface in production and loopback everywhere else", () => {
    // A container is reached over the container network, not over loopback:
    // 127.0.0.1 in production is a server nothing can connect to.
    const live = loadConfig(env(PRODUCTION));
    expect(live.host).toBe("0.0.0.0");
    expect(loadConfig(env()).host).toBe("127.0.0.1");
    // And an explicit setting still wins, in either mode.
    const pinned = loadConfig(
      env({ ...PRODUCTION, COSMIC_JUMP_HOST: "127.0.0.1" }),
    );
    expect(pinned.host).toBe("127.0.0.1");
  });

  it("warns and carries on outside production", () => {
    // A dev run with no secret is the ordinary case, and the warning is the
    // whole of amendment 4's reason for keeping the fallback.
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const config = loadConfig(env());
      expect(config.production).toBe(false);
      expect(config.serverSecret).toContain("development");
      expect(warn).toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it("refuses the test-helper mount in production", () => {
    // It answers every .ts request with a module built from the simulation's
    // test helpers. It exists so the browser suite can run against a
    // production build, and must never be set on a real server.
    expect(() =>
      loadConfig(env({ ...PRODUCTION, COSMIC_JUMP_TEST_MODULES: "/tmp/test-modules.js" })),
    ).toThrow(/TEST_MODULES/);
  });

  it("serves no client unless one is configured", () => {
    // Explicit, so a failed build cannot leave a stale `dist` being served.
    expect(loadConfig(env()).clientDir).toBeNull();
    expect(loadConfig(env({ COSMIC_JUMP_CLIENT_DIR: "/srv/client" })).clientDir).toBe("/srv/client");
  });

  it("takes the port, the database and the summit from the environment", () => {
    const config = loadConfig(
      env({ COSMIC_JUMP_PORT: "8080", COSMIC_JUMP_DB: "/data/sui-jump.db", COSMIC_JUMP_SUMMIT_METRES: "4000" }),
    );
    expect(config.port).toBe(8080);
    expect(config.databasePath).toBe("/data/sui-jump.db");
    expect(config.summitMetres).toBe(4000);
  });

  it("refuses a port that is not a port", () => {
    expect(() => loadConfig(env({ COSMIC_JUMP_PORT: "eighty" }))).toThrow(/COSMIC_JUMP_PORT/);
    expect(() => loadConfig(env({ COSMIC_JUMP_PORT: "70000" }))).toThrow(/COSMIC_JUMP_PORT/);
  });
});

/**
 * Every name a setting has ever had (the rename to Cosmic Jump).
 *
 * This is not politeness about an old spelling. The production secrets on
 * Fly.io are set under the `SUI_JUMP_` names and **cannot be read back**, so
 * the day the rename deploys, the only thing standing between the play-test
 * and a server that refuses to start is that `SUI_JUMP_SERVER_SECRET` is still
 * read. These tests are what say so.
 */
describe("the settings names", () => {
  /** A bare environment, so nothing the machine has set can answer instead. */
  const only = (extra: Record<string, string>): NodeJS.ProcessEnv => ({
    COSMIC_JUMP_DB: ":memory:",
    ...extra,
  });

  const quietly = <T>(run: () => T): T => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      return run();
    } finally {
      warn.mockRestore();
    }
  };

  it("reads all three spellings of a setting", () => {
    for (const name of ["COSMIC_JUMP_SUMMIT_METRES", "SUI_JUMP_SUMMIT_METRES", "STRATA_SUMMIT_METRES"]) {
      const config = quietly(() => loadConfig(only({ [name]: "4321" })));
      expect(config.summitMetres, name).toBe(4321);
    }
  });

  it("prefers the current name, then the one before it", () => {
    // A deployment part-way through moving its secrets has more than one set,
    // and the newest has to win - or setting the new name would change
    // nothing and read as the rename not having worked.
    expect(
      quietly(() =>
        loadConfig(
          only({
            COSMIC_JUMP_SUMMIT_METRES: "100",
            SUI_JUMP_SUMMIT_METRES: "200",
            STRATA_SUMMIT_METRES: "300",
          }),
        ),
      ).summitMetres,
    ).toBe(100);

    expect(
      quietly(() =>
        loadConfig(only({ SUI_JUMP_SUMMIT_METRES: "200", STRATA_SUMMIT_METRES: "300" })),
      ).summitMetres,
    ).toBe(200);
  });

  it("warns about a deprecated name and not about the current one", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      loadConfig(only({ COSMIC_JUMP_SUMMIT_METRES: "4321" }));
      const said = warn.mock.calls.flat().join(" ");
      expect(said).not.toContain("COSMIC_JUMP_SUMMIT_METRES is deprecated");

      warn.mockClear();
      loadConfig(only({ SUI_JUMP_SUMMIT_METRES: "4321" }));
      const aboutSui = warn.mock.calls.flat().join(" ");
      expect(aboutSui).toContain("SUI_JUMP_SUMMIT_METRES is deprecated");
      // The warning is an instruction: it has to name what to set instead.
      expect(aboutSui).toContain("COSMIC_JUMP_SUMMIT_METRES");
    } finally {
      warn.mockRestore();
    }
  });

  it("starts a production server on secrets set under the old names", () => {
    // The Fly.io case, exactly: every secret still under SUI_JUMP_, nothing
    // under the new spelling, and the server must come up rather than refuse.
    const config = quietly(() =>
      loadConfig(
        only({
          SUI_JUMP_ENV: "production",
          SUI_JUMP_SERVER_SECRET: SECRET,
          SUI_JUMP_INVITE_CODE: INVITE,
          SUI_JUMP_ADMIN_CODE: ADMIN,
        }),
      ),
    );
    expect(config.production).toBe(true);
    expect(config.serverSecret).toBe(SECRET);
    expect(config.inviteCode).toBe(INVITE);
    expect(config.adminCode).toBe(ADMIN);
  });

  it("names the new spelling when a secret is missing, whatever the old ones are", () => {
    // The instruction has to point forwards. An operator told to set
    // SUI_JUMP_SERVER_SECRET would be adding to the name being retired.
    let message = "";
    try {
      loadConfig(only({ SUI_JUMP_ENV: "production" }));
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain("COSMIC_JUMP_SERVER_SECRET");
    expect(message).not.toContain("SUI_JUMP_SERVER_SECRET");
  });
});
