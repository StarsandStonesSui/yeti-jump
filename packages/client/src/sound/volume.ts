/**
 * Volume while playing (prompt M1, milestone 3).
 *
 * The speaker button in the corner used to mute on its own. It now opens a
 * small panel beside itself holding three controls - Mute, Music, Sound
 * effects - and mute moved inside it. That is the whole change to the button:
 * it looks the same and it is in the same place.
 *
 * **Four values, two settings.** The panel's two sliders and the start
 * screen's two are bound to the engine's two levels and to each other, so
 * there is no copy of the state anywhere in this file and the two places can
 * never disagree. Everything is read back out of the engine after a change,
 * which is also what makes a clamp or a refused `localStorage` show up in the
 * interface rather than only in the sound.
 *
 * **It must never get in the way of play.** That is three rules, and each one
 * is a line of code here rather than a hope:
 *
 * - The panel is in the top corner, where the on-screen arrows and the fire
 *   button are not - those are anchored to the bottom of the stage - and a
 *   `pointerdown` inside it is stopped before `input.ts` can read it as a
 *   steering touch.
 * - A steering touch outside it closes it, which falls out of closing on any
 *   `pointerdown` that is not in the panel or on the button.
 * - **Focus goes back to the game after every committed change during a
 *   climb**, so the next arrow key steers rather than moving the slider the
 *   player has just finished with. Moving a slider with the keyboard still
 *   works: the arrow that moves it is the one that moves it, and the next one
 *   is the game's again.
 *
 * During a climb the panel also closes itself three seconds after the last
 * change, so it never lingers over the play area. The game does not pause
 * while it is open - nothing here touches the loop.
 */

/** The two things a slider can be. */
export type Bus = "music" | "effects";

/** The elements the page hands over. All of them are in `play.html`. */
export interface VolumeUi {
  /** The speaker button, which now opens the panel. */
  readonly button: HTMLButtonElement;
  readonly panel: HTMLElement;
  /** The mute toggle inside the panel. */
  readonly mute: HTMLButtonElement;
  /** Every Music slider on the page: the panel's, and the start screen's. */
  readonly music: readonly HTMLInputElement[];
  /** Every Sound effects slider, likewise. */
  readonly effects: readonly HTMLInputElement[];
}

/** What the engine looks like from here. Two getters and three setters. */
export interface VolumeAudio {
  readonly isMuted: boolean;
  readonly volume: number;
  readonly musicVolume: number;
  setMuted: (muted: boolean) => void;
  setVolume: (level: number) => void;
  setMusicVolume: (level: number) => void;
}

export interface VolumeDeps {
  readonly audio: VolumeAudio;
  /**
   * A control was used. The page unlocks audio and plays its tap here, which
   * is what makes unmuting audible and is why this is not done inside.
   */
  readonly tapped: () => void;
  /** True while a climb is on screen. */
  readonly climbing: () => boolean;
  /** Hands focus back to the game, so the next key steers. */
  readonly toGame: () => void;
}

/** How long the panel waits, mid-climb, before closing itself. */
export const LINGER_MS = 3_000;

const percent = (level: number): string => String(Math.round(level * 100));

export class VolumePanel {
  private open = false;
  private linger: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly ui: VolumeUi,
    private readonly deps: VolumeDeps,
  ) {
    const { button, panel, mute } = ui;

    button.setAttribute("aria-controls", panel.id);
    button.setAttribute("aria-expanded", "false");
    /**
     * The button is no longer a toggle, so it no longer carries a toggle's
     * state. It was `aria-pressed`, which said "sound is muted"; it now opens
     * a panel, and the thing that is pressed or not is the Mute button
     * inside. The crossed-out speaker still shows a muted game, from
     * `data-muted` - a player should be able to see at a glance that the
     * reason they can hear nothing is this.
     */
    button.removeAttribute("aria-pressed");

    button.addEventListener("click", () => {
      this.toggle();
    });

    mute.addEventListener("click", () => {
      const muting = !this.deps.audio.isMuted;
      this.deps.audio.setMuted(muting);
      this.show();
      // Unmuting is a tap like any other, and it gets the tap sound, which is
      // the confirmation that sound is back.
      if (!muting) this.deps.tapped();
      this.afterChange();
    });

    for (const [bus, sliders] of [
      ["music", ui.music],
      ["effects", ui.effects],
    ] as const) {
      for (const slider of sliders) {
        // Immediately, as the player drags: `applyGain` ramps rather than
        // jumps, so this is heard as a move and not as a series of steps.
        slider.addEventListener("input", () => {
          this.set(bus, Number(slider.value) / 100);
          this.show();
        });
        // On the commit, not on every step: unlocking and playing a tap on
        // each pixel of a drag would be a rattle.
        slider.addEventListener("change", () => {
          this.deps.tapped();
          this.afterChange();
        });
      }
    }

    /**
     * Closing, four ways (the brief): the button again, a press outside,
     * Escape, and - during a climb only - three seconds of being left alone.
     *
     * The outside press is a `pointerdown` on the document, captured, which
     * is also what makes "a steering touch outside it closes it" true without
     * a second rule: a thumb reaching for the left arrow is a pointerdown
     * outside the panel.
     */
    const doc = panel.ownerDocument;
    doc.addEventListener(
      "pointerdown",
      (event) => {
        if (!this.open) return;
        const target = event.target as Element | null;
        if (target?.closest?.(`#${panel.id}`) || target?.closest?.(`#${button.id}`)) return;
        this.close(false);
      },
      true,
    );
    /**
     * A press inside the panel is not a steering touch.
     *
     * `input.ts` listens for `pointerdown` on the stage to steer towards the
     * side that was touched, and the panel sits over the stage. Stopping the
     * event here is what keeps a thumb on the Music slider from also
     * steering left.
     */
    panel.addEventListener("pointerdown", (event) => {
      event.stopPropagation();
    });

    /**
     * Escape, on the document rather than on the panel.
     *
     * The same bug the guide tabs had on Safari (decision S): WebKit does not
     * focus a button when it is clicked, so focus stays on the body and a
     * listener on the panel never sees the key. It stops the event only while
     * the panel is open, so a replay's own Escape is untouched otherwise.
     */
    doc.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || !this.open) return;
      event.stopPropagation();
      this.close(true);
    });

    this.show();
  }

  /** Whether the panel is open. Read by the tests and by nothing else. */
  get showing(): boolean {
    return this.open;
  }

  private set(bus: Bus, level: number): void {
    if (bus === "music") this.deps.audio.setMusicVolume(level);
    else this.deps.audio.setVolume(level);
  }

  /**
   * Writes the engine's state into every control that shows it.
   *
   * Called after every change, from both places, which is what binds the
   * start screen's sliders to the panel's: there is one source of truth and
   * four views of it.
   */
  show(): void {
    const { audio } = this.deps;
    const { button, mute, panel } = this.ui;
    button.setAttribute(
      "aria-label",
      this.open ? "Close volume settings" : "Volume and mute settings",
    );
    button.setAttribute("aria-expanded", this.open ? "true" : "false");
    if (audio.isMuted) button.dataset.muted = "yes";
    else delete button.dataset.muted;
    panel.hidden = !this.open;

    mute.setAttribute("aria-pressed", audio.isMuted ? "true" : "false");
    mute.textContent = audio.isMuted ? "Unmute" : "Mute";
    for (const slider of this.ui.music) slider.value = percent(audio.musicVolume);
    for (const slider of this.ui.effects) slider.value = percent(audio.volume);
  }

  private toggle(): void {
    if (this.open) {
      /**
       * Closing with the button puts focus back on the button, because that
       * is where it came from - and on Safari it has to be done here, since
       * WebKit does not focus a button when it is clicked (decision S). On
       * Chromium the click had already focused it and this changes nothing.
       * Mid-climb `close` overrides it and hands the keys to the game.
       */
      this.close(true);
      return;
    }
    this.open = true;
    this.show();
    // The first control, so a keyboard player lands on something.
    this.ui.mute.focus();
    this.hold();
  }

  /** Closes the panel. `toButton` returns focus where it came from. */
  close(toButton: boolean): void {
    if (this.linger !== null) {
      clearTimeout(this.linger);
      this.linger = null;
    }
    if (!this.open) return;
    this.open = false;
    this.show();
    /**
     * Where focus goes. Back to the button that opened it, as the brief asks
     * - except during a climb, where the game needs the keys and the button
     * is not what the player is looking at. Not a focus trap either way: Tab
     * walks out of the panel and on down the page while it is open.
     */
    if (this.deps.climbing()) this.deps.toGame();
    else if (toButton) this.ui.button.focus();
  }

  /** After a change: back to the game mid-climb, and the timer restarted. */
  private afterChange(): void {
    this.show();
    if (this.deps.climbing()) this.deps.toGame();
    this.hold();
  }

  /**
   * Keeps the panel up for a few seconds, mid-climb only.
   *
   * On the start screen and the result screen there is nothing underneath
   * worth uncovering, so it stays until the player closes it.
   */
  private hold(): void {
    if (this.linger !== null) clearTimeout(this.linger);
    this.linger = null;
    if (!this.open || !this.deps.climbing()) return;
    this.linger = setTimeout(() => {
      this.linger = null;
      this.close(false);
    }, LINGER_MS);
  }
}
