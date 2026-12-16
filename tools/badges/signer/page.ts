/**
 * The signing page (amendment 8 §8.9.3).
 *
 * Every transaction of the Mainnet launch is built here, in the owner's own
 * browser, dry-run with the owner's address and one of the owner's real coins
 * as gas, shown, and then **signed by the owner's wallet**. The page never
 * holds a key and never signs anything itself.
 *
 * It refuses to go on unless all four are true: the node reports this
 * network's chain identifier; the wallet is on this network; the connected
 * address is the owner's; and, for the publish, the package is byte for byte
 * the one the review read.
 */
import "@mysten/dapp-kit-core/web";
import { createDAppKit } from "@mysten/dapp-kit-core";
import { SuiGrpcClient } from "@mysten/sui/grpc";
import { Transaction } from "@mysten/sui/transactions";
import { blobIdFromInt, walrus } from "@mysten/walrus";
import { getWallets } from "@mysten/wallet-standard";
import {
  certifyTransaction,
  hexBytes,
  MODULES,
  publishTransaction,
  registerTransaction,
  setupTransaction,
  SLOTS,
} from "./transactions.js";
import { type DryRun, type Outcome, simulator } from "./simulate.js";
import { REGISTER_STEP, type LaunchRecord, type RecordUpdate, type Slot, type StepName } from "./record.js";

/* ---------------------------------------------------------------- set-up */

interface Config {
  network: "mainnet" | "testnet";
  ownerAddress: string;
  chainIdentifier: string;
  rpcUrl: string;
  buildDigest: string;
  reviewedBuildDigest: string;
  eligibilityPublicKey: string;
  modules: string[];
  dependencies: string[];
  metadata: Record<
    Slot,
    { blobId: string; rootHash: string; nonce: string; blobDigest: string; size: number; encodingType: string }
  >;
  pictures: Record<Slot, string>;
  projectUrl: string;
  rehearsal: boolean;
  rehearsalPublicKey?: string;
  record: LaunchRecord;
}


const token = document.querySelector<HTMLMetaElement>('meta[name="signer-token"]')?.content ?? "";
const api = {
  async config(): Promise<Config> {
    const response = await fetch("/api/config", { headers: { "x-signer-token": token } });
    if (!response.ok) throw new Error(await response.text());
    return (await response.json()) as Config;
  },
  async record(update: RecordUpdate): Promise<LaunchRecord> {
    const response = await fetch("/api/record", {
      method: "POST",
      headers: { "content-type": "application/json", "x-signer-token": token },
      body: JSON.stringify(update),
    });
    if (!response.ok) throw new Error(`The record refused it: ${await response.text()}`);
    return (await response.json()) as LaunchRecord;
  },
};

const config = await api.config();
let record = config.record;
const network = config.network;
const owner = (): string => record.ownerAddress;

const fromBase64 = (text: string): Uint8Array => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
const toBase64 = (bytes: Uint8Array): string => btoa(String.fromCharCode(...bytes));

const client = new SuiGrpcClient({ network, baseUrl: config.rpcUrl }).$extend(
  walrus({
    uploadRelay: { host: record.walrus.uploadRelay, sendTip: { max: record.walrus.maxTipMist } },
    storageNodeClientOptions: { timeout: 60_000 },
  }),
);

/**
 * The rehearsal's wallet (§8.9.10), Testnet only: a Wallet Standard wallet
 * the page cannot tell from a real one, which asks the local server to sign
 * with the Y2 Testnet publisher key. On Mainnet it is never registered, and
 * the server has no route for it.
 */
const rehearsalWallet = {
  id: "cosmic-jump-rehearsal",
  initialize() {
    const address = config.ownerAddress;
    const publicKey = fromBase64(config.rehearsalPublicKey ?? "");
    const chains = ["sui:testnet"] as const;
    const account = {
      address,
      publicKey,
      chains,
      features: ["sui:signTransaction", "sui:signAndExecuteTransaction"] as const,
      label: "Testnet publisher (rehearsal)",
    };
    const sign = async (input: { transaction: { toJSON(): Promise<string> } }) => {
      const tx = Transaction.from(await input.transaction.toJSON());
      const bytes = await tx.build({ client });
      const response = await fetch("/api/rehearsal/sign", {
        method: "POST",
        headers: { "content-type": "application/json", "x-signer-token": token },
        body: JSON.stringify({ bytes: toBase64(bytes) }),
      });
      if (!response.ok) throw new Error("the rehearsal key refused");
      return (await response.json()) as { bytes: string; signature: string };
    };
    const wallet = {
      version: "1.0.0" as const,
      name: "Rehearsal wallet (Testnet)",
      icon: "data:image/svg+xml;base64,PHN2ZyB4bWxucz0naHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmcnIHZpZXdCb3g9JzAgMCAxIDEnPjxyZWN0IHdpZHRoPScxJyBoZWlnaHQ9JzEnIGZpbGw9JyMxZDVmYTMnLz48L3N2Zz4=" as const,
      chains,
      accounts: [account],
      features: {
        "standard:connect": { version: "1.0.0", connect: async () => ({ accounts: [account] }) },
        "standard:events": { version: "1.0.0", on: () => () => {} },
        "sui:signTransaction": { version: "2.0.0", signTransaction: sign },
        "sui:signAndExecuteTransaction": {
          version: "2.0.0",
          signAndExecuteTransaction: async (input: { transaction: { toJSON(): Promise<string> } }) => {
            const signed = await sign(input);
            const result = await client.executeTransaction({
              transaction: fromBase64(signed.bytes),
              signatures: [signed.signature],
              include: { effects: true },
            });
            const outcome = result.Transaction ?? result.FailedTransaction;
            return { ...signed, digest: outcome?.digest ?? "", effects: "" };
          },
        },
      },
    };
    return { unregister: getWallets().register(wallet as never) };
  },
};

const kit = createDAppKit({
  networks: [network],
  defaultNetwork: network,
  createClient: () => new SuiGrpcClient({ network, baseUrl: config.rpcUrl }),
  slushWalletConfig: network === "mainnet" ? { appName: "Yeti Jump badges" } : null,
  walletInitializers: config.rehearsal ? [rehearsalWallet] : [],
  storageKey: `yeti-signer:${network}`,
});
const connectButton = document.createElement("mysten-dapp-kit-connect-button") as HTMLElement & { instance: unknown };
connectButton.instance = kit;
document.getElementById("connect")?.append(connectButton);

/* ------------------------------------------------------------ the checks */

const banner = document.getElementById("network") as HTMLElement;
banner.className = `network ${network}`;
banner.textContent = network === "mainnet" ? "SUI MAINNET: REAL MONEY" : "Sui Testnet: rehearsal";

let chainOk: boolean | null = null;
let shardsOk: boolean | null = null;

const account = () => kit.stores.$connection.get().account ?? null;

const checks = (): { label: string; ok: boolean }[] => {
  const connected = account();
  return [
    { label: `The node says this is Sui ${network === "mainnet" ? "Mainnet" : "Testnet"}`, ok: chainOk === true },
    {
      label: `Your wallet is on sui:${network}`,
      ok: connected !== null && (connected.chains as readonly string[]).includes(`sui:${network}`),
    },
    {
      label: `The connected address is ${owner().slice(0, 10)}…${owner().slice(-6)}`,
      ok: connected !== null && connected.address.toLowerCase() === owner().toLowerCase(),
    },
    {
      label: "The contract is byte for byte the one that was reviewed",
      ok: config.buildDigest === config.reviewedBuildDigest,
    },
  ];
};

/** Whether everything but the build digest holds: enough for every step but the publish. */
const ready = (): boolean => checks().slice(0, 3).every((check) => check.ok);

/* ------------------------------------------------- dry runs and signing */

const { readOutcome, prepare } = simulator(client, owner);

const sui = (mist: bigint): string => `${(Number(mist) / 1e9).toFixed(6)} SUI`;
/** "0x…::display_registry::Display<0x…::summit_yeti::SummitYeti>" → "Display<SummitYeti>". */
const typeLabel = (type: string): string => {
  const open = type.indexOf("<");
  if (open === -1) return type.split("::").slice(-2).join("::");
  const outer = type.slice(0, open).split("::").pop() ?? type;
  const inner = type.slice(open + 1, -1).split("::").pop() ?? "";
  return `${outer}<${inner}>`;
};
const coinName = (type: string): string => (type.endsWith("::sui::SUI") ? "SUI" : type.endsWith("::wal::WAL") ? "WAL" : type);

const describeDry = (dry: DryRun): string => {
  const lines = [
    dry.ok ? "The dry run passed. Nothing was spent." : `The dry run FAILED: ${dry.error ?? "no reason given"}`,
    "",
    `Network fee: ${sui(dry.cost.net)}  (computation ${sui(dry.cost.computation)}, storage ${sui(dry.cost.storage)}, rebate ${sui(dry.cost.rebate)})`,
    "",
    "What changes in your wallet:",
    ...dry.balances.map((change) => `  ${coinName(change.coinType)}: ${(Number(change.amount) / 1e9).toFixed(9)}`),
    "",
    "What it creates, and who holds it:",
    ...dry.created.map(
      (object) =>
        `  ${object.type === "?" ? "a record kept by the network" : typeLabel(object.type)}  →  ${object.owner === owner() ? "you" : object.owner}`,
    ),
  ];
  return lines.join("\n");
};

/**
 * Signs and sends: the wallet signs the exact bytes the dry run checked; the
 * digest is recorded as `sent` **before** the transaction is sent, so a page
 * closed in the middle loses nothing; then it is sent, and its effects read.
 */
const signAndSend = async (
  bytes: Uint8Array,
  mark: (state: "sent", digest: string) => Promise<void>,
): Promise<Outcome> => {
  const signed = await kit.signTransaction({ transaction: toBase64(bytes) });
  const digest = await Transaction.from(signed.bytes).getDigest();
  await mark("sent", digest);
  await client.executeTransaction({
    transaction: fromBase64(signed.bytes),
    signatures: [signed.signature],
  });
  return await settle(digest);
};

/** Waits for a transaction to be final and reads what it did. */
const settle = async (digest: string): Promise<Outcome> => {
  const result = await client.core.waitForTransaction({
    digest,
    include: { effects: true, objectTypes: true, balanceChanges: true },
    timeout: 60_000,
  });
  return (result.Transaction ?? result.FailedTransaction) as unknown as Outcome;
};

const costOf = (dry: DryRun) => ({
  computation: dry.cost.computation.toString(),
  storage: dry.cost.storage.toString(),
  rebate: dry.cost.rebate.toString(),
  net: dry.cost.net.toString(),
});

/* -------------------------------------------------------- the four steps */

interface Step {
  name: StepName;
  title: string;
  what: string;
  creates: string;
  /** Whether it needs the reviewed build. */
  publish?: boolean;
  build(): Promise<Transaction>;
  /** Checks the effects against the card's promise, and returns what to record. */
  verify(dry: DryRun): Promise<Record<string, unknown>>;
}

const typeEnds = (dry: DryRun, suffix: string) => dry.created.filter((object) => object.type.endsWith(suffix));
const mustOwn = (objects: { owner: string }[], who: string, what: string, count = 1): void => {
  if (objects.length !== count || objects.some((object) => object.owner !== who)) {
    throw new Error(`Expected ${count} ${what} held by ${who === "shared" ? "nobody (shared)" : "you"}.`);
  }
};

/**
 * When a picture stops being stored: the start of its end epoch.
 *
 * Counted from the current epoch's start. `first_epoch_start + (e - 1) ×
 * duration` gives that start only on a network whose epochs have always been
 * this long (Testnet's have not: the rehearsal recorded a date in the past),
 * so it is used only when it puts now inside the current epoch, and otherwise
 * the current epoch is taken to start now, which errs early, the safe side.
 */
const expiryOf = (
  staking: { epoch: number | string; epoch_duration: number | string; first_epoch_start: number | string },
  endEpoch: number,
): string => {
  const current = Number(staking.epoch);
  const duration = Number(staking.epoch_duration);
  const guess = Number(staking.first_epoch_start) + (current - 1) * duration;
  const now = Date.now();
  const start = guess <= now && now < guess + duration ? guess : now;
  return new Date(start + (endEpoch - current) * duration).toISOString();
};

/**
 * A Blob as the chain holds it **now**.
 *
 * Not `client.walrus.getBlobObject`: the Walrus client keeps the objects it
 * has read, so after a certify or a renewal it answers with the Blob as it
 * was. The Mainnet launch found it: the certify succeeded and the page,
 * reading its old copy, said the picture was not certified.
 */
const freshBlob = async (objectId: string) => {
  const { object } = await client.core.getObject({ objectId, include: { json: true } });
  const json = (object as unknown as { json: { blob_id: string; certified_epoch: number | null; storage: { end_epoch: number } } }).json;
  return {
    blobId: blobIdFromInt(BigInt(json.blob_id)),
    certifiedEpoch: json.certified_epoch ?? null,
    endEpoch: Number(json.storage.end_epoch),
  };
};

/** What the upload produced, held in memory between steps 1 and 2. */
const certificates: Partial<Record<Slot, unknown>> = {};

const STEP_LIST: Step[] = [
  ...SLOTS.map(
    (slot, index): Step => ({
      name: REGISTER_STEP[slot],
      title: `${index + 1}. Pay for the ${slot === "climber" ? "Yeti Climber" : "Summit Yeti"} picture's storage`,
      what:
        `Registers the ${slot === "climber" ? "Yeti Climber" : "Summit Yeti"} badge picture on Walrus for ` +
        `${record.walrus.epochs} epochs (${network === "mainnet" ? "about two years" : "about three days"}), ` +
        "paying the storage in WAL and the upload relay's small tip in SUI. Each picture is its own " +
        "transaction, because the relay reads one tip per transaction.",
      creates: "One Walrus Blob object, not deletable, held by you.",
      async build() {
        const meta = config.metadata[slot];
        return registerTransaction(
          client.walrus,
          owner(),
          {
            blobId: meta.blobId,
            rootHash: fromBase64(meta.rootHash),
            nonce: fromBase64(meta.nonce),
            blobDigest: fromBase64(meta.blobDigest),
            size: meta.size,
          },
          record.walrus.epochs,
        );
      },
      async verify(dry) {
        const blobs = typeEnds(dry, "::blob::Blob");
        mustOwn(blobs, owner(), "Blob object");
        const created = blobs[0]?.id ?? "";
        const blob = await freshBlob(created);
        if (blob.blobId !== config.metadata[slot].blobId) {
          throw new Error("The Blob created is not for this picture.");
        }
        return { blobObjectId: created };
      },
    }),
  ),
  {
    name: "certify",
    title: "3. Certify the pictures",
    what:
      "Records on the chain that Walrus's storage nodes hold both pictures. Press Upload first: it sends the " +
      "pictures to the upload relay and needs no signature. After this step the pictures are public.",
    creates: "Nothing new. Your two Blobs become certified.",
    async build() {
      return certifyTransaction(
        client.walrus,
        owner(),
        SLOTS.map((slot) => {
          const certificate = certificates[slot];
          const blob = record.blobs[slot];
          if (certificate === undefined || blob?.blobObjectId === undefined) {
            throw new Error("Upload the pictures first.");
          }
          return { blobId: blob.blobId, blobObjectId: blob.blobObjectId, certificate };
        }),
      );
    },
    async verify() {
      const staking = await client.walrus.stakingState();
      const blobs = {} as Record<Slot, { endEpoch: number; expiresAt: string; url: string }>;
      for (const slot of SLOTS) {
        const id = record.blobs[slot]?.blobObjectId ?? "";
        // The node can answer with the Blob as it was a moment before the
        // transaction; ask again for up to half a minute.
        let blob = await freshBlob(id);
        for (let tries = 0; blob.certifiedEpoch === null && tries < 10; tries++) {
          await new Promise((wait) => setTimeout(wait, 3_000));
          blob = await freshBlob(id);
        }
        if (blob.certifiedEpoch === null) {
          throw new Error(`The ${slot} picture is not certified.`);
        }
        const endEpoch = blob.endEpoch;
        blobs[slot] = {
          endEpoch,
          // The end epoch is the first one the picture is no longer stored in.
          expiresAt: expiryOf(staking, endEpoch),
          url: `${record.walrus.aggregator}/v1/blobs/${record.blobs[slot]?.blobId ?? ""}`,
        };
      }
      return { blobs };
    },
  },
  {
    name: "publish",
    title: "4. Publish the badge contract",
    what:
      "Publishes the three modules. Their set-up code runs once and makes the registry, the admin capability " +
      "and the publisher. The upgrade capability is sent to you and nothing is called on it, so upgrades stay " +
      "possible under Sui's compatible rules.",
    creates:
      "The package; the BadgeRegistry (shared: nobody owns it); and the AdminCap, the Publisher and the " +
      "UpgradeCap, all held by you. The registry starts with no key, so it refuses every mint until step 5.",
    publish: true,
    async build() {
      return publishTransaction(owner(), config.modules, config.dependencies);
    },
    async verify(dry) {
      const pkg = dry.created.filter((object) => object.type === "package");
      if (pkg.length !== 1) throw new Error("Expected exactly one package.");
      const registry = typeEnds(dry, "::registry::BadgeRegistry");
      mustOwn(registry, "shared", "BadgeRegistry");
      const adminCap = typeEnds(dry, "::registry::AdminCap");
      mustOwn(adminCap, owner(), "AdminCap");
      const publisher = typeEnds(dry, "::package::Publisher");
      mustOwn(publisher, owner(), "Publisher");
      const upgradeCap = typeEnds(dry, "::package::UpgradeCap");
      mustOwn(upgradeCap, owner(), "UpgradeCap");
      return {
        packageId: pkg[0]?.id,
        registryId: registry[0]?.id,
        adminCapId: adminCap[0]?.id,
        publisherObjectId: publisher[0]?.id,
        upgradeCapId: upgradeCap[0]?.id,
      };
    },
  },
  {
    name: "setup",
    title: "5. Accept the key, and create both Displays",
    what:
      `Adds the eligibility key ${config.eligibilityPublicKey.slice(0, 12)}… to the registry, and creates each ` +
      "badge's Display with its Walrus picture and https://cosmicjump.xyz/yeti.",
    creates: "Two Displays (shared), and two DisplayCaps, held by you.",
    async build() {
      const climber = record.images?.climber;
      const summit = record.images?.summit;
      if (climber === undefined || summit === undefined) throw new Error("The pictures are not certified yet.");
      const images = { climber, summit };
      return setupTransaction({
        owner: owner(),
        packageId: record.packageId ?? "",
        registryId: record.registryId ?? "",
        adminCapId: record.adminCapId ?? "",
        publisherObjectId: record.publisherObjectId ?? "",
        eligibilityPublicKey: config.eligibilityPublicKey,
        images,
        projectUrl: config.projectUrl,
      });
    },
    async verify(dry) {
      const displays = {} as Record<Slot, string>;
      const displayCaps = {} as Record<Slot, string>;
      for (const slot of SLOTS) {
        const type = `${record.packageId ?? ""}::${MODULES[slot].module}::${MODULES[slot].type}>`;
        const display = dry.created.filter((object) => object.type.includes("::display_registry::Display<") && object.type.endsWith(type));
        mustOwn(display, "shared", `${slot} Display`);
        const cap = dry.created.filter((object) => object.type.includes("::display_registry::DisplayCap<") && object.type.endsWith(type));
        mustOwn(cap, owner(), `${slot} DisplayCap`);
        displays[slot] = display[0]?.id ?? "";
        displayCaps[slot] = cap[0]?.id ?? "";
      }
      return { displays, displayCaps };
    },
  },
];

/* ------------------------------------------------ the steps for later */

interface Later {
  name: "renew" | "pause" | "resume" | "replaceKey" | "moveCaps" | "changePicture";
  title: string;
  what: string;
  fields?: { id: string; label: string }[];
  build(values: Record<string, string>): Promise<{ tx: Transaction; note: string; result: () => Promise<Record<string, unknown>> }>;
}


const LATER: Later[] = [
  {
    name: "renew",
    title: "Renew the pictures",
    what: "Extends both pictures' storage as far as Walrus allows, without re-uploading. Their addresses do not change.",
    async build() {
      const [staking, system] = await Promise.all([client.walrus.stakingState(), client.walrus.systemState()]);
      const current = Number(staking.epoch);
      // As far ahead as Walrus accepts payment for: its own limit, read live.
      const endEpoch = current + Number(system.future_accounting.length);
      const ends = await Promise.all(
        SLOTS.map(async (slot) => (await freshBlob(record.blobs[slot]?.blobObjectId ?? "")).endEpoch),
      );
      if (ends.every((end) => end >= endEpoch)) {
        throw new Error(`Nothing to renew yet: both pictures are stored to epoch ${endEpoch}, as far ahead as Walrus allows.`);
      }
      const tx = new Transaction();
      tx.setSender(owner());
      SLOTS.forEach((slot, index) => {
        if ((ends[index] ?? 0) < endEpoch) {
          tx.add(client.walrus.extendBlob({ blobObjectId: record.blobs[slot]?.blobObjectId ?? "", endEpoch }));
        }
      });
      return {
        tx,
        note: `to epoch ${endEpoch}`,
        result: async () => {
          const blobs = {} as Record<Slot, { endEpoch: number; expiresAt: string }>;
          for (const slot of SLOTS) {
            const end = (await freshBlob(record.blobs[slot]?.blobObjectId ?? "")).endEpoch;
            blobs[slot] = { endEpoch: end, expiresAt: expiryOf(staking, end) };
          }
          return { blobs };
        },
      };
    },
  },
  ...(["pause", "resume"] as const).map(
    (name): Later => ({
      name,
      title: name === "pause" ? "Pause minting" : "Resume minting",
      what:
        name === "pause"
          ? "Stops every mint at once. Nothing else changes, and Resume undoes it."
          : "Lets minting start again.",
      async build() {
        const tx = new Transaction();
        tx.setSender(owner());
        tx.moveCall({
          target: `${record.packageId ?? ""}::registry::set_paused`,
          arguments: [tx.object(record.registryId ?? ""), tx.object(record.adminCapId ?? ""), tx.pure.bool(name === "pause")],
        });
        return { tx, note: name, result: async () => ({}) };
      },
    }),
  ),
  {
    name: "replaceKey",
    title: "Replace the eligibility key",
    what: "Accepts a new key and stops accepting the old one, in one transaction.",
    fields: [{ id: "key", label: "The new key's public half (64 hex characters)" }],
    async build(values) {
      const key = (values.key ?? "").trim().toLowerCase();
      if (!/^[0-9a-f]{64}$/.test(key)) throw new Error("That is not a 64-character public key.");
      const tx = new Transaction();
      tx.setSender(owner());
      tx.moveCall({
        target: `${record.packageId ?? ""}::registry::add_key`,
        arguments: [tx.object(record.registryId ?? ""), tx.object(record.adminCapId ?? ""), tx.pure.vector("u8", hexBytes(key))],
      });
      tx.moveCall({
        target: `${record.packageId ?? ""}::registry::remove_key`,
        arguments: [
          tx.object(record.registryId ?? ""),
          tx.object(record.adminCapId ?? ""),
          tx.pure.vector("u8", hexBytes(record.eligibilityPublicKey)),
        ],
      });
      return { tx, note: `new key ${key.slice(0, 12)}…`, result: async () => ({ eligibilityPublicKey: key }) };
    },
  },
  {
    name: "moveCaps",
    title: "Move the capabilities",
    what:
      "Sends the UpgradeCap, AdminCap, Publisher, both DisplayCaps and both Blobs to another address of yours, " +
      "such as a hardware wallet. Check the address character by character: this cannot be undone from here.",
    fields: [
      { id: "to", label: "The new address" },
      { id: "again", label: "The new address, again" },
    ],
    async build(values) {
      const to = (values.to ?? "").trim().toLowerCase();
      if (!/^0x[0-9a-f]{64}$/.test(to)) throw new Error("That is not a Sui address.");
      if (to !== (values.again ?? "").trim().toLowerCase()) throw new Error("The two addresses differ.");
      const tx = new Transaction();
      tx.setSender(owner());
      const ids = [
        record.upgradeCapId,
        record.adminCapId,
        record.publisherObjectId,
        record.displayCaps?.climber,
        record.displayCaps?.summit,
        record.blobs.climber?.blobObjectId,
        record.blobs.summit?.blobObjectId,
      ].filter((id): id is string => id !== undefined);
      tx.transferObjects(ids.map((id) => tx.object(id)), to);
      return { tx, note: `to ${to}`, result: async () => ({ ownerAddress: to }) };
    },
  },
  {
    name: "changePicture",
    title: "Change a picture",
    what: "Points one badge's Display at a new picture address.",
    fields: [
      { id: "slot", label: "Which badge: climber or summit" },
      { id: "url", label: "The new picture's https address" },
    ],
    async build(values) {
      const slot = (values.slot ?? "").trim() as Slot;
      if (!SLOTS.includes(slot)) throw new Error("Type climber or summit.");
      const url = (values.url ?? "").trim();
      if (!/^https:\/\//.test(url)) throw new Error("The address must start with https://");
      const type = `${record.packageId ?? ""}::${MODULES[slot].module}::${MODULES[slot].type}`;
      const tx = new Transaction();
      tx.setSender(owner());
      tx.moveCall({
        target: "0x2::display_registry::set",
        typeArguments: [type],
        arguments: [
          tx.object(record.displays?.[slot] ?? ""),
          tx.object(record.displayCaps?.[slot] ?? ""),
          tx.pure.string("image_url"),
          tx.pure.string(url),
        ],
      });
      return { tx, note: `${slot} → ${url}`, result: async () => ({ slot, url }) };
    },
  },
];

/* --------------------------------------------------------------- drawing */

const stepsBox = document.getElementById("steps") as HTMLElement;
const laterBox = document.getElementById("later") as HTMLElement;
const checksBox = document.getElementById("checks") as HTMLElement;

const element = <K extends keyof HTMLElementTagNameMap>(tag: K, text = "", className = ""): HTMLElementTagNameMap[K] => {
  const made = document.createElement(tag);
  if (text !== "") made.textContent = text;
  if (className !== "") made.className = className;
  return made;
};

let busy = false;
/** The last thing that went wrong on each card, kept across redraws. */
const problems = new Map<string, string>();

const drawChecks = (): void => {
  checksBox.replaceChildren(
    ...checks().map((check) => element("li", check.label, check.ok ? "ok" : "no")),
  );
};

const drawStep = (step: Step, index: number): HTMLElement => {
  const state = record.steps[step.name];
  const card = element("section", "", `card ${state.state === "done" ? "done" : ""}`);
  card.append(element("span", state.state, "state"), element("h2", step.title));
  const facts = element("dl");
  facts.append(element("dt", "What it does"), element("dd", step.what));
  facts.append(element("dt", "What it creates"), element("dd", step.creates));
  if (state.digest !== undefined) facts.append(element("dt", "Transaction"), element("dd", state.digest));
  if (state.cost !== undefined) facts.append(element("dt", "It cost"), element("dd", sui(BigInt(state.cost.net))));
  if (state.error !== undefined) facts.append(element("dt", "Why it failed"), element("dd", state.error));
  card.append(facts);
  const problem = problems.get(step.name);
  if (problem !== undefined) card.append(element("p", problem, "warn"));
  if (state.state === "done") return card;

  const previousDone = index === 0 || record.steps[STEP_LIST[index - 1]?.name as StepName].state === "done";
  if (!previousDone) {
    card.append(element("p", "Waiting for the step before it.", "note"));
    return card;
  }
  const output = element(
    "pre",
    step.name === "certify"
      ? "Press Upload. Then the page checks the cost of certifying."
      : "Connect your wallet; the dry run starts when every check passes.",
  );
  card.append(output);

  if (step.name === "certify") {
    const upload = element("button", "Upload the pictures (no signature)");
    upload.addEventListener("click", () => {
      void (async () => {
        busy = true;
        upload.disabled = true;
        try {
          for (const slot of SLOTS) {
            output.textContent = `Uploading the ${slot} picture…`;
            const blob = record.blobs[slot];
            const meta = config.metadata[slot];
            const written = await client.walrus.writeBlobToUploadRelay({
              blobId: meta.blobId,
              blob: fromBase64(config.pictures[slot]),
              nonce: fromBase64(meta.nonce),
              txDigest: record.steps[REGISTER_STEP[slot]].digest ?? "",
              blobObjectId: blob?.blobObjectId ?? "",
              deletable: false,
              encodingType: meta.encodingType as never,
            });
            certificates[slot] = written.certificate;
          }
          output.textContent = "Both pictures are uploaded. Checking the cost of certifying them…";
          busy = false;
          await dryRunInto(step, output, approve);
        } catch (error) {
          output.textContent = `The upload did not work: ${(error as Error).message}. Try again.`;
          upload.disabled = false;
        } finally {
          busy = false;
        }
      })();
    });
    card.append(upload);
  }

  const approve = element("button", "Approve in your wallet");
  approve.disabled = true;
  card.append(approve);
  if (step.publish === true && config.buildDigest !== config.reviewedBuildDigest) {
    output.textContent =
      `LOCKED. The contract built here (${config.buildDigest.slice(0, 16)}…) is not the one that was ` +
      `reviewed (${config.reviewedBuildDigest.slice(0, 16)}…). Nothing will be published.`;
    return card;
  }
  if (ready() && step.name !== "certify") void dryRunInto(step, output, approve);
  return card;
};

const prepared = new Map<string, Uint8Array>();

const dryRunInto = async (step: Step, output: HTMLElement, approve: HTMLButtonElement): Promise<void> => {
  if (!ready()) return;
  try {
    output.textContent = "Dry-running it with your address and one of your own coins…";
    const { bytes, dry } = await prepare(await step.build());
    output.textContent = describeDry(dry);
    if (!dry.ok) return;
    prepared.set(step.name, bytes);
    approve.disabled = false;
    approve.onclick = () => void send(step, output, approve);
  } catch (error) {
    output.textContent = `The dry run could not be made: ${(error as Error).message}`;
  }
};

const send = async (step: Step, output: HTMLElement, approve: HTMLButtonElement): Promise<void> => {
  const bytes = prepared.get(step.name);
  if (bytes === undefined || busy || !ready()) return;
  busy = true;
  approve.disabled = true;
  output.textContent = "Check your wallet, and approve or refuse it there.";
  try {
    problems.delete(step.name);
    const outcome = await signAndSend(bytes, async (state, digest) => {
      record = await api.record({ kind: "step", step: step.name, state, digest });
    });
    await finish(step, outcome);
  } catch (error) {
    problems.set(step.name, `Not recorded as done: ${(error as Error).message}`);
    approve.disabled = false;
  } finally {
    busy = false;
    draw();
  }
};

const finish = async (step: Step, outcome: Outcome): Promise<void> => {
  const read = readOutcome(outcome);
  if (!read.ok) {
    record = await api.record({
      kind: "step",
      step: step.name,
      state: "failed",
      digest: outcome.digest,
      cost: costOf(read),
      error: read.error ?? "failed",
    });
    return;
  }
  const result = await step.verify(read);
  record = await api.record({
    kind: "step",
    step: step.name,
    state: "done",
    digest: outcome.digest,
    cost: costOf(read),
    result,
  });
};

const drawLater = (): void => {
  laterBox.replaceChildren();
  if (record.steps.setup.state !== "done") return;
  laterBox.append(element("h2", "For later"));
  for (const later of LATER) {
    const card = element("section", "", "card");
    card.append(element("h2", later.title), element("p", later.what));
    const inputs = new Map<string, HTMLInputElement>();
    for (const field of later.fields ?? []) {
      const label = element("label", field.label);
      const input = element("input");
      inputs.set(field.id, input);
      card.append(label, input);
    }
    const output = element("pre", "");
    const check = element("button", "Check the cost");
    const approve = element("button", "Approve in your wallet");
    approve.disabled = true;
    let ready: { bytes: Uint8Array; note: string; result: () => Promise<Record<string, unknown>> } | null = null;
    check.addEventListener("click", () => {
      void (async () => {
        try {
          const values = Object.fromEntries([...inputs].map(([id, input]) => [id, input.value]));
          const built = await later.build(values);
          const { bytes, dry } = await prepare(built.tx);
          output.textContent = describeDry(dry);
          if (dry.ok) {
            ready = { bytes, note: built.note, result: built.result };
            approve.disabled = false;
          }
        } catch (error) {
          output.textContent = (error as Error).message;
        }
      })();
    });
    approve.addEventListener("click", () => {
      void (async () => {
        if (ready === null || busy) return;
        busy = true;
        approve.disabled = true;
        const held = ready;
        try {
          const outcome = await signAndSend(held.bytes, async (state, digest) => {
            record = await api.record({ kind: "action", action: later.name, state, digest, note: held.note });
          });
          const read = readOutcome(outcome);
          record = await api.record({
            kind: "action",
            action: later.name,
            state: read.ok ? "done" : "failed",
            digest: outcome.digest,
            cost: costOf(read),
            ...(read.ok ? { result: await held.result() } : { error: read.error ?? "failed" }),
          });
          output.textContent = read.ok ? `Done: ${outcome.digest}` : `It failed: ${read.error ?? ""}`;
        } catch (error) {
          output.textContent = (error as Error).message;
        } finally {
          busy = false;
        }
      })();
    });
    card.append(output, check, approve);
    laterBox.append(card);
  }
};

const draw = (): void => {
  if (busy) return;
  drawChecks();
  stepsBox.replaceChildren(...STEP_LIST.map((step, index) => drawStep(step, index)));
  drawLater();
};

/* ---------------------------------------------------- start, and resume */

/**
 * A step left `sent` by a closed page: look its digest up, and record what
 * happened. Not found means it never reached the chain, which is recorded as
 * failed so it can be approved again.
 */
const resume = async (): Promise<void> => {
  for (const step of STEP_LIST) {
    const held = record.steps[step.name];
    if (held.state !== "sent" || held.digest === undefined) continue;
    let outcome: Outcome;
    try {
      outcome = await settle(held.digest);
    } catch {
      // Not on the chain after a minute's wait: it never arrived.
      record = await api.record({
        kind: "step",
        step: step.name,
        state: "failed",
        digest: held.digest,
        cost: { computation: "0", storage: "0", rebate: "0", net: "0" },
        error: "It was signed but never reached the chain.",
      });
      continue;
    }
    try {
      await finish(step, outcome);
    } catch (error) {
      // On the chain, but its effects are not what the card promised: say so,
      // and leave it `sent` for a person to look at. Never "failed".
      problems.set(step.name, `On the chain as ${held.digest}, but: ${(error as Error).message}`);
    }
  }
};

const start = async (): Promise<void> => {
  try {
    const chain = (await client.core.getChainIdentifier()) as { chainIdentifier?: string } | string;
    const said = typeof chain === "string" ? chain : chain.chainIdentifier;
    chainOk = said === config.chainIdentifier;
  } catch {
    chainOk = false;
  }
  try {
    const system = await client.walrus.systemState();
    shardsOk = Number(system.committee.n_shards) === record.walrus.numShards;
    if (!shardsOk) throw new Error("shards");
  } catch {
    banner.textContent += " — Walrus does not look as expected; stop";
  }
  await resume();
  draw();
  kit.stores.$connection.subscribe(() => draw());
};

await start();
