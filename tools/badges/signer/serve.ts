/**
 * The signing page's local server (amendment 8 §8.9.3).
 *
 *   pnpm badges:sign              Mainnet: the launch, from the owner's wallet
 *   pnpm badges:sign --testnet    the rehearsal, on Testnet
 *
 * **It runs on this computer and nowhere else.** Bound to 127.0.0.1, so no
 * other machine can reach it.
 *
 * **What it does, and nothing else:** builds the Move package, serves the page,
 * hands the page the eligibility key's **public** half and the two pictures,
 * and writes `tools/badges/mainnet.json`. One route writes; it takes only
 * requests carrying this run's token, from this machine, and checks the shape
 * of what it writes (`record.ts`).
 *
 * **On Mainnet it signs nothing, holds no key and sends nothing to any
 * network.** The owner's wallet signs every transaction, in the browser.
 *
 * **The rehearsal is the one exception, and it is Testnet only.** There the
 * page's wallet is a test wallet that asks this server to sign with the Y2
 * Testnet publisher key (§8.9.10), which is already due to be retired. The
 * route does not exist on Mainnet: it is never registered there.
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { extname, join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { EligibilitySigner } from "@cosmic-jump/verifier/eligibility";
import { build } from "vite";
import { keypairFrom, ROOT, seedFrom } from "../src/keys.js";
import { type LaunchRecord, type Network, applyUpdate, newRecord, SLOT_NAMES } from "./record.js";
import {
  buildContract,
  CHAIN_ID,
  loadPictures,
  OWNER_MAINNET,
  pictureMetadata,
  REVIEWED_BUILD_DIGEST,
  WALRUS,
} from "./settings.js";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const network: Network = process.argv.includes("--testnet") ? "testnet" : "mainnet";
const PORT = Number(process.env.SIGNER_PORT ?? (network === "mainnet" ? 5190 : 5191));

/** The record, beside `testnet.json`. The rehearsal's has its own name. */
const RECORD_FILE = join(
  ROOT,
  "tools/badges",
  network === "mainnet" ? "mainnet.json" : "rehearsal-testnet.json",
);

const fail = (message: string): never => {
  console.error(`\n  ${message}\n`);
  process.exit(1);
};

/* ------------------------------------------------- what the page is handed */

console.log("");
console.log(`  The signing page, on Sui ${network === "mainnet" ? "MAINNET" : "Testnet (rehearsal)"}.`);
console.log("");
console.log("  Building the badge contract...");
const { built, buildDigest } = buildContract(network);
const pictures = loadPictures();
/** The eligibility key's public half. The secret is read, used and dropped here. */
const eligibilityPublicKey = (() => {
  if (network === "testnet") return new EligibilitySigner(seedFrom("eligibility").seed).publicKeyHex;
  const file = join(ROOT, ".yeti-badge-key-mainnet");
  if (!existsSync(file)) fail("There is no Mainnet eligibility key. Run: pnpm badges:keys --mainnet");
  return new EligibilitySigner(seedFrom("eligibilityMainnet").seed).publicKeyHex;
})();

/** The rehearsal's "owner" is the Testnet publisher; the launch's is the owner. */
const rehearsalSigner = network === "testnet" ? keypairFrom("publisher").keypair : null;
const owner = network === "mainnet" ? OWNER_MAINNET : (rehearsalSigner?.toSuiAddress() ?? "");

/**
 * Each picture's Walrus metadata: its blob id, root hash and digest. **Pure
 * computation**, with the shard count given, so nothing is asked of the
 * network. The nonce is fixed once and kept in the record, because the upload
 * relay's tip is paid against it.
 */
const loadRecord = (): LaunchRecord => {
  if (existsSync(RECORD_FILE)) return JSON.parse(readFileSync(RECORD_FILE, "utf8")) as LaunchRecord;
  return newRecord({
    network,
    rehearsal: network === "testnet",
    ownerAddress: owner,
    chainIdentifier: CHAIN_ID[network],
    buildDigest,
    eligibilityPublicKey,
    walrus: WALRUS[network],
  });
};
let record = loadRecord();
if (record.network !== network) fail(`${RECORD_FILE} is for ${record.network}, not ${network}.`);

const metadata = await pictureMetadata(network, pictures, record.walrus.numShards, {
  climber: record.blobs.climber?.nonce,
  summit: record.blobs.summit?.nonce,
});

for (const slot of SLOT_NAMES) {
  const kept = record.blobs[slot];
  if (kept !== undefined && kept.blobId !== metadata[slot].blobId) {
    fail(`The ${slot} picture is not the one already registered. A picture changed after step 1.`);
  }
}
if (record.steps.registerClimber.state === "pending") {
  record = applyUpdate(record, {
    kind: "encoded",
    blobs: Object.fromEntries(
      SLOT_NAMES.map((slot) => [
        slot,
        { blobId: metadata[slot].blobId, nonce: metadata[slot].nonce, size: metadata[slot].size },
      ]),
    ),
  });
}
writeFileSync(RECORD_FILE, `${JSON.stringify(record, null, 2)}\n`);

/* ------------------------------------------------------------- the page */

console.log("  Building the page...");
const outDir = join(HERE, "dist");
await build({
  root: HERE,
  configFile: false,
  logLevel: "warn",
  build: { outDir, emptyOutDir: true, target: "es2022", chunkSizeWarningLimit: 4000 },
});

/** This run's token. Another website open in the owner's browser cannot read it. */
const token = randomBytes(24).toString("hex");

const config = {
  network,
  token,
  ownerAddress: record.ownerAddress,
  chainIdentifier: CHAIN_ID[network],
  rpcUrl: `https://fullnode.${network}.sui.io:443`,
  buildDigest,
  reviewedBuildDigest: REVIEWED_BUILD_DIGEST,
  eligibilityPublicKey,
  modules: built.modules,
  dependencies: built.dependencies,
  metadata,
  pictures: Object.fromEntries(SLOT_NAMES.map((slot) => [slot, pictures[slot].toString("base64")])),
  projectUrl: "https://cosmicjump.xyz/yeti",
  rehearsal: network === "testnet",
  // The rehearsal wallet's public key, so the page's test wallet can name its
  // account. Testnet only; a public key is not a secret anyway.
  ...(rehearsalSigner === null
    ? {}
    : { rehearsalPublicKey: Buffer.from(rehearsalSigner.getPublicKey().toRawBytes()).toString("base64") }),
};

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".wasm": "application/wasm",
  ".svg": "image/svg+xml",
  ".png": "image/png",
};

const send = (response: ServerResponse, status: number, type: string, body: string | Buffer): void => {
  response.writeHead(status, {
    "content-type": type,
    "cache-control": "no-store",
    "x-frame-options": "DENY",
    "content-security-policy":
      "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; " +
      "img-src 'self' data: blob: https:; connect-src 'self' https:; frame-ancestors 'none'; base-uri 'none'",
    "referrer-policy": "no-referrer",
  });
  response.end(body);
};

const readBody = (request: IncomingMessage): Promise<string> =>
  new Promise((resolve, reject) => {
    let body = "";
    request.on("data", (chunk: Buffer) => {
      body += chunk.toString("utf8");
      if (body.length > 1_000_000) reject(new Error("too large"));
    });
    request.on("end", () => resolve(body));
    request.on("error", reject);
  });

/** The writing routes' guard: this machine, this page, this run. */
const trusted = (request: IncomingMessage): boolean => {
  const address = request.socket.remoteAddress ?? "";
  const local = address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1";
  const origin = request.headers.origin ?? "";
  const sameOrigin = origin === "" || origin === `http://127.0.0.1:${PORT}`;
  return local && sameOrigin && request.headers["x-signer-token"] === token;
};

const server = createServer((request, response) => {
  void (async () => {
    const url = new URL(request.url ?? "/", `http://127.0.0.1:${PORT}`);
    try {
      if (request.method === "GET" && url.pathname === "/api/config") {
        if (!trusted(request)) return send(response, 403, "text/plain", "no\n");
        return send(response, 200, "application/json", JSON.stringify({ ...config, record }));
      }
      if (request.method === "POST" && url.pathname === "/api/record") {
        if (!trusted(request)) return send(response, 403, "text/plain", "no\n");
        const next = applyUpdate(record, JSON.parse(await readBody(request)));
        writeFileSync(RECORD_FILE, `${JSON.stringify(next, null, 2)}\n`);
        record = next;
        return send(response, 200, "application/json", JSON.stringify(record));
      }
      if (request.method === "POST" && url.pathname === "/api/rehearsal/sign") {
        // Testnet only. On Mainnet there is no key here to sign with.
        if (rehearsalSigner === null || network !== "testnet") return send(response, 404, "text/plain", "no\n");
        if (!trusted(request)) return send(response, 403, "text/plain", "no\n");
        const { bytes } = JSON.parse(await readBody(request)) as { bytes: string };
        const signed = await rehearsalSigner.signTransaction(new Uint8Array(Buffer.from(bytes, "base64")));
        return send(response, 200, "application/json", JSON.stringify(signed));
      }
      if (request.method !== "GET") return send(response, 405, "text/plain", "no\n");
      const path = url.pathname === "/" ? "/index.html" : url.pathname;
      const file = normalize(join(outDir, path));
      if (!file.startsWith(outDir + sep) || !existsSync(file)) return send(response, 404, "text/plain", "no\n");
      let body: string | Buffer = readFileSync(file);
      if (path === "/index.html") body = body.toString("utf8").replace("__SIGNER_TOKEN__", token);
      return send(response, 200, TYPES[extname(file)] ?? "application/octet-stream", body);
    } catch (error) {
      return send(response, 400, "text/plain", `${(error as Error).message}\n`);
    }
  })();
});

server.listen(PORT, "127.0.0.1", () => {
  const address = `http://127.0.0.1:${PORT}/`;
  console.log("");
  console.log(`  Open ${address} in the browser that has your wallet.`);
  console.log(`  The record is ${RECORD_FILE}`);
  console.log("  Stop it with Ctrl+C. Nothing is lost: every step is recorded as it happens.");
  console.log("");
  if (!process.argv.includes("--no-open") && process.platform === "win32") {
    spawn("cmd", ["/c", "start", "", address], { stdio: "ignore", detached: true }).unref();
  }
});
