/**
 * What the signing page records, and the only changes it may make to it
 * (amendment 8 §8.9.3).
 *
 * `tools/badges/mainnet.json` is the record of the Mainnet launch: every id the
 * owner's transactions created, every digest and every cost. The page never
 * writes it directly. It asks the local server, and the server applies one of
 * the changes below **after checking its shape**, so a page that had gone
 * wrong cannot write anything but well-formed ids into the file the verifier
 * will read its contract from.
 *
 * - **A step is done once.** A done step cannot be sent again, so a second
 *   publish cannot happen by a double click or a reload.
 * - **The four steps go in order.** Step 2 cannot be sent before step 1 is
 *   done, and so on.
 * - **`sent` is written before the wallet is asked**, with the transaction's
 *   digest computed from its bytes, so a page closed in the middle can look
 *   the transaction up on reopening and record whatever happened.
 */
export type Network = "mainnet" | "testnet";
export type Slot = "climber" | "summit";
export const SLOT_NAMES: readonly Slot[] = ["climber", "summit"];

/**
 * Each picture is registered in a transaction of its own: the upload relay
 * reads one tip per transaction, from its first input (found in the Testnet
 * rehearsal, which tried both in one and was refused).
 */
export const STEPS = ["registerClimber", "registerSummit", "certify", "publish", "setup"] as const;
export const REGISTER_STEP: Record<Slot, StepName> = { climber: "registerClimber", summit: "registerSummit" };
export type StepName = (typeof STEPS)[number];

export const ACTIONS = [
  "renew",
  "pause",
  "resume",
  "replaceKey",
  "moveCaps",
  "changePicture",
] as const;
export type ActionName = (typeof ACTIONS)[number];

export type StepState = "pending" | "sent" | "done" | "failed";

export interface Cost {
  computation: string;
  storage: string;
  rebate: string;
  net: string;
}

export interface StepRecord {
  state: StepState;
  digest?: string;
  cost?: Cost;
  at?: string;
  error?: string;
}

export interface BlobRecord {
  blobId: string;
  /** Base64, the nonce the upload relay's tip was paid against. */
  nonce: string;
  size: number;
  blobObjectId?: string;
  endEpoch?: number;
  /** When the storage runs out, ISO. */
  expiresAt?: string;
  url?: string;
}

export interface LaunchRecord {
  network: Network;
  /** True for the Testnet rehearsal, so nobody mistakes its file for the launch's. */
  rehearsal: boolean;
  ownerAddress: string;
  chainIdentifier: string;
  buildDigest: string;
  eligibilityPublicKey: string;
  walrus: {
    epochs: number;
    numShards: number;
    aggregator: string;
    uploadRelay: string;
    maxTipMist: number;
  };
  blobs: Partial<Record<Slot, BlobRecord>>;
  packageId?: string;
  registryId?: string;
  adminCapId?: string;
  publisherObjectId?: string;
  upgradeCapId?: string;
  upgradePolicy: "compatible";
  displays?: Partial<Record<Slot, string>>;
  displayCaps?: Partial<Record<Slot, string>>;
  images?: Partial<Record<Slot, string>>;
  steps: Record<StepName, StepRecord>;
  /** The later steps (renew, pause, …), each time one is used. */
  actions: ({ action: ActionName } & StepRecord & { note?: string })[];
}

const ID = /^0x[0-9a-f]{64}$/;
const DIGEST = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const BLOB_ID = /^[A-Za-z0-9_-]{40,48}$/;
const BASE64 = /^[A-Za-z0-9+/]+=*$/;
const MIST = /^-?\d{1,20}$/;
const HTTPS = /^https:\/\/[A-Za-z0-9.-]+(?::\d+)?\/[A-Za-z0-9/_.-]*$/;

const fail = (why: string): never => {
  throw new Error(why);
};

const isId = (value: unknown): value is string => typeof value === "string" && ID.test(value);
const id = (value: unknown, what: string): string => (isId(value) ? value : fail(`${what} is not an object id`));
const digest = (value: unknown): string =>
  typeof value === "string" && DIGEST.test(value) ? value : fail("not a transaction digest");

const cost = (value: unknown): Cost => {
  const given = value as Partial<Record<keyof Cost, unknown>> | null;
  if (given === null || typeof given !== "object") return fail("no cost");
  const out = {} as Cost;
  for (const key of ["computation", "storage", "rebate", "net"] as const) {
    const part = given[key];
    if (typeof part !== "string" || !MIST.test(part)) fail(`the cost's ${key} is not a number of MIST`);
    out[key] = part as string;
  }
  return out;
};

/** A fresh record, before anything is signed. */
export const newRecord = (input: {
  network: Network;
  rehearsal: boolean;
  ownerAddress: string;
  chainIdentifier: string;
  buildDigest: string;
  eligibilityPublicKey: string;
  walrus: LaunchRecord["walrus"];
}): LaunchRecord => ({
  ...input,
  blobs: {},
  upgradePolicy: "compatible",
  steps: {
    registerClimber: { state: "pending" },
    registerSummit: { state: "pending" },
    certify: { state: "pending" },
    publish: { state: "pending" },
    setup: { state: "pending" },
  },
  actions: [],
});

export type RecordUpdate =
  | { kind: "encoded"; blobs: Record<Slot, { blobId: string; nonce: string; size: number }> }
  | { kind: "step"; step: StepName; state: "sent"; digest: string }
  | {
      kind: "step";
      step: StepName;
      state: "done" | "failed";
      digest: string;
      cost: Cost;
      error?: string;
      result?: Record<string, unknown>;
    }
  | {
      kind: "action";
      action: ActionName;
      state: "sent" | "done" | "failed";
      digest: string;
      cost?: Cost;
      error?: string;
      note?: string;
      result?: Record<string, unknown>;
    };

const slotMap = <T>(value: unknown, each: (item: unknown, slot: Slot) => T): Record<Slot, T> => {
  const given = value as Record<string, unknown> | null;
  if (given === null || typeof given !== "object") return fail("no per-badge values");
  const keys = Object.keys(given).sort();
  if (keys.join(",") !== "climber,summit") fail("per-badge values must be for exactly the two badges");
  return { climber: each(given.climber, "climber"), summit: each(given.summit, "summit") };
};

/**
 * Applies one change, or throws without having changed anything.
 *
 * Returns a new record; the caller writes it.
 */
export const applyUpdate = (record: LaunchRecord, raw: unknown, now: Date = new Date()): LaunchRecord => {
  const update = raw as RecordUpdate;
  if (update === null || typeof update !== "object") return fail("not an update");
  const next: LaunchRecord = JSON.parse(JSON.stringify(record)) as LaunchRecord;
  const at = now.toISOString();

  if (update.kind === "encoded") {
    // Before step 1 only: the nonce is what the tip is paid against, and
    // must not change once a registration exists.
    if (record.steps.registerClimber.state !== "pending") fail("the pictures are already registered");
    next.blobs = slotMap(update.blobs, (item) => {
      const blob = item as { blobId?: unknown; nonce?: unknown; size?: unknown };
      if (typeof blob.blobId !== "string" || !BLOB_ID.test(blob.blobId)) fail("not a blob id");
      if (typeof blob.nonce !== "string" || !BASE64.test(blob.nonce)) fail("not a nonce");
      if (typeof blob.size !== "number" || !Number.isInteger(blob.size) || blob.size <= 0) fail("not a size");
      return { blobId: blob.blobId as string, nonce: blob.nonce as string, size: blob.size as number };
    });
    return next;
  }

  if (update.kind === "step") {
    if (!(STEPS as readonly string[]).includes(update.step)) fail("no such step");
    const index = STEPS.indexOf(update.step);
    const current = record.steps[update.step];
    if (current.state === "done") fail("that step is done, and a step is done once");
    if (index > 0 && record.steps[STEPS[index - 1] as StepName].state !== "done") {
      fail("the step before it is not done");
    }
    const sentDigest = digest(update.digest);
    if (update.state === "sent") {
      if (current.state === "sent" && current.digest !== sentDigest) {
        fail("that step is waiting on another transaction; look it up first");
      }
      next.steps[update.step] = { state: "sent", digest: sentDigest, at };
      return next;
    }
    if (update.state !== "done" && update.state !== "failed") return fail("no such state");
    if (current.state !== "sent" || current.digest !== sentDigest) {
      fail("only the transaction that was sent can be recorded");
    }
    const step: StepRecord = { state: update.state, digest: sentDigest, cost: cost(update.cost), at };
    if (update.state === "failed") {
      step.error = String(update.error ?? "failed").slice(0, 500);
      next.steps[update.step] = step;
      return next;
    }
    applyResult(next, update.step, update.result ?? {});
    next.steps[update.step] = step;
    return next;
  }

  if (update.kind === "action") {
    if (!(ACTIONS as readonly string[]).includes(update.action)) fail("no such action");
    if (record.steps.setup.state !== "done") fail("the launch is not finished");
    const sentDigest = digest(update.digest);
    const entry = {
      action: update.action,
      state: update.state,
      digest: sentDigest,
      at,
      ...(update.cost === undefined ? {} : { cost: cost(update.cost) }),
      ...(update.error === undefined ? {} : { error: String(update.error).slice(0, 500) }),
      ...(update.note === undefined ? {} : { note: String(update.note).slice(0, 300) }),
    };
    const open = next.actions.findIndex((item) => item.digest === sentDigest);
    if (open === -1) {
      if (update.state !== "sent") fail("only a transaction that was sent can be recorded");
      next.actions.push(entry);
    } else {
      if (next.actions[open]?.state !== "sent") fail("that one is recorded already");
      next.actions[open] = entry;
      if (update.state === "done") applyActionResult(next, update.action, update.result ?? {});
    }
    return next;
  }

  return fail("no such update");
};

const applyResult = (next: LaunchRecord, step: StepName, result: Record<string, unknown>): void => {
  if (step === "registerClimber" || step === "registerSummit") {
    const slot: Slot = step === "registerClimber" ? "climber" : "summit";
    const blob = next.blobs[slot] ?? fail("the pictures were never encoded");
    blob.blobObjectId = id(result.blobObjectId, `${slot}'s Blob`);
    return;
  }
  if (step === "certify") {
    const ends = slotMap(result.blobs, (value) => {
      const blob = value as { endEpoch?: unknown; expiresAt?: unknown; url?: unknown };
      if (typeof blob.endEpoch !== "number" || !Number.isInteger(blob.endEpoch)) fail("no end epoch");
      if (typeof blob.expiresAt !== "string" || Number.isNaN(Date.parse(blob.expiresAt))) fail("no expiry");
      if (typeof blob.url !== "string" || !HTTPS.test(blob.url)) fail("not a picture address");
      return blob as { endEpoch: number; expiresAt: string; url: string };
    });
    next.images = {};
    for (const slot of SLOT_NAMES) {
      const blob = next.blobs[slot] ?? fail("no blob");
      Object.assign(blob, ends[slot]);
      next.images[slot] = ends[slot].url;
    }
    return;
  }
  if (step === "publish") {
    next.packageId = id(result.packageId, "the package");
    next.registryId = id(result.registryId, "the registry");
    next.adminCapId = id(result.adminCapId, "the AdminCap");
    next.publisherObjectId = id(result.publisherObjectId, "the Publisher");
    next.upgradeCapId = id(result.upgradeCapId, "the UpgradeCap");
    return;
  }
  next.displays = slotMap(result.displays, (value, slot) => id(value, `${slot}'s Display`));
  next.displayCaps = slotMap(result.displayCaps, (value, slot) => id(value, `${slot}'s DisplayCap`));
};

const applyActionResult = (next: LaunchRecord, action: ActionName, result: Record<string, unknown>): void => {
  if (action === "renew") {
    const ends = slotMap(result.blobs, (value) => {
      const blob = value as { endEpoch?: unknown; expiresAt?: unknown };
      if (typeof blob.endEpoch !== "number" || typeof blob.expiresAt !== "string") fail("no new expiry");
      return blob as { endEpoch: number; expiresAt: string };
    });
    for (const slot of SLOT_NAMES) Object.assign(next.blobs[slot] ?? {}, ends[slot]);
    return;
  }
  if (action === "replaceKey") {
    const key = result.eligibilityPublicKey;
    if (typeof key !== "string" || !/^[0-9a-f]{64}$/.test(key)) fail("not a public key");
    next.eligibilityPublicKey = key as string;
    return;
  }
  if (action === "moveCaps") {
    next.ownerAddress = id(result.ownerAddress, "the new holder");
    return;
  }
  if (action === "changePicture") {
    const slot = result.slot;
    const url = result.url;
    if (slot !== "climber" && slot !== "summit") fail("no such badge");
    if (typeof url !== "string" || !HTTPS.test(url)) fail("not a picture address");
    next.images = { ...(next.images ?? {}), [slot as Slot]: url as string };
  }
};
