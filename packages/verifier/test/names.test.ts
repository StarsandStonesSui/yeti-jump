/**
 * SuiNS names, and the cache in front of them (amendment 8.3, Y1 milestone 3).
 *
 * **Nothing here touches the network.** The lookup is a function and these
 * tests hand in their own, which is also how the one real lookup is kept to
 * one place: `mainnetNameLookup` builds a gRPC client and asks it for a
 * default name, and everything else - freshness, the fallback, what is
 * written and what is not - is this module's own and is tested here.
 *
 * What is asserted is the amendment's table, line by line: the name when
 * there is one, the shortened address when there is not, the cache's day,
 * the re-read after it, and - the one that matters most - that a **failed**
 * lookup writes nothing, because a network error is not evidence that
 * somebody has no name.
 */
import { shortAddress } from "@cosmic-jump/shared";
import { describe, expect, it } from "vitest";
import { Store } from "../src/db.js";
import { NAME_CACHE_MS, SuiNames, addressesOnly } from "../src/names.js";
import { Clock } from "./helpers.js";

const A = `0x${"a".repeat(64)}`;
const B = `0x${"b".repeat(64)}`;

/** A lookup that counts its calls, so a cache hit can be told from a miss. */
const lookupOf = (answers: Record<string, string | null | "fail">) => {
  const asked: string[] = [];
  const lookup = async (address: string): Promise<string | null> => {
    asked.push(address);
    const answer = answers[address];
    if (answer === "fail") throw new Error("the node is down");
    return answer ?? null;
  };
  return { asked, lookup };
};

const fixture = (answers: Record<string, string | null | "fail">) => {
  const store = new Store(":memory:");
  const clock = new Clock();
  const { asked, lookup } = lookupOf(answers);
  return { store, clock, asked, names: new SuiNames(store, lookup, clock.now) };
};

describe("SuiNS names", () => {
  it("shows the default name an address holds", async () => {
    const { names } = fixture({ [A]: "climber.sui" });
    expect(await names.namesFor([A])).toEqual(
      new Map([[A, { name: "climber.sui", named: true }]]),
    );
  });

  it("shows the shortened address for a wallet with no name", async () => {
    const { names } = fixture({ [A]: null });
    expect(await names.namesFor([A])).toEqual(
      new Map([[A, { name: shortAddress(A), named: false }]]),
    );
  });

  it("asks once a day, and no more", async () => {
    const { names, asked, clock } = fixture({ [A]: "climber.sui" });
    await names.namesFor([A]);
    clock.advance(NAME_CACHE_MS - 1);
    const second = await names.namesFor([A]);
    expect(asked).toEqual([A]);
    expect(second.get(A)).toEqual({ name: "climber.sui", named: true });
  });

  it("reads it again once the day is up, and shows the new name", async () => {
    const store = new Store(":memory:");
    const clock = new Clock();
    let answer: string | null = "old.sui";
    const names = new SuiNames(store, async () => answer, clock.now);

    expect((await names.namesFor([A])).get(A)?.name).toBe("old.sui");
    answer = "new.sui";
    clock.advance(NAME_CACHE_MS - 1);
    expect((await names.namesFor([A])).get(A)?.name).toBe("old.sui");
    clock.advance(2);
    expect((await names.namesFor([A])).get(A)?.name).toBe("new.sui");
  });

  it("remembers that an address has no name, rather than asking every time", async () => {
    const { names, asked, clock } = fixture({ [A]: null });
    await names.namesFor([A]);
    clock.advance(NAME_CACHE_MS / 2);
    await names.namesFor([A]);
    // "Looked, and this address has none" is a fact worth caching.
    expect(asked).toEqual([A]);
  });

  it("does not cache a lookup that failed", async () => {
    const { names, store, asked, clock } = fixture({ [A]: "fail" });
    expect((await names.namesFor([A])).get(A)).toEqual({
      name: shortAddress(A),
      named: false,
    });
    // Nothing written: a network error is not evidence that somebody has no
    // name, and caching one would hide a real name for a day.
    expect(store.cachedNames([A]).size).toBe(0);
    clock.advance(1000);
    await names.namesFor([A]);
    expect(asked).toEqual([A, A]);
  });

  it("keeps the other rows' names when one address fails", async () => {
    const { names } = fixture({ [A]: "fail", [B]: "lofi.sui" });
    const found = await names.namesFor([A, B]);
    expect(found.get(A)).toEqual({ name: shortAddress(A), named: false });
    expect(found.get(B)).toEqual({ name: "lofi.sui", named: true });
  });

  it("answers every address it was asked about, once each", async () => {
    const { names, asked } = fixture({ [A]: "one.sui", [B]: null });
    const found = await names.namesFor([A, B, A, ""]);
    expect([...found.keys()].sort()).toEqual([A, B].sort());
    expect(asked).toEqual([A, B]);
  });

  it("ignores a name that is not a plain name", async () => {
    // It cannot happen - the registry issues domain names - and it arrives
    // over the network from a system this repository does not own, so a row
    // loses its decoration rather than rendering whatever was sent.
    const { names } = fixture({ [A]: "<script>alert(1)</script>" });
    expect((await names.namesFor([A])).get(A)).toEqual({
      name: shortAddress(A),
      named: false,
    });
  });

  it("the resolver every unit test uses looks nothing up", async () => {
    expect(await addressesOnly.namesFor([A])).toEqual(
      new Map([[A, { name: shortAddress(A), named: false }]]),
    );
  });
});
