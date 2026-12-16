/**
 * The Summit reveal (amendment 8 §8.9.8, the owner's answer to question 18).
 *
 * Once the first **Mainnet** Summit badge has been minted, the pages describe
 * both badges openly. Until then everything Y1 and Y2 closed stays closed.
 *
 * - **The trigger is the chain's**: the Mainnet registry's own
 *   `summit_minted` going above zero. Read with the cabinet's five-minute
 *   cache, and never more often.
 * - **It latches.** The first time a read says more than zero, the moment is
 *   written to the database and the chain is never asked again. A node that is
 *   down cannot take a reveal back, and nothing can make the secret return.
 * - **Only Mainnet counts.** Testnet's registry already says 2, from Y2's own
 *   test mints; a Testnet server never reads it for this.
 * - **`COSMIC_JUMP_YETI_REVEAL=off`** holds the secret even after a mint, for
 *   an emergency such as a badge minted in error. There is no `on`.
 */
import { YetiState } from "./yetiState.js";

/** How many Summit badges a registry has minted, or a rejected promise. */
export type SummitCount = () => Promise<number>;

export type RevealSetting = "auto" | "off";

export const revealSettingFrom = (value: string | undefined | null): RevealSetting => {
  const said = (value ?? "").trim().toLowerCase();
  if (said === "" || said === "auto") return "auto";
  if (said === "off") return "off";
  throw new Error(`COSMIC_JUMP_YETI_REVEAL must be "auto" or "off", not "${value}"`);
};

/** The latch's name in `yeti_state`. Mainnet's, because only Mainnet counts. */
export const REVEAL_KEY = "summit_revealed_at:mainnet";

/** How long between two reads of the registry. The cabinet's own cache time. */
export const REVEAL_READ_MS = 5 * 60 * 1000;

export class SummitReveal {
  private lastRead = Number.NEGATIVE_INFINITY;
  private reading: Promise<void> | null = null;

  constructor(
    private readonly state: YetiState,
    /** Null on Testnet, or with no Mainnet contract: then nothing reveals. */
    private readonly count: SummitCount | null,
    private readonly setting: RevealSetting = "auto",
    private readonly now: () => number = Date.now,
  ) {}

  /** Whether the pages may describe the Summit badge. Never touches the chain. */
  revealed(): boolean {
    if (this.setting === "off") return false;
    return this.state.get(REVEAL_KEY) !== null;
  }

  /**
   * Reads the registry if it is time to, and latches on a count above zero.
   *
   * Never throws, and never waits on a read already in flight: a page being
   * served does not wait for the chain, it uses what is known.
   */
  async check(): Promise<boolean> {
    if (this.revealed() || this.setting === "off" || this.count === null) return this.revealed();
    const at = this.now();
    if (this.reading === null && at - this.lastRead >= REVEAL_READ_MS) {
      this.lastRead = at;
      const count = this.count;
      this.reading = (async () => {
        try {
          if ((await count()) > 0) this.state.setOnce(REVEAL_KEY, String(this.now()));
        } catch {
          // A failed read changes nothing, and is tried again in five minutes.
        } finally {
          this.reading = null;
        }
      })();
      await this.reading;
    }
    return this.revealed();
  }
}

/**
 * The real count, over gRPC: the registry object's own `summit_minted`.
 *
 * Read from the object's BCS. Only the fields up to the count are parsed, so
 * the same reader works whatever later fields a version adds (Y3's `version`
 * is one).
 */
export const chainSummitCount = (network: "testnet" | "mainnet", baseUrl: string, registryId: string): SummitCount => {
  let client: {
    core: {
      getObject(input: { objectId: string; include: { content: true } }): Promise<{
        object: { content: Uint8Array } | null;
      }>;
    };
  } | null = null;
  return async () => {
    const [{ SuiGrpcClient }, { bcs }] = await Promise.all([
      import("@mysten/sui/grpc"),
      import("@mysten/sui/bcs"),
    ]);
    client ??= new SuiGrpcClient({ network, baseUrl }) as unknown as typeof client;
    const { object } = await (client as NonNullable<typeof client>).core.getObject({
      objectId: registryId,
      include: { content: true },
    });
    if (object === null) throw new Error("no such registry");
    const prefix = bcs.struct("BadgeRegistryPrefix", {
      id: bcs.Address,
      domain: bcs.Address,
      minted: bcs.struct("Table", { id: bcs.Address, size: bcs.u64() }),
      keys: bcs.vector(bcs.vector(bcs.u8())),
      climber_minted: bcs.u64(),
      summit_minted: bcs.u64(),
    });
    const parsed = prefix.parse(object.content);
    return Number(parsed.summit_minted);
  };
};
