/**
 * The signing page (Y3, amendment 8 §8.9.3): where it lives, and what its
 * record will and will not accept.
 */
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { applyUpdate, newRecord, type LaunchRecord } from "../signer/record.js";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const ID = (n: string) => `0x${n.repeat(64).slice(0, 64)}`;
const DIGEST = "9xMgEzQEJ8xzjY6HKZsjLDh8djLgyDmmCm5uDPDmn6cF";
const DIGEST_2 = "9vKKTMLp2nb7H26n5Fpo1F8CZSEg9K1z5T5yAtsMfwdZ";
const COST = { computation: "1", storage: "2", rebate: "0", net: "3" };

const fresh = (): LaunchRecord =>
  applyUpdate(
    newRecord({
      network: "mainnet",
      rehearsal: false,
      ownerAddress: ID("8"),
      chainIdentifier: "4btiuiMPvEENsttpZC7CZ53DruC3MAgfznDbASZ7DR6S",
      buildDigest: "a".repeat(64),
      eligibilityPublicKey: "b".repeat(64),
      walrus: { epochs: 53, numShards: 1000, aggregator: "https://a.example", uploadRelay: "https://r.example", maxTipMist: 1 },
    }),
    {
      kind: "encoded",
      blobs: {
        climber: { blobId: "dUu7q6NpK8IbURkRIgXIjhWNmCOfHTsDbF0Du1Pc0HQ", nonce: "AAAA", size: 10 },
        summit: { blobId: "sXsYTHpq7x7MpcZkyw-PCybu50VoQtoqx10RUEyZqGc", nonce: "AAAA", size: 11 },
      },
    },
  );

describe("where the signing page lives", () => {
  it("is never in the server's image", () => {
    const ignored = readFileSync(`${ROOT}.dockerignore`, "utf8").split(/\r?\n/);
    expect(ignored).toContain("tools/badges/signer/");
    expect(ignored).toContain(".yeti-badge-key-mainnet");
  });

  it("is not part of the game's build", () => {
    const client = readdirSync(`${ROOT}packages/client/src`, { recursive: true }) as string[];
    expect(client.some((name) => name.includes("signer"))).toBe(false);
    const viteConfig = readFileSync(`${ROOT}packages/client/vite.config.ts`, "utf8");
    expect(viteConfig).not.toContain("signer");
  });

  it("keeps the Mainnet key out of git", () => {
    const ignored = readFileSync(`${ROOT}.gitignore`, "utf8").split(/\r?\n/);
    expect(ignored).toContain(".yeti-badge-key-mainnet");
  });
});

describe("the launch record", () => {
  it("takes the five steps in order, each once", () => {
    let record = fresh();
    expect(() => applyUpdate(record, { kind: "step", step: "publish", state: "sent", digest: DIGEST })).toThrow(
      /before it/,
    );
    record = applyUpdate(record, { kind: "step", step: "registerClimber", state: "sent", digest: DIGEST });
    record = applyUpdate(record, {
      kind: "step",
      step: "registerClimber",
      state: "done",
      digest: DIGEST,
      cost: COST,
      result: { blobObjectId: ID("1") },
    });
    expect(record.blobs.climber?.blobObjectId).toBe(ID("1"));
    expect(() => applyUpdate(record, { kind: "step", step: "registerClimber", state: "sent", digest: DIGEST_2 })).toThrow(
      /done once/,
    );
  });

  it("records only the transaction that was sent", () => {
    let record = applyUpdate(fresh(), { kind: "step", step: "registerClimber", state: "sent", digest: DIGEST });
    expect(() =>
      applyUpdate(record, { kind: "step", step: "registerClimber", state: "done", digest: DIGEST_2, cost: COST, result: {} }),
    ).toThrow();
    expect(() => applyUpdate(record, { kind: "step", step: "registerClimber", state: "sent", digest: DIGEST_2 })).toThrow(
      /look it up/,
    );
    // A failed one can be tried again.
    record = applyUpdate(record, { kind: "step", step: "registerClimber", state: "failed", digest: DIGEST, cost: COST, error: "x" });
    record = applyUpdate(record, { kind: "step", step: "registerClimber", state: "sent", digest: DIGEST_2 });
    expect(record.steps.registerClimber.digest).toBe(DIGEST_2);
  });

  it("refuses anything that is not an id where an id goes", () => {
    let record = fresh();
    for (const step of ["registerClimber"] as const) {
      record = applyUpdate(record, { kind: "step", step, state: "sent", digest: DIGEST });
    }
    expect(() =>
      applyUpdate(record, {
        kind: "step",
        step: "registerClimber",
        state: "done",
        digest: DIGEST,
        cost: COST,
        result: { blobObjectId: "0xnope" },
      }),
    ).toThrow(/object id/);
    expect(() =>
      applyUpdate(record, { kind: "step", step: "registerClimber", state: "done", digest: "not a digest", cost: COST }),
    ).toThrow();
  });

  it("will not change the pictures once they are registered", () => {
    const record = applyUpdate(fresh(), { kind: "step", step: "registerClimber", state: "sent", digest: DIGEST });
    expect(() =>
      applyUpdate(record, {
        kind: "encoded",
        blobs: {
          climber: { blobId: "dUu7q6NpK8IbURkRIgXIjhWNmCOfHTsDbF0Du1Pc0HQ", nonce: "BBBB", size: 10 },
          summit: { blobId: "sXsYTHpq7x7MpcZkyw-PCybu50VoQtoqx10RUEyZqGc", nonce: "BBBB", size: 11 },
        },
      }),
    ).toThrow(/already registered/);
  });

  it("offers the later steps only once the launch is finished", () => {
    expect(() => applyUpdate(fresh(), { kind: "action", action: "pause", state: "sent", digest: DIGEST })).toThrow(
      /not finished/,
    );
  });
});
