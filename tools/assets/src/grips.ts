/**
 * Where a held weapon sits in a climber's hand (Phase 3I, decision J).
 *
 * **The problem this solves.** Since Phase 3D a carried weapon has been drawn
 * at a fixed offset from the collision box - `facing * (PLAYER_HALF_W - 4)` -
 * which is a point beside the climber rather than a point on the climber. On
 * the Secret Agent the pistol floated in front of the suit; on everyone else
 * it was luck. A box edge is not a hand, and no amount of nudging the offset
 * makes it one, because every character and every pose puts its hands
 * somewhere different.
 *
 * **The fix is two points and an angle.** Each pose records where its hand is
 * and which way the hand is turned; each weapon's held art records where a
 * hand would close on it. The renderer puts the second point on the first and
 * turns the art by the angle. Nothing is nudged and nothing is per-weapon,
 * so a new weapon needs one grip of its own and a new character needs one per
 * pose - which is what "as data" means here.
 *
 * ### The coordinate systems
 *
 * A **pose grip** is in the character sprite's own canvas pixels, the
 * `PLAYER_CANVAS` of 80 x 104 that the manifest's `box` and `artTop` are
 * already given in. So a grip is read straight off the shipped sprite, and
 * `tools/assets/scripts/pose-sheet.ts` draws that sprite blown up with the
 * grid to read it from.
 *
 * A **weapon grip** is in that frame's own authored canvas, which for a held
 * frame is `weaponCanvas("held")` - 40 x 52. `weapon-sheet.ts` draws those.
 *
 * ### Facing
 *
 * **The character sprite is never mirrored** (see `Renderer.drawPlayer`: a
 * face-on figure reads better leaning than flipping), so every grip here is
 * recorded for a climber **facing right**, with the weapon in the hand on the
 * viewer's right. Facing left mirrors the grip about the sprite's centre line
 * and negates the angle, and the weapon art is mirrored with it - which is
 * what decision J's "mirrored with facing" asks for, and what puts the weapon
 * in the other hand when the climber turns.
 *
 * ### A pose with no free hand
 *
 * A pose simply has no entry, and **no held weapon is drawn in it**. That is
 * decision J's "hide the held weapon in that pose rather than let it float",
 * and it is why this is a sparse table rather than a complete one. Millhouse
 * is the whole of that case today and `POSE_GRIPS` says so in one comment.
 */

/** The poses that can show a held weapon. The others never draw one. */
export const GRIP_POSES = ["neutral", "rising", "falling", "hit"] as const;
export type GripPose = (typeof GRIP_POSES)[number];

/**
 * A grip: x and y in the canvas named above, and an angle in **degrees,
 * clockwise**, because the canvas has y growing downwards and a clockwise
 * turn is what a right hand raising a weapon does.
 */
export interface Grip {
  readonly x: number;
  readonly y: number;
  readonly angle: number;
}

/**
 * Hand positions, per character and per pose, facing right.
 *
 * Every one was read off that character's own shipped sprite on the contact
 * sheet; none is derived from another, because a hand is where the artist put
 * it. The angles are the slant of the forearm: level at the side is 0, and an
 * arm raised or thrown out turns the weapon with it.
 *
 * **The Monk's are here although the Meditation Barrier is never held.** A
 * Monk who picks up a Ray Gun or a Crossbow carries it like anyone else
 * (4.5.5, 4.5.6), so leaving him out would have put *those* weapons back on
 * the box edge for one character in seven.
 */
export const POSE_GRIPS: Readonly<Record<string, Partial<Record<GripPose, Grip>>>> = {
  ninja_frog: {
    neutral: { x: 62, y: 70, angle: 0 },
    rising: { x: 57, y: 14, angle: 28 },
    falling: { x: 62, y: 59, angle: 48 },
    hit: { x: 64, y: 46, angle: 38 },
  },
  pirate_kangaroo: {
    neutral: { x: 60, y: 57, angle: 0 },
    rising: { x: 56, y: 31, angle: 28 },
    falling: { x: 64, y: 44, angle: 48 },
    hit: { x: 62, y: 42, angle: 34 },
  },
  monk_yeti: {
    neutral: { x: 64, y: 69, angle: 0 },
    rising: { x: 59, y: 29, angle: 28 },
    falling: { x: 64, y: 29, angle: 40 },
    hit: { x: 62, y: 65, angle: 24 },
  },
  knight_robot: {
    neutral: { x: 68, y: 71, angle: 0 },
    rising: { x: 58, y: 38, angle: 26 },
    falling: { x: 64, y: 62, angle: 44 },
    hit: { x: 66, y: 70, angle: 30 },
  },
  agent_human: {
    neutral: { x: 60, y: 68, angle: 0 },
    rising: { x: 55, y: 31, angle: 26 },
    falling: { x: 63, y: 60, angle: 46 },
    hit: { x: 67, y: 70, angle: 30 },
  },
  clown_tree: {
    neutral: { x: 62, y: 64, angle: 0 },
    rising: { x: 57, y: 43, angle: 26 },
    falling: { x: 60, y: 50, angle: 44 },
    hit: { x: 64, y: 58, angle: 30 },
  },
  /**
   * **Millhouse has no entry in any pose, on purpose** (decisions E and J).
   *
   * His art is the one case decision J wrote the "no free hand" rule for.
   * Neutral, rising and hit all show both hands full - a gas bottle in one and
   * a baguette in the other - so a held weapon drawn on top would be a third
   * object in two hands. Falling is the frame where the hat, the bottle and
   * the baguette are all in the air above him and his hands are open, which is
   * a grab rather than a grip.
   *
   * So he draws no held weapon at all, which is exactly what decision E asks
   * for his own Baguette, and the same answer happens to be the right one for
   * a Ray Gun or a Crossbow he picks up.
   */
  millhouse: {},
  /**
   * Lofi the Yeti (amendment 6, decision C). Read off his own sprites on
   * `artifacts/pose-sheets/lofi_the_yeti.png`, like everybody else's, and
   * reviewed with the snowball in the hand on `grips-snowball.png`.
   *
   * All four poses have a free hand on the viewer's right, so all four are
   * here: he throws underarm from the hip in neutral, carries the arm up and
   * forward as he rises, swings it out and down as he falls, and drops it as
   * he is hit. The angles are the slant of that forearm, as everywhere else.
   */
  lofi_the_yeti: {
    neutral: { x: 69, y: 72, angle: 0 },
    rising: { x: 66, y: 12, angle: 28 },
    falling: { x: 68, y: 50, angle: 44 },
    hit: { x: 67, y: 73, angle: 28 },
  },
};

/**
 * Where a hand closes on each weapon's held art, in that frame's own canvas.
 *
 * One grip per weapon rather than one per frame: the Flintlock's two muzzle
 * frames and the Crossbow's `unloaded` are the same object drawn in a
 * different state, held in the same place, and two numbers that must agree
 * are worth naming once.
 *
 * The **Balloon Animal has no held frame** and the **Meditation Barrier is
 * not an object**, so neither is here; the renderer already draws nothing for
 * them.
 *
 * The **Baguette is here although Millhouse never draws it** (decision E):
 * `baguette/held.png` is for the other species once they can carry the Milly
 * faction, and a grip recorded now is a grip that does not have to be
 * guessed at then.
 */
export const WEAPON_GRIPS: Readonly<Record<string, { readonly x: number; readonly y: number }>> = {
  // A shuriken has no handle. Held by the **near edge** rather than the
  // middle, which is how a star is actually carried and which keeps a 20 px
  // disc from sitting on top of a 28 px climber.
  ninja_stars: { x: 9, y: 26 },
  // The butt of the pistol, bottom left, with the barrel up and to the right.
  flintlock: { x: 11, y: 34 },
  // The wrapped grip between the crossguard and the pommel.
  sword: { x: 20, y: 39 },
  agent_pistol: { x: 18, y: 32 },
  ray_gun: { x: 12, y: 34 },
  // The stock, below the bow and behind the bolt.
  crossbow: { x: 13, y: 34 },
  // The loaf lies corner to corner; a hand takes it near the lower end.
  baguette: { x: 12, y: 36 },
  /**
   * The Snowball (amendment 6, decision B). Held in the **palm**, so the grip
   * is under the ball rather than beside it: the art is a ball in the middle
   * of its canvas, and a hand closes beneath it.
   *
   * **It is not the Ninja Stars' grip, and could not be.** A shuriken is
   * carried by its near edge, which is why that one is off to the left at
   * (9, 26); a ball sits on the fingers. The two weapons are twins in the
   * simulation and different objects in a hand, and this is the line where
   * that stops being a contradiction.
   */
  snowball: { x: 17, y: 40 },
};

/**
 * The frames of each weapon that are drawn **in the hand**, so the sheet and
 * the manifest cover the same set. `heldFrame` in the client is what picks
 * between them; this is the list it picks from.
 */
export const HELD_FRAMES: Readonly<Record<string, readonly string[]>> = {
  ninja_stars: ["held"],
  flintlock: ["held", "muzzle_1", "muzzle_2"],
  sword: ["held"],
  agent_pistol: ["held"],
  ray_gun: ["held"],
  crossbow: ["held", "unloaded"],
  baguette: ["held"],
  // One held frame, exactly as the Ninja Stars have: a snowball in the hand
  // is a snowball in the hand, whatever the cooldown is doing.
  snowball: ["held"],
};
