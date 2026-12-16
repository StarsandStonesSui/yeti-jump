/**
 * Which Sui network a page's wallet talks to (amendment 8 §8.9.5).
 *
 * **Cosmic Jump is on Testnet, and that is a constant.** Yeti Jump's network
 * is the server's setting, `COSMIC_JUMP_YETI_NETWORK`, which the server writes
 * into the Yeti pages it serves as
 *
 *   <meta name="cosmic-jump:yeti-network" content="mainnet">
 *
 * so that switching Yeti Jump to Mainnet, and back again in an emergency, is a
 * setting and a restart rather than a new build. A page with no such tag - any
 * Cosmic Jump page, a dev server, the built file read straight off disk - is
 * on Testnet, so Mainnet is never anybody's default.
 */
export type SuiNetwork = "testnet" | "mainnet";

/** Cosmic Jump's wallet link, which no Yeti setting moves. */
export const COSMIC_NETWORK: SuiNetwork = "testnet";

export const YETI_NETWORK_META = "cosmic-jump:yeti-network";

/** The network the server said this Yeti page is on. */
export const yetiNetwork = (doc: Document | undefined = globalThis.document): SuiNetwork => {
  const said = doc?.querySelector(`meta[name="${YETI_NETWORK_META}"]`)?.getAttribute("content");
  return said === "mainnet" ? "mainnet" : "testnet";
};

/** The public node for a network, over gRPC (never JSON-RPC). */
export const nodeFor = (network: SuiNetwork): string => `https://fullnode.${network}.sui.io:443`;

/** "Testnet" or "Mainnet", for a sentence. */
export const networkName = (network: SuiNetwork): string =>
  network === "mainnet" ? "Mainnet" : "Testnet";
