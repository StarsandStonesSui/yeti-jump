/**
 * What the server writes into the Yeti pages as it serves them (amendment 8
 * §8.9.5 and §8.9.8).
 *
 * Three things, and only on the Yeti pages - Cosmic Jump's are served from
 * disk exactly as they are:
 *
 * - **the network**, as `<meta name="cosmic-jump:yeti-network">`, which the
 *   page's wallet code reads (`packages/client/src/network.ts`);
 * - **the notice line**, replaced between `<!-- yeti:notice -->` and
 *   `<!-- /yeti:notice -->` with the Mainnet line when Yeti Jump is on
 *   Mainnet;
 * - **the two badges, described**, at `<!-- yeti:badges -->` on the landing
 *   page, once the first Mainnet Summit badge has been minted. Before that
 *   nothing is written there, so the bundle, the HTML on disk and the served
 *   page all say nothing about the second badge.
 */
import type { YetiPage } from "./static.js";

export const YETI_NETWORK_META = "cosmic-jump:yeti-network";

export interface YetiPageFacts {
  readonly network: "testnet" | "mainnet";
  /** Whether the Summit badge may be described now. Must not wait on the chain. */
  readonly revealed: () => boolean;
  /** The Summit badge's own words, from `Badges` - the only place they live. */
  readonly summit: () => { name: string; how: string; art: string };
  /** The same for the first badge. */
  readonly climber: () => { name: string; how: string; art: string };
}

const escape = (text: string): string =>
  text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

/** The Mainnet notice (§8.9.5), in the same two places as the Testnet one. */
export const MAINNET_NOTICE =
  '<p class="testnet-note mainnet-note">\n' +
  "  <strong>Yeti Jump is live on Sui Mainnet.</strong> Badges minted here are real, and they\n" +
  "  stay in the wallet that earned them. Badges minted on Sui Testnet before launch were\n" +
  "  test badges and do not count.\n" +
  "</p>";

const NOTICE = /<!-- yeti:notice -->[\s\S]*?<!-- \/yeti:notice -->/;
const BADGES = "<!-- yeti:badges -->";

const badgeBlock = (facts: YetiPageFacts): string => {
  const one = (badge: { name: string; how: string; art: string }): string =>
    `    <li class="yeti-badge">\n` +
    `      <img src="${escape(badge.art)}" alt="" width="96" height="96" loading="lazy" />\n` +
    `      <strong>${escape(badge.name)}</strong>\n` +
    `      <span>${escape(badge.how)}</span>\n` +
    `    </li>\n`;
  return (
    `<div class="yeti-badges">\n` +
    `  <p class="eyebrow dark">The badges</p>\n` +
    `  <ul class="yeti-badge-list">\n` +
    one(facts.climber()) +
    one(facts.summit()) +
    `  </ul>\n` +
    `</div>`
  );
};

export const yetiPageTransform =
  (facts: YetiPageFacts) =>
  (html: string, page: YetiPage): string => {
    let out = html.replace(
      /<head>/i,
      `<head>\n    <meta name="${YETI_NETWORK_META}" content="${facts.network}" />`,
    );
    if (facts.network === "mainnet") out = out.replace(NOTICE, MAINNET_NOTICE);
    if (page === "landing" && facts.revealed() && out.includes(BADGES)) {
      out = out.replace(BADGES, badgeBlock(facts));
    }
    return out;
  };
