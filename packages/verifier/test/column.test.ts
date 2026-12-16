import { createHash } from "node:crypto";
import { BAND_IDENTITIES, SUMMIT_METRES } from "@cosmic-jump/bands";
import { Column, ROWS_PER_CHUNK, bandIndexForY, chunkOf, runTape } from "@cosmic-jump/core";
import { chunkFromWire } from "@cosmic-jump/shared";
import { describe, expect, it } from "vitest";
import { autoTape } from "../../core/test/helpers.js";
import { ServerColumn } from "../src/column.js";
import { FetchedChunks, deliveredSource } from "./helpers.js";

const seedOf = (n: number | string): Uint8Array =>
  new Uint8Array(createHash("sha256").update(String(n)).digest());

/** A client holding every chunk the server would ever hand it. */
const clientColumn = (column: ServerColumn): Column => new Column(deliveredSource(column));

describe("the column the client is handed", () => {
  it("is the same column the server generated", () => {
    for (let s = 0; s < 12; s += 1) {
      const column = new ServerColumn(seedOf(`same-${s}`));
      const steer = autoTape(deliveredSource(column), 4000);
      const asServer = runTape(column.source, steer);
      const asClient = runTape(deliveredSource(column), steer);

      expect(asClient.traceHash, `seed ${s}`).toBe(asServer.traceHash);
      expect(asClient.metres).toBe(asServer.metres);
      expect(asClient.frames).toBe(asServer.frames);
      expect(asClient.starved).toBe(false);
    }
  });

  it("reaches the same column again when the chunks arrive one at a time", () => {
    const column = new ServerColumn(seedOf("progressive"));
    const steer = autoTape(deliveredSource(column), 4000);

    // A client always has chunk 0 before it can start: it comes back with the
    // run. Everything after that arrives as the climb asks for it.
    const held = new FetchedChunks();
    held.add(column.describe(0) as NonNullable<ReturnType<ServerColumn["describe"]>>);
    let next = 1;
    for (;;) {
      const attempt = runTape(held, steer);
      if (!attempt.starved) {
        expect(attempt.traceHash).toBe(runTape(column.source, steer).traceHash);
        break;
      }
      const wire = column.describe(next);
      expect(wire, `chunk ${next} should exist`).not.toBeNull();
      held.add(wire!);
      next += 1;
    }
    // It really did arrive in pieces, rather than all at once on chunk 0.
    expect(next).toBeGreaterThan(1);
  });
});

describe("what a chunk discloses", () => {
  it("gives chunk 0 one band and no hint that there are others", () => {
    const first = new ServerColumn(seedOf("first")).describe(0);
    expect(first?.bands.map((band) => band.index)).toEqual([0]);
    expect(first?.terminal).toBeUndefined();
    expect(first?.keys).toHaveLength(3);
    for (const key of first?.keys ?? []) expect(key).toMatch(/^[0-9a-f]{32}$/);
  });

  it("never delivers a band above the highest row generated so far", () => {
    const column = new ServerColumn(seedOf("bands"));
    const client = clientColumn(column);

    let highest = -1;
    for (let chunk = 0; chunk < 40; chunk += 1) {
      const wire = column.describe(chunk);
      expect(wire).not.toBeNull();
      for (const band of wire?.bands ?? []) highest = Math.max(highest, band.index);

      // Generating the chunk must not throw, which is the column's own way of
      // saying a band it needed was not delivered.
      client.ensureRow((chunk + 1) * ROWS_PER_CHUNK - 1);
      const topRow = client.rowAt(client.topIndex);
      expect(highest, `after chunk ${chunk}`).toBe(bandIndexForY(topRow.y));
    }
  });

  it("delivers the summit only inside the chunk that holds it", () => {
    const column = new ServerColumn(seedOf("summit"));
    const summitChunk = column.summitChunk;
    expect(summitChunk).toBe(chunkOf(column.summitRowIndex));

    let withTerminal = 0;
    for (let chunk = 0; chunk <= summitChunk; chunk += 1) {
      const wire = column.describe(chunk);
      expect(wire, `chunk ${chunk}`).not.toBeNull();
      if (wire?.terminal) withTerminal += 1;
    }
    expect(withTerminal).toBe(1);

    const last = column.describe(summitChunk);
    expect(last?.terminal).toEqual({
      rowIndex: column.summitRowIndex,
      y: -(SUMMIT_METRES * 10),
    });
    // And nothing exists above it, so a client cannot keep asking.
    expect(column.describe(summitChunk + 1)).toBeNull();
    expect(column.describe(summitChunk + 50)).toBeNull();
  });

  it("sends the summit band with the summit, since nothing else would", () => {
    const column = new ServerColumn(seedOf("starfield"));
    const last = column.describe(column.summitChunk);
    const summitBand = bandIndexForY(-(SUMMIT_METRES * 10));
    expect(last?.bands.map((band) => band.index)).toContain(summitBand);
    const identity = last?.bands.find((band) => band.index === summitBand)?.identity;
    expect(identity?.name).toBe("Starfield");
    expect(identity?.name).toBe(BAND_IDENTITIES[summitBand]?.name);
  });

  it("refuses a chunk index that is not one", () => {
    const column = new ServerColumn(seedOf("bad"));
    expect(column.describe(-1)).toBeNull();
    expect(column.describe(1.5)).toBeNull();
  });
});

describe("a climb that reaches the top", () => {
  it("ends on the summit and scores exactly the summit height", () => {
    // A low summit, so the autopilot can actually reach it in a test.
    const column = new ServerColumn(seedOf("low"), { summitMetres: 300 });
    const source = deliveredSource(column);
    const steer = autoTape(source, 20000);
    const result = runTape(source, steer);

    expect(result.outcome).toBe("summited");
    expect(result.summited).toBe(true);
    expect(result.metres).toBe(300);
    expect(result.starved).toBe(false);
  });

  it("hands the client a terminal row it can convert", () => {
    const column = new ServerColumn(seedOf("low"), { summitMetres: 300 });
    const wire = column.describe(column.summitChunk);
    const data = chunkFromWire(wire!);
    expect(data.terminal).toEqual({ y: -3000, metres: 300 });
  });
});
