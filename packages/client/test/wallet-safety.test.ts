/**
 * What the page checks before a wallet is asked to sign (Y3, the
 * wallet-safety review's findings 3 and 13).
 */
import { BADGE_DEPLOYMENTS, type YetiMintCall } from "@cosmic-jump/shared";
import { describe, expect, it } from "vitest";
import { checkMintCall } from "../src/landing/yeti-mint.js";
import { readableChallenge } from "../src/wallet.js";

const NOW = 1_800_000_000_000;
const TESTNET = BADGE_DEPLOYMENTS.testnet as { packageId: string; registryId: string };

const good = (): YetiMintCall => ({
  target: `${TESTNET.packageId}::yeti_climber::mint_yeti_climber`,
  arguments: [
    { kind: "object", value: TESTNET.registryId },
    { kind: "vector_u8", value: "ab".repeat(64) },
    { kind: "u64", value: String(NOW + 300_000) },
    { kind: "object", value: "0x6" },
  ],
});

describe("a mint call the page will hand to a wallet", () => {
  it("is the badge package's mint, with the registry, a signature, an expiry and the clock", () => {
    expect(checkMintCall(good(), "climber", "testnet", NOW)).toBe(true);
  });

  it("is refused for any other package", () => {
    const call = { ...good(), target: `0x${"ab".repeat(32)}::yeti_climber::mint_yeti_climber` };
    expect(checkMintCall(call, "climber", "testnet", NOW)).toBe(false);
  });

  it("is refused for another function in the right package", () => {
    const call = { ...good(), target: `${TESTNET.packageId}::registry::set_paused` };
    expect(checkMintCall(call, "climber", "testnet", NOW)).toBe(false);
  });

  it("is refused when any object but the registry and the clock is passed", () => {
    const call = good();
    const coin = { kind: "object" as const, value: `0x${"cd".repeat(32)}` };
    expect(checkMintCall({ ...call, arguments: [coin, ...call.arguments.slice(1)] }, "climber", "testnet", NOW)).toBe(false);
    expect(checkMintCall({ ...call, arguments: [...call.arguments.slice(0, 3), coin] }, "climber", "testnet", NOW)).toBe(false);
    expect(checkMintCall({ ...call, arguments: [...call.arguments, coin] }, "climber", "testnet", NOW)).toBe(false);
  });

  it("is refused with an expiry far off, or long gone", () => {
    const at = (expiry: number): YetiMintCall => {
      const call = good();
      return { ...call, arguments: [call.arguments[0]!, call.arguments[1]!, { kind: "u64", value: String(expiry) }, call.arguments[3]!] };
    };
    expect(checkMintCall(at(NOW + 16 * 60_000), "climber", "testnet", NOW)).toBe(false);
    expect(checkMintCall(at(NOW - 2 * 60_000), "climber", "testnet", NOW)).toBe(false);
  });

  it("is refused on Mainnet for the Testnet contract, and accepted for Mainnet's own", () => {
    const mainnet = BADGE_DEPLOYMENTS.mainnet;
    expect(mainnet).not.toBeNull();
    // A Testnet call, presented on Mainnet: refused.
    expect(checkMintCall(good(), "climber", "mainnet", NOW)).toBe(false);
    // The same call against the Mainnet package and registry: accepted.
    const call = good();
    const onMainnet: YetiMintCall = {
      ...call,
      target: call.target.replace(TESTNET.packageId, mainnet!.packageId),
      arguments: [{ ...call.arguments[0]!, value: mainnet!.registryId } as never, call.arguments[1]!, call.arguments[2]!, call.arguments[3]!],
    };
    expect(checkMintCall(onMainnet, "climber", "mainnet", NOW)).toBe(true);
    expect(checkMintCall(onMainnet, "climber", "testnet", NOW)).toBe(false);
  });

  it("accepts the other badge's mint in the same package, without naming it", () => {
    const call = { ...good(), target: `${TESTNET.packageId}::another_module::another_mint` };
    expect(checkMintCall(call, "summit", "testnet", NOW)).toBe(true);
    expect(checkMintCall(call, "climber", "testnet", NOW)).toBe(false);
  });
});

describe("a message the page will ask a wallet to sign", () => {
  const address = `0x${"1".repeat(64)}`;
  const signIn = [
    "Yeti Jump - sign in",
    "",
    "Site: cosmicjump.xyz",
    `Address: ${address}`,
    "It is not a transaction, it costs no gas, and it moves nothing.",
  ].join("\n");

  it("is the server's readable sign-in, naming the address just connected", () => {
    expect(readableChallenge(signIn, address)).toBe(true);
  });

  it("is refused when it names another address", () => {
    expect(readableChallenge(signIn, `0x${"2".repeat(64)}`)).toBe(false);
  });

  it("is refused when it is anything else", () => {
    expect(readableChallenge("Transfer all coins", address)).toBe(false);
    expect(readableChallenge(signIn.replace("It is not a transaction", "It is a transaction"), address)).toBe(false);
  });
});
