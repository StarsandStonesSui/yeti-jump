/**
 * The character sprite.
 *
 * Display only, like everything else under scene/. The collision box stays
 * PLAYER_HALF_W x PLAYER_HALF_H whatever the artwork looks like, and whichever
 * character is chosen: the manifest states where that box sits inside the
 * sprite canvas, every character is drawn on the same canvas against the same
 * box, and the sprite is placed from the box outwards. So a character can
 * overhang its box as far as the art likes - and does - without any of it
 * reaching the simulation. Choosing a character changes what is seen and
 * nothing else.
 *
 * Loading can fail, and until the manifest arrives there is nothing to draw.
 * Both cases keep the original primitive, which is legible and correctly
 * sized, so the game stays playable.
 */
import { Mode } from "@cosmic-jump/core";
import {
  type CharacterManifest,
  type CharacterSpec,
  characterForReplay,
  choosable,
  loadCharacterManifest,
  rememberCharacter,
  rememberedCharacter,
} from "./characters.js";

/** Where to draw a character, in world pixels, relative to its collision box. */
export interface SpriteFrame {
  readonly image: ImageBitmap;
  /** Offset from the collision box's top-left to the sprite's top-left. */
  readonly offsetX: number;
  readonly offsetY: number;
  readonly width: number;
  readonly height: number;
  /**
   * The pose this frame actually is, which is the one asked for or `neutral`
   * when that pose was not delivered. It matters because the grip belongs to
   * the drawing: a character with no `falling` art falls back to `neutral`,
   * and the hand is then wherever the neutral drawing put it.
   */
  readonly pose: string;
  /**
   * This pose's hand, in world pixels **from the collision box's top-left**,
   * with the angle in radians clockwise. Null when the pose has no free hand
   * or the manifest states no grip, and then no held weapon is drawn at all
   * (decision J).
   */
  readonly grip: { readonly x: number; readonly y: number; readonly angle: number } | null;
}

export class PlayerSprite {
  private manifest: CharacterManifest | null = null;
  private current: CharacterSpec | null = null;
  private readonly bitmaps = new Map<string, ImageBitmap>();
  private started = false;
  /** Set by tests to keep the primitive and avoid a network round trip. */
  disabled = false;
  /** Called when the character list arrives or the choice changes. */
  onChange: (() => void) | null = null;

  /**
   * The climb whose cast is offered (amendment 6, decision C).
   *
   * It is the climb the **section of the site** is, not the climb on the
   * picker: Yeti Jump is one climb and one cast, and Cosmic Jump's two climbs
   * share a cast. Set once at start-up, before `load`, and never while a run
   * is in the air - the run carries its own climb, and this only decides who
   * is on the start screen.
   */
  climb: number = Mode.CLASSIC;

  constructor(private readonly base = "/player") {}

  get ready(): boolean {
    return this.frame("neutral") !== null;
  }

  /**
   * The characters a player may pick. One with no faction is left out: it
   * would put faction 0 in the tape and leave the climber with no weapon.
   * Its art is still shipped and a replay can still show it.
   */
  get characters(): readonly CharacterSpec[] {
    return this.manifest ? choosable(this.manifest, this.climb) : [];
  }

  get selected(): CharacterSpec | null {
    return this.current;
  }

  /** What the tape records for the current choice. 0 when nothing is chosen. */
  get faction(): number {
    return this.current?.faction ?? 0;
  }

  /** The costume, for display only. Never recorded in a tape. */
  get species(): string {
    return this.current?.species ?? "";
  }

  /** Which character to send with a submission, so a replay can wear it. */
  get characterId(): string {
    return this.current?.id ?? "";
  }

  /**
   * How far the drawn art reaches above the collision box's top, in world
   * pixels (amendment 4 v1.4, decision I).
   *
   * Zero while there is no manifest, no choice, or no measured art top, which
   * is the collision box's own top and so the behaviour this replaced. It is
   * per character and not per pose on purpose: the halo may not hop up and
   * down as the climber changes pose.
   */
  get artRise(): number {
    const manifest = this.manifest;
    const spec = this.current;
    if (!manifest || !spec || spec.artTop === null) return 0;
    const rise = (manifest.box.y - spec.artTop) / manifest.scale;
    return rise > 0 ? rise : 0;
  }

  /**
   * Shows the character a stored run was climbed as, for a replay.
   *
   * The run's own character id is what this uses (amendment 4.7.2, v1.2),
   * because a faction no longer picks a costume out: at 36 combinations it
   * has six. `faction` is the fallback for runs recorded before the id was
   * stored, and for those it is still correct - they were climbed when the
   * pairing was one-to-one.
   */
  async showCharacter(characterId: string, faction: number): Promise<boolean> {
    const manifest = this.manifest;
    if (!manifest) return false;
    const spec = characterForReplay(manifest, characterId, faction);
    if (!spec) return false;
    await this.select(spec.id, false);
    return true;
  }

  /** Idempotent: the renderer calls this once, on construction. */
  load(): void {
    if (this.started || this.disabled) return;
    this.started = true;
    void this.fetchAll();
  }

  private async fetchAll(): Promise<void> {
    const manifest = await loadCharacterManifest(this.base);
    if (!manifest) return;
    this.manifest = manifest;
    const chosen = rememberedCharacter(manifest, this.climb);
    if (chosen === null) {
      // This climb has nobody to offer (amendment 6): a manifest that does
      // not carry its cast, which a browser holding a stale copy of it can
      // still produce. The primitive is what gets drawn, exactly as it is
      // when the manifest never arrives - and no other climb's character is
      // borrowed to fill the hole, because that would carry its faction into
      // this climb's leaderboard. `onChange` still fires, so the picker is
      // told there is nothing to pick.
      this.onChange?.();
      return;
    }
    await this.select(chosen.id, false);
  }

  /** Switches character, loading its art if this is the first time. */
  async select(id: string, remember = true): Promise<void> {
    const manifest = this.manifest;
    if (!manifest) return;
    const spec = manifest.characters.find((c) => c.id === id);
    if (!spec) return;
    this.current = spec;
    if (remember) rememberCharacter(id, this.climb);
    await Promise.all(Object.entries(spec.poses).map(([pose, src]) => this.decode(spec.id, pose, src)));
    this.onChange?.();
  }

  private async decode(character: string, pose: string, src: string): Promise<void> {
    const key = `${character}:${pose}`;
    if (this.bitmaps.has(key)) return;
    try {
      const response = await fetch(`${this.base}/${src}`);
      if (!response.ok) return;
      // createImageBitmap, never new Image(): decoding off the main thread
      // keeps the first frame after a change from stuttering.
      this.bitmaps.set(key, await createImageBitmap(await response.blob()));
    } catch {
      // Left absent on purpose; the renderer falls back.
    }
  }

  /**
   * The frame for a pose, or for neutral when that pose was not delivered, or
   * null when there is nothing to draw yet.
   */
  frame(pose: string): SpriteFrame | null {
    const manifest = this.manifest;
    const spec = this.current;
    if (!manifest || !spec) return null;
    const own = this.bitmaps.get(`${spec.id}:${pose}`);
    const image = own ?? this.bitmaps.get(`${spec.id}:neutral`);
    if (!image) return null;
    // The grip belongs to the drawing, so it is looked up under the pose that
    // is actually on screen rather than the one that was asked for.
    const shown = own ? pose : "neutral";
    const { scale, box, canvas } = manifest;
    const grip = spec.grips[shown];
    return {
      image,
      offsetX: -box.x / scale,
      offsetY: -box.y / scale,
      width: canvas.width / scale,
      height: canvas.height / scale,
      pose: shown,
      grip:
        grip === undefined
          ? null
          : {
              // From the collision box's top-left, in world px, so the caller
              // never needs the manifest's canvas or scale.
              x: (grip.x - box.x) / scale,
              y: (grip.y - box.y) / scale,
              angle: (grip.angle * Math.PI) / 180,
            },
    };
  }

  /**
   * Whether the chosen character delivered this pose, as against falling back
   * to neutral for it.
   *
   * The two-frame attack asks this (amendment 4 v1.9's build, decision D): a
   * character with `attack_1` and `attack_2` shows the wind-up and then the
   * release, and one with only `attack` shows that for the whole window. The
   * manifest is the source, not the decoded bitmaps, so the answer does not
   * change as art finishes decoding.
   */
  hasPose(pose: string): boolean {
    return this.current?.poses[pose] !== undefined;
  }

  /**
   * How far the sprite's own centre line is from the collision box's left
   * edge, in world px. A grip is mirrored about this when the climber faces
   * left, because the sprite is not mirrored and the other hand is the same
   * distance the other side of the middle.
   */
  get centreFromBox(): number {
    const manifest = this.manifest;
    if (!manifest) return 0;
    return (manifest.canvas.width / 2 - manifest.box.x) / manifest.scale;
  }
}
