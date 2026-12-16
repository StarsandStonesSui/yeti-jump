/**
 * The characters a player may choose between.
 *
 * Choosing one changes nothing but what is drawn. Every character is drawn on
 * the same canvas against the same collision box, which the manifest states
 * once and this module hands to the renderer, so there is no way for a choice
 * of character to move where the player collides. The simulation never learns
 * which character is in play, and the trace hash cannot depend on it.
 *
 * **Which characters are offered does depend on the climb** (amendment 6):
 * a guest climb has a cast of its own, and `choosable` is where that is
 * applied. It is still only about what is offered - a replay can draw any
 * character in any climb, because a stored run says what it was climbed in.
 */
import { Mode, isGuestMode } from "@cosmic-jump/core";

export interface CharacterSpec {
  readonly id: string;
  readonly name: string;
  /**
   * The costume: frog, kangaroo, yeti and so on (amendment 4.7.2, v1.2).
   * Purely cosmetic, never in the tape, and never inferred from the faction
   * or from the id - the manifest states it. Empty for a character the
   * pipeline has no entry for.
   */
  readonly species: string;
  /**
   * The faction this character belongs to, or 0 for none. It is the one thing
   * about a character the simulation ever hears about, because the faction
   * picks the weapon and the weapon changes the run (tape v2, amendment
   * 4.7.4). A character with no faction is not offered.
   *
   * Independent of `species`: at launch all 36 combinations exist, so nothing
   * may treat one as a key for the other.
   */
  readonly faction: number;
  /** Pose name to sprite path, relative to the player directory. Always has "neutral". */
  readonly poses: Readonly<Record<string, string>>;
  /**
   * The topmost solid row of this character's art, in source pixels of the
   * same canvas `box` is given in (amendment 4, v1.4, decision I).
   *
   * Null when the manifest did not state one, and the caller falls back to the
   * collision box's own top. It exists because the Halo is worn above the head
   * and the box is the wrong thing to hang it from: every character overhangs
   * the box, each by a different amount, so a halo placed from the box cut
   * into some heads and floated clear of others.
   */
  readonly artTop: number | null;
  /**
   * Where this character's hand is in each pose that can show a held weapon,
   * and which way it is turned (amendment 4 v1.9's build, decision J).
   *
   * In the same canvas pixels `box` and `artTop` are in, recorded **facing
   * right**; `drawHeldWeapon` mirrors about the canvas's centre line for a
   * climber facing left, because the character sprite itself is never
   * mirrored - it leans instead (`Renderer.drawPlayer`).
   *
   * **A pose with no entry draws no held weapon.** That is the whole of
   * decision J's "where a pose shows no free hand, hide the held weapon in
   * that pose rather than let it float": Millhouse has both hands full in
   * every pose that is not a fall, so he has no entries at all.
   */
  readonly grips: Readonly<Record<string, Grip>>;
  /**
   * The climbs this character is offered in, or null for the game's own
   * climbs (amendment 6, decision C).
   *
   * **Null is the normal case.** A character with no list belongs to Cosmic
   * Jump: the first climb, the Cinder Dominion, and every house climb after
   * them. A list names the climbs this character belongs to *instead*, which
   * is how a guest cast stays inside its own collaboration - Lofi the Yeti
   * carries `[Mode.YETI]`, so he is in Yeti Jump and on no other start
   * screen.
   *
   * It is in the manifest rather than in a list here because which climb a
   * character belongs to is a fact about the character, and the pipeline is
   * where those live (`CHARACTER_CLIMBS`).
   */
  readonly climbs: readonly number[] | null;
}

/** A hand: a point in the pose's art, and the angle the weapon leaves it at. */
export interface Grip {
  readonly x: number;
  readonly y: number;
  /** Degrees, clockwise, because the canvas has y growing downwards. */
  readonly angle: number;
}

export interface CharacterManifest {
  /** The sprite canvas, in source pixels. */
  readonly canvas: { readonly width: number; readonly height: number };
  /** Source pixels per world pixel. */
  readonly scale: number;
  /** Where the collision box sits inside the canvas, in source pixels. */
  readonly box: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
  readonly characters: readonly CharacterSpec[];
}

const KEY = "cosmic-jump:character";

/**
 * Where a climb's remembered character is kept.
 *
 * The game's own climbs share one key, which is the key they have always
 * used, so nothing about Cosmic Jump's memory changes. A guest climb gets a key
 * of its own (amendment 6): its cast is different, so a choice made there is
 * not an answer to "who do you climb as" in Cosmic Jump, and writing it to the
 * shared key would reset the player's real choice every time they visited.
 */
const keyFor = (climb: number): string => (isGuestMode(climb) ? `${KEY}:${climb}` : KEY);

const asNumber = (value: unknown, where: string): number => {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new Error(`${where}: expected a positive number, got ${JSON.stringify(value)}`);
  }
  return value;
};

/**
 * Parses and validates. A malformed manifest throws rather than being patched
 * up: the box it declares is the one thing that must be right, because every
 * character is positioned by it.
 */
export const parseCharacterManifest = (value: unknown): CharacterManifest => {
  if (typeof value !== "object" || value === null) throw new Error("characters.json: expected an object");
  const raw = value as Record<string, unknown>;
  const canvas = (raw.canvas ?? {}) as Record<string, unknown>;
  const box = (raw.box ?? {}) as Record<string, unknown>;
  const list = raw.characters;
  if (!Array.isArray(list)) throw new Error("characters.json: characters must be an array");

  const characters = list.map((entry, index) => {
    const where = `characters[${index}]`;
    const c = entry as Record<string, unknown>;
    if (typeof c.id !== "string" || c.id === "") throw new Error(`${where}: needs an id`);
    const poses = (c.poses ?? {}) as Record<string, unknown>;
    if (typeof poses.neutral !== "string") throw new Error(`${where}: needs a neutral pose`);
    const cleaned: Record<string, string> = {};
    for (const [pose, src] of Object.entries(poses)) if (typeof src === "string") cleaned[pose] = src;
    const faction = typeof c.faction === "number" && Number.isInteger(c.faction) && c.faction >= 0 ? c.faction : 0;
    // Not validated beyond "a finite number": a wrong art top moves a halo a
    // few pixels, and refusing the whole manifest over it would take the
    // character list down with it.
    const artTop = typeof c.artTop === "number" && Number.isFinite(c.artTop) ? c.artTop : null;
    // Not validated beyond "three finite numbers", for the reason `artTop` is
    // not: a wrong grip puts a weapon in the wrong place, and refusing the
    // whole manifest over it would take the character list down with it. A
    // malformed entry is dropped, which is the same as having none - the
    // weapon is simply not drawn in that pose.
    const grips: Record<string, Grip> = {};
    for (const [pose, value] of Object.entries((c.grips ?? {}) as Record<string, unknown>)) {
      const g = value as Record<string, unknown>;
      if (
        typeof g?.x !== "number" ||
        typeof g?.y !== "number" ||
        typeof g?.angle !== "number" ||
        !Number.isFinite(g.x) ||
        !Number.isFinite(g.y) ||
        !Number.isFinite(g.angle)
      ) {
        continue;
      }
      grips[pose] = { x: g.x, y: g.y, angle: g.angle };
    }
    // Absent, or anything that is not a list of whole climb ids, is null:
    // "the game's own climbs". A malformed list must not quietly become an
    // empty one, which would drop the character out of every climb there is.
    const climbs =
      Array.isArray(c.climbs) && c.climbs.every((id) => Number.isInteger(id))
        ? (c.climbs as number[])
        : null;
    return {
      id: c.id,
      name: typeof c.name === "string" && c.name ? c.name : c.id,
      species: typeof c.species === "string" ? c.species : "",
      faction,
      artTop,
      grips,
      climbs,
      poses: cleaned,
    };
  });
  if (characters.length === 0) throw new Error("characters.json: no characters");

  return {
    canvas: { width: asNumber(canvas.width, "canvas.width"), height: asNumber(canvas.height, "canvas.height") },
    scale: asNumber(raw.scale, "scale"),
    box: {
      x: asNumber(box.x, "box.x"),
      y: asNumber(box.y, "box.y"),
      width: asNumber(box.width, "box.width"),
      height: asNumber(box.height, "box.height"),
    },
    characters,
  };
};

export const loadCharacterManifest = async (base = "/player"): Promise<CharacterManifest | null> => {
  try {
    const response = await fetch(`${base}/characters.json`);
    if (!response.ok) return null;
    return parseCharacterManifest(await response.json());
  } catch (error) {
    // No characters delivered yet is the normal case for a fresh checkout; a
    // malformed list is worth saying out loud.
    if (error instanceof Error && !/fetch/i.test(error.message)) console.error(`cosmic-jump: ${error.message}`);
    return null;
  }
};

/**
 * Whether a character is offered in a climb (amendment 6, decision C).
 *
 * Two rules, and no third: a character with climbs of its own is offered in
 * those and nowhere else; a character with none is offered in the game's own
 * climbs and in no guest climb. The second half is what keeps the first draft
 * cast out of Yeti Jump without naming Yeti Jump anywhere.
 */
export const inClimb = (character: CharacterSpec, climb: number): boolean =>
  character.climbs === null ? !isGuestMode(climb) : character.climbs.includes(climb);

/**
 * The characters a player may actually pick, in a given climb.
 *
 * A character with no faction is kept out. It is not deleted - its art is
 * still shipped and still loadable, so nothing is lost - but a climber cannot
 * choose one, because choosing it would put faction 0 in the tape and leave
 * them with no weapon. `tv_head` is in that position until it has new art
 * and a pairing.
 *
 * A character belonging to another climb is kept out too, which is the same
 * kind of rule: its art still ships and a replay can still show it, and what
 * it cannot do is appear on this climb's start screen.
 */
export const choosable = (
  manifest: CharacterManifest,
  climb: number = Mode.CLASSIC,
): readonly CharacterSpec[] =>
  manifest.characters.filter((character) => character.faction > 0 && inClimb(character, climb));

/** A character by id, or null. */
export const characterById = (
  manifest: CharacterManifest,
  id: string,
): CharacterSpec | null => manifest.characters.find((c) => c.id === id) ?? null;

/**
 * Which character a tape's faction was climbed as. Null for faction 0.
 *
 * **This is the fallback, not the answer.** It can only be right while each
 * faction has exactly one character, which v1.2 ends: at 36 combinations a
 * faction has six costumes and this returns whichever comes first. The
 * character id now travels with the submission and is stored with the run
 * (amendment 4.7.2), so this is reached only for runs recorded before that -
 * which is exactly the case it is still correct for, since those runs were
 * climbed when the pairing was one-to-one.
 */
export const characterForFaction = (
  manifest: CharacterManifest,
  faction: number,
): CharacterSpec | null =>
  faction <= 0 ? null : (manifest.characters.find((c) => c.faction === faction) ?? null);

/**
 * The character a stored run should be replayed in: the one it recorded, or
 * the faction's if it recorded none.
 *
 * Both arguments are what the server handed back, so a stored id naming a
 * character that has since been renamed or removed falls through to the
 * faction rather than leaving the replay with nothing to draw.
 */
export const characterForReplay = (
  manifest: CharacterManifest,
  characterId: string,
  faction: number,
): CharacterSpec | null =>
  (characterId === "" ? null : characterById(manifest, characterId)) ??
  characterForFaction(manifest, faction);

/**
 * The character the player last chose, if it still exists and can still be
 * chosen. A character can be renamed, removed or lose its pairing between
 * visits, so a remembered id is a hint, not a promise.
 *
 * **Null when this climb has nobody to offer**, which is new (amendment 6).
 *
 * The fallback below is older than the climbs: a manifest where no character
 * has a faction yet should still draw somebody rather than nothing, which is
 * the same instinct as keeping the primitive when the manifest fails to load
 * at all. What it must never do is **cross a climb**, and for one deploy it
 * did: a browser holding a `characters.json` from before Yeti Jump existed
 * found no cast for climb 10, fell back to the whole list, and put the
 * Secret Agent and his pistol in the hackathon section - faction 5 and all,
 * which is a faction that would then have gone to Yeti Jump's leaderboard.
 *
 * So the fallback is filtered by the climb too. For the game's own climbs
 * that changes nothing at all - a character with no climbs of its own is in
 * every one of them - and for a guest climb it is the difference between
 * "nobody, draw the primitive" and "somebody else's climber with somebody
 * else's weapon". The first is a visible, honest degradation of the kind the
 * renderer is built for; the second is a wrong run.
 */
export const rememberedCharacter = (
  manifest: CharacterManifest,
  climb: number = Mode.CLASSIC,
): CharacterSpec | null => {
  let stored: string | null = null;
  try {
    stored = localStorage.getItem(keyFor(climb));
  } catch {
    // Private windows and blocked site data: the default is still fine.
  }
  const offered = choosable(manifest, climb);
  const pool =
    offered.length > 0 ? offered : manifest.characters.filter((c) => inClimb(c, climb));
  return pool.find((c) => c.id === stored) ?? pool[0] ?? null;
};

export const rememberCharacter = (id: string, climb: number = Mode.CLASSIC): void => {
  try {
    localStorage.setItem(keyFor(climb), id);
  } catch {
    // Not remembering is a smaller problem than failing to start.
  }
};
