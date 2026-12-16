/**
 * Client bootstrap: DOM wiring, opening a run, submission and screen flow.
 *
 * Amendment 4.1.1 retired the shared daily column and offline play with it.
 * Pressing Climb opens a run on the server; the column arrives chunk by chunk
 * as the climb goes up, and with no server there is no climb.
 */
import { BAND_METRES, Mode, type Weapon, isMode, runTape, weaponOf } from "@cosmic-jump/core";
import {
  CRASH_MESSAGE_MAX_CHARS,
  CRASH_STACK_MAX_CHARS,
  type DailyBoardResponse,
  FEEDBACK_MAX_CHARS,
  type MonthlyBoardResponse,
  type YetiBoardResponse,
  type YetiProfileResponse,
  TAPE_VERSION,
  dayAt,
  decodeTape,
  encodeTape,
  formatTime,
  monthOf,
  shortAddress,
} from "@cosmic-jump/shared";
import { Api } from "./api.js";
import { EDITION } from "./edition.js";
import { Game, type Phase, type RunOutcome } from "./game.js";
import { Input, controlBindings } from "./input.js";
import { Renderer } from "./render.js";
import { RunSession } from "./run.js";
import { Guide, type GuideCopy, type GuideLead } from "./side/guide.js";
import { COSMIC as COSMIC_ORNAMENTS, YETI as YETI_ORNAMENTS } from "./side/ornaments.js";
import { WEAPON_ART_ID, WEAPON_NAME } from "./scene/weapons.js";
import {
  MIN_VIEWPORT,
  SidePanels,
  type SideBoard,
  type StatLine,
} from "./side/panels.js";
import { HINT_RUNS, noteRunStarted, recordRun, runsStarted } from "./side/progress.js";
import { WebAudioOutput } from "./sound/engine.js";
import { MusicDirector } from "./sound/music.js";
import { SoundWatch } from "./sound/observer.js";
import { VolumePanel } from "./sound/volume.js";
import { STORAGE_KEYS, migrateStorage } from "./storage.js";
import { forgetBands, highestKnownBand, identity, learnBand, setSummitBand } from "./theme.js";
import { WalletButton } from "./wallet.js";
import { MINT_MESSAGES } from "./landing/yeti-mint.js";

/**
 * The rename's storage migration, before anything reads a key.
 *
 * First statement in the module body, ahead of the player token, the climb and
 * the nickname below, and ahead of the character and sound settings that are
 * read later from their own modules. A read that happened first would see an
 * empty new key, treat the device as new, and write a fresh value that the
 * migration would then refuse to overwrite - losing exactly what it exists to
 * carry across.
 */
migrateStorage();

/**
 * Height reserved below the world for the on-screen controls.
 *
 * The tallest control is 76 px, sitting 20 px above the safe-area inset, with
 * 40 px of clearance above it so a thumb reaching for a button is not also
 * over the play area. Phase 3B added a third control **between** the other
 * two rather than below them, so the reservation is unchanged - but it is
 * stated here because "three controls, same height" is the thing that has to
 * stay true, and a taller fire button would have to move this number.
 */
const CONTROL_RESERVE = 136;

/**
 * Height reserved below the world with keyboard play (amendment 4 v1.6,
 * decision E).
 *
 * There is no thumb to keep off the play area, but there is now the
 * weapon-ready icon, and the decision says it must not cover the play area in
 * either mode. 40 px of icon, 12 px above the safe-area inset and 12 px of
 * clearance above it, is the smallest band that keeps it clear of the world -
 * a sixteenth of a 1,000 px window, against the 136 px touch play already
 * gives up.
 */
const KEYBOARD_RESERVE = 64;

const TOKEN_KEY = STORAGE_KEYS.player;
const NICKNAME_KEY = "cosmic-jump:nickname";
/**
 * The invite code, remembered per device (Phase 3H, decision D). "Once per
 * device" is exactly this: the code is kept here and sent with every request,
 * so a friend types it the first time they open the game and never again.
 */
const INVITE_KEY = STORAGE_KEYS.invite;
/** The climb last chosen on this device (amendment 5). */
const CLIMB_KEY = "cosmic-jump:climb";
/**
 * The Yeti session this device is signed in with (amendment 8.1.1).
 *
 * Here beside the player token and the invite code, because it is the same
 * kind of thing: something this browser holds and sends, with no account
 * behind it. It is a credential, so it is never put in a URL and never
 * logged; the API sends it in a header.
 */
const SESSION_KEY = STORAGE_KEYS.yetiSession;

const need = <T extends Element>(selector: string): T => {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error(`missing element ${selector}`);
  return element;
};

const canvas = need<HTMLCanvasElement>("#view");
const controls = need<HTMLElement>("#controls");
const leftButton = need<HTMLElement>("#steer-left");
const rightButton = need<HTMLElement>("#steer-right");
const fireButton = need<HTMLElement>("#fire");
const weaponReady = need<HTMLCanvasElement>("#weapon-ready");
const attractBoard = need<HTMLElement>("#attract-board");
const attractHint = need<HTMLElement>("#attract-hint");
const attractStatus = need<HTMLElement>("#attract-status");
const attractGo = need<HTMLButtonElement>("#attract-go");
/** Why Climb is disabled, in a section that needs a wallet (amendment 8.1.5). */
const climbGate = need<HTMLElement>("#climb-gate");
const walletRoot = need<HTMLElement>("#wallet");
const walletConnect = need<HTMLButtonElement>("#wallet-connect");
const walletChoices = need<HTMLElement>("#wallet-choices");
const walletLinked = need<HTMLElement>("#wallet-linked");
const walletAddress = need<HTMLElement>("#wallet-address");
const walletDisconnect = need<HTMLButtonElement>("#wallet-disconnect");
const walletStatus = need<HTMLElement>("#wallet-status");
const resultBoard = need<HTMLElement>("#result-board");
const resultMetres = need<HTMLElement>("#result-metres");
const resultStatus = need<HTMLElement>("#result-status");
const resultTime = need<HTMLElement>("#result-time");
const resultCrown = need<HTMLElement>("#result-crown");
/** The congratulations panel (amendment 8.7.4), filled by the server alone. */
const summitPanel = need<HTMLElement>("#summit-panel");
const climberEarned = need<HTMLElement>("#climber-earned");
const resultAgain = need<HTMLButtonElement>("#result-again");
const replayBanner = need<HTMLElement>("#replay-banner");
const buffering = need<HTMLElement>("#buffering");
const inviteForm = need<HTMLFormElement>("#invite-form");
const inviteInput = need<HTMLInputElement>("#invite-code");
const inviteStatus = need<HTMLElement>("#invite-status");
const inviteGo = need<HTMLButtonElement>("#invite-go");
const nicknameInput = need<HTMLInputElement>("#nickname");
const nicknameStatus = need<HTMLElement>("#nickname-status");
/**
 * The whole nickname editor, which Yeti Jump does not show (amendment 8, open
 * question 9): there the wallet **is** the name, and the board shows its SuiNS
 * name or its shortened address. A run still carries a nickname on the wire,
 * because the submission route has always required one, and nothing in Yeti
 * Jump ever shows it.
 */
const nicknameBlock = need<HTMLElement>("#nickname-block");
nicknameBlock.hidden = EDITION.requiresWallet;
/** The two desktop side panels (the desktop panels brief). */
const sidePanelUi = {
  sky: need<HTMLElement>("#sky"),
  // The two headings, which prompt G1 turns into platform plaques. The words
  // are not touched: the plaque is a wrapper and a badge around them.
  climbTitle: need<HTMLElement>("#side-left-title"),
  boardTitle: need<HTMLElement>("#side-right-title"),
  tracker: need<HTMLElement>("#tracker"),
  stats: need<HTMLElement>("#side-stats"),
  hint: need<HTMLElement>("#side-hint"),
  extra: need<HTMLElement>("#side-extra"),
  board: need<HTMLElement>("#side-board"),
  highlights: need<HTMLElement>("#side-highlights"),
};
/** The two expandable tabs in the bottom right (prompt G1, milestone 2). */
const guideUi = {
  root: need<HTMLElement>("#guide"),
  kit: need<HTMLElement>("#guide-kit"),
  kitTab: need<HTMLButtonElement>("#guide-kit-tab"),
  kitTitle: need<HTMLElement>("#guide-kit-title"),
  rules: need<HTMLElement>("#guide-rules"),
  rulesTab: need<HTMLButtonElement>("#guide-rules-tab"),
};
const feedbackPanel = need<HTMLElement>("#feedback");
const feedbackText = need<HTMLTextAreaElement>("#feedback-text");
const feedbackSend = need<HTMLButtonElement>("#feedback-send");
const feedbackStatus = need<HTMLElement>("#feedback-status");

const api = new Api();
const renderer = new Renderer(canvas, EDITION.climb);
const input = new Input();

/** The run being climbed, or watched back. Null on the attract screen. */
let session: RunSession | null = null;
let lastOutcome: (RunOutcome & { openRunId: string }) | null = null;
let opening = false;

let playerToken = localStorage.getItem(TOKEN_KEY);

/**
 * The climb the next run will open (amendment 5): 0 the first climb, 1 the
 * Cinder Dominion. Remembered per device, like the character, and read at the
 * moment a run opens - the run then carries its own climb, so changing the
 * picker afterwards changes nothing about it.
 *
 * **A section with one climb has no choice to remember** (amendment 6): Yeti
 * Jump is `Mode.YETI` from the first frame to the last, the picker is not
 * shown, and the stored value is neither read nor written - so a visit to the
 * hackathon section cannot change which climb Cosmic Jump opens next.
 */
const storedClimb = Number(localStorage.getItem(CLIMB_KEY) ?? "0");
let climbMode: number = EDITION.fixedClimb
  ? EDITION.climb
  : isMode(storedClimb)
    ? storedClimb
    : Mode.CLASSIC;
let nickname = localStorage.getItem(NICKNAME_KEY) ?? "";
if (!nickname) {
  nickname = `Climber ${1000 + Math.floor(Math.random() * 9000)}`;
  localStorage.setItem(NICKNAME_KEY, nickname);
}

/** The stored run the result screen is about, for feedback (decision F). */
let lastRunId = "";

api.setInviteCode(localStorage.getItem(INVITE_KEY) ?? "");

/**
 * The Yeti session (amendment 8.1), read once and handed to the API, which
 * sends it in a header with every request.
 *
 * `signedInAddress` is what this device is signed in as, or "". It is set from
 * the server's answer, never from storage: a token in `localStorage` is a
 * claim, and the only thing that knows whether it is still good is the
 * server.
 */
api.setSessionToken(localStorage.getItem(SESSION_KEY) ?? "");
let signedInAddress = "";
/**
 * The wallet this player has **linked**, in Cosmic Jump, or null.
 *
 * Amendment 7.1.4's optional attribute, and nothing else: it changes no rule,
 * no board and no climb. It is held because the game-over side panel shows a
 * small profile card for a player who has connected one (the desktop panels
 * brief, item 4), and shows nothing at all for a player who has not.
 */
let linkedAddress: string | null = null;
/**
 * Whether this server can sign a wallet in (amendment 8.1.3).
 *
 * Assumed true until the server says otherwise, so the gate is closed while
 * the question is still out: a Climb button that was enabled for a moment and
 * then refused would be worse than one that waits.
 */
let sessionsPossible = true;

/** Remembers a session, or forgets one. The API and the page agree afterwards. */
const holdSession = (session: { token: string; address: string } | null): void => {
  signedInAddress = session?.address ?? "";
  api.setSessionToken(session?.token ?? "");
  try {
    if (session === null) localStorage.removeItem(SESSION_KEY);
    else localStorage.setItem(SESSION_KEY, session.token);
  } catch {
    // A browser refusing storage still plays: the session simply lasts as
    // long as the page is open.
  }
  showWalletGate();
  // Which wallet is signed in decides whose row the side board marks and
  // whose badge progress the stats show. This only ever happens on the start
  // screen, between runs.
  void panels.refresh();
};

/**
 * Whether this section can be climbed at all (amendment 8.1.5).
 *
 * In Yeti Jump a climb needs a signed-in wallet, so the Climb button is
 * **shown and disabled** with a line saying why, rather than hidden: a
 * disabled button with a reason is information, and a missing button is a
 * mystery. Cosmic Jump is untouched - `requiresWallet` is false there, so
 * this function does nothing at all.
 */
/**
 * Whether a climb may begin here (amendment 8.1.3).
 *
 * Three ways it may: the section needs no wallet (Cosmic Jump); a wallet is
 * signed in; or **this server cannot sign anybody in**, in which case it does
 * not refuse the climb either and the page must agree with it - a server built
 * before Y1, a development run with no wallet routes, and the browser suite's
 * fake verifier. Both the button and `startRun` read this one function, so
 * there is no second rule to keep in step.
 */
const climbAllowed = (): boolean =>
  !EDITION.requiresWallet || signedInAddress !== "" || !sessionsPossible;

const showWalletGate = (): void => {
  if (!EDITION.requiresWallet) return;
  const signedIn = climbAllowed();
  attractGo.disabled = !signedIn || opening;
  resultAgain.disabled = !signedIn || opening;
  climbGate.hidden = signedIn;
  climbGate.textContent = signedIn
    ? ""
    : "Connect a Sui wallet to climb Yeti Jump. It is free, it costs no gas, and the leaderboard is open to everyone.";
};

/**
 * The section's own name, wordmark and colours (amendment 6, decision D).
 *
 * One page serves both sections, so the dressing is applied here rather than
 * written into `play.html`: the markup says Cosmic Jump because that is what it
 * is for everybody who is not in the hackathon section, and this is the few
 * lines that make it say Yeti Jump for everybody who is.
 *
 * `data-edition` is the only hook the stylesheet needs; the icy palette is
 * `style.css`'s, under that one attribute, so no colour is decided here.
 */
const dress = (): void => {
  document.body.dataset.edition = EDITION.id;
  // Where "Back to the website" goes. Set for both editions rather than only
  // for Yeti Jump, so the markup's `/` is a fallback and not the thing that
  // has to be right.
  const home = document.querySelector<HTMLAnchorElement>("#home-link");
  if (home) home.href = EDITION.home;
  if (EDITION.id === "cosmic") return;
  document.title = EDITION.name;
  const heading = document.querySelector<HTMLElement>("#stage > h1");
  if (heading) heading.textContent = EDITION.name;
  for (const mark of document.querySelectorAll<HTMLImageElement>(".wordmark")) {
    mark.src = EDITION.wordmark;
  }
  const lede = document.querySelector<HTMLElement>("#attract .lede");
  if (lede) lede.textContent = EDITION.lede;
};
dress();

/**
 * Whether this is a desktop: something with a keyboard, a pointer and room.
 *
 * **Two signals, and the window's own width, because one query was not
 * enough.** It was `(any-pointer: fine) and (any-hover: hover)` alone, which
 * is the right question and gets the wrong answer on the machine this was
 * written for: the owner's PC reports a coarse pointer and no hover, and it
 * has a mouse. Asked that way it was told "this is a phone" about a 2,000 px
 * window with 740 px going spare at each side, so the margins stayed black and
 * the thumb controls stayed in them - the bug the brief asked to have fixed.
 *
 * So the query is now a signal that can only help, never a requirement:
 *
 * - **a touch settles it.** A browser that reports no mouse may have one in
 *   front of it; a page that has been touched has been touched. Nothing is a
 *   desktop once a finger has arrived, for the rest of the page's life;
 * - **otherwise, a reported mouse, or a wide enough window.** A phone is never
 *   1,100 CSS pixels across. A tablet in landscape can be - and on a tablet a
 *   finger arrives before any climb does, because the climb is started by
 *   tapping, so it settles itself on the way in.
 *
 * Both the on-screen controls and the side panels read this, so there is one
 * rule rather than two that could disagree.
 */
const desktopLike = (): boolean =>
  !input.touched && (input.pointsPrecisely || window.innerWidth >= MIN_VIEWPORT);

const layout = (): void => {
  /**
   * The letterbox, and the side panels that live in what is left of it.
   *
   * The reservation below the world is the touch play's: 136 px so a thumb
   * reaching for a button is never also over the column. A desktop reserves
   * the keyboard band instead, because on a desktop the controls are hidden
   * and reserving room for three buttons nobody can see would shrink the world
   * for nothing.
   */
  const desktop = desktopLike();
  document.body.dataset.pointer = desktop ? "fine" : "touch";
  const touching = document.body.dataset.controls === "on" && !desktop;
  renderer.layout(touching ? CONTROL_RESERVE : KEYBOARD_RESERVE);
  panels.layout(renderer.columnBox);
};

/**
 * The guide, built at the foot of this file and closed from here.
 *
 * A panel left open across a screen change would sit over the result screen
 * with a pointer aimed at a tab that has moved, so every change of screen
 * shuts it. Declared before the game because the game is what changes the
 * screen, and assigned after the panels, which is where its furniture is.
 */
let guide: Guide | null = null;
/**
 * The soundtrack's director (prompt M1). Declared here and built with the
 * sound further down, like `guide`, because the screens are what drive it and
 * the screens are decided here.
 */
let music: MusicDirector | null = null;
/** The volume panel by the speaker button (prompt M1), built with the sound. */
let volume: VolumePanel | null = null;
/** The phase on screen before this one, which is what says a climb is new. */
let shownPhase: Phase | null = null;

const game = new Game(renderer, input, {
  onPhase: (phase: Phase) => {
    document.body.dataset.screen =
      phase === "falling" || phase === "summit" ? "climbing" : phase;
    guide?.close(false);
    // The volume panel goes with the screen it was opened over, like the
    // guide: a panel left hanging over a result screen it was not opened on
    // is a panel the player has to dismiss for no reason.
    volume?.close(false);
    replayBanner.hidden = !game.watching;
    document.body.dataset.replay = game.watching ? "on" : "off";

    /**
     * The music follows the screens (prompt M1, milestone 2).
     *
     * **Back to the bottom band** on the start screen, on tap-to-begin, and
     * when a replay starts - a replay jumps straight to `climbing` from a
     * screen, where a climb of your own passes through `ready`, so the two
     * cases are told apart by what was on screen before rather than by
     * asking whether this is a replay.
     *
     * **Ducked under a result**, whatever ended the run and whichever way it
     * ended: the music carries on under the figures rather than stopping, so
     * a summit does not fall silent at the moment it is announced.
     */
    const fromScreen = shownPhase === null || shownPhase === "attract" || shownPhase === "result";
    shownPhase = phase;
    if (phase === "attract" || phase === "ready" || (phase === "climbing" && fromScreen)) {
      music?.rewind();
    }
    music?.ducked(phase === "result");
  },
  onResult: (outcome: RunOutcome) => {
    void finishRun(outcome);
  },
  onReplayEnd: () => {
    restoreCharacter();
    replayBanner.hidden = true;
    document.body.dataset.replay = "off";
    showResultFigures(game.metres, game.frames, game.summited);
    resultStatus.textContent = "Replay finished. Nothing was submitted.";
    void refreshBoard(resultBoard);
  },
  onBuffering: (waiting: boolean) => {
    buffering.hidden = !waiting;
    document.body.dataset.buffering = waiting ? "on" : "off";
  },
  onGlassDowngrade: () => {
    controls.dataset.glass = "off";
    console.warn("cosmic-jump: glass material downgraded after sustained frame drops");
  },
  onWeapon: (ready: number, attacking: boolean, weapon: Weapon, canFire: boolean) => {
    showReadiness(ready, attacking);
    showWeaponReady(weapon, canFire);
  },
});

/* ------------------------------------------- the desktop side panels */

/**
 * The band's sky behind the margins, "your climb" on the left and "everyone
 * else" on the right (the desktop panels brief).
 *
 * Built here, after the loop, because every one of its readings is a closure
 * over something above: the climb on the picker, the run on screen, the board
 * this edition reads, the wallet this device has. It decides for itself
 * whether there is room for it, and on a phone, a tablet or a narrow window it
 * draws nothing at all.
 *
 * **One class, both editions.** Which board, which extra stats and where a
 * profile card points are decided here from `EDITION`, so nothing inside the
 * panels checks an address or a path.
 */

/**
 * The Yeti profile, asked for at most once every few seconds.
 *
 * Two readings want it when a run ends - the badge progress and the profile
 * card - and the result screen is already asking for it twice for the summit
 * panel and the badge line. A short memo keeps the panels from adding two more
 * requests to that moment. It is read-only and public; nothing about it is a
 * claim.
 */
let heldProfile: { address: string; at: number; value: Promise<YetiProfileResponse | null> } | null =
  null;
const PROFILE_MEMO_MS = 4000;

const yetiProfileNow = (): Promise<YetiProfileResponse | null> => {
  if (!EDITION.requiresWallet || signedInAddress === "") return Promise.resolve(null);
  const now = Date.now();
  if (
    heldProfile !== null &&
    heldProfile.address === signedInAddress &&
    now - heldProfile.at < PROFILE_MEMO_MS
  ) {
    return heldProfile.value;
  }
  const value = api.yetiProfile(signedInAddress).catch(() => null);
  heldProfile = { address: signedInAddress, at: now, value };
  return value;
};

/**
 * The board the right panel shows, from whichever board this edition keeps.
 *
 * **Never the other edition's.** Cosmic Jump reads its own daily board for the
 * climb on the picker, Yeti Jump reads `api.yetiBoard` exactly as the board
 * inside the game does, and the choice is `EDITION`'s rather than a look at
 * the address.
 *
 * **Which window.** Cosmic Jump's is today's: its monthly board is points
 * rather than metres (amendment 4.1.11), so it is not a board a height can be
 * measured against, and today's is the one its own in-game board opens on.
 * Yeti Jump's is all time, which is the board its landing page opens on and
 * the one that is never empty (amendment 8.4). The panel has no tabs, so each
 * edition gets the board it would have chosen for itself.
 */
const sideBoard = async (): Promise<SideBoard | null> => {
  if (EDITION.climb === Mode.YETI) {
    const board = await api.yetiBoard("all");
    if (board === null) return null;
    return {
      rows: board.entries.map((entry) => ({
        rank: entry.rank,
        runId: entry.runId,
        // The wallet's own name - its SuiNS name or its shortened address -
        // which is how every Yeti board shows a name (amendment 8.3).
        name: entry.name,
        metres: entry.metres,
        time: formatTime(entry.frames),
        summited: entry.summited,
        mine: board.best !== null && board.best.runId === entry.runId,
      })),
      mine: board.best === null ? null : { rank: board.best.rank, metres: board.best.metres },
      empty: "No climbs yet. Take the first.",
    };
  }
  const board = await api.dailyBoard(today(), playerToken, climbMode);
  if (board === null) return null;
  return {
    rows: board.entries.map((entry) => ({
      rank: entry.rank,
      runId: entry.runId,
      name: entry.nickname,
      metres: entry.metres,
      time: formatTime(entry.frames),
      summited: entry.summited,
      mine: board.best !== null && board.best.runId === entry.runId,
    })),
    mine: board.best === null ? null : { rank: board.best.rank, metres: board.best.metres },
    empty: "No climbs yet today. Take the first.",
  };
};

/**
 * The stats this edition adds, after the ones every edition shows.
 *
 * Yeti Jump adds progress towards its badge, from the cabinet the profile
 * already carries. **It names no badge.** The slot with a `progress` count is
 * the locked slot the server chose to describe, which is deliberately the one
 * (amendment 8 §8.7.3); past that, "Badge earned" is said about a cabinet that
 * holds something and about nothing else. Neither line is in the bundle for
 * Cosmic Jump, and neither says what any badge is called.
 */
const sideExtraStats = async (): Promise<readonly StatLine[]> => {
  if (!EDITION.requiresWallet) return [];
  const profile = await yetiProfileNow();
  if (profile === null) return [];
  const climbing = profile.trophies.find((trophy) => trophy.progress !== undefined);
  if (climbing?.progress !== undefined) {
    const { have, need } = climbing.progress;
    return [{ label: "Badge", value: `${have} / ${need} runs to your badge` }];
  }
  if (profile.trophies.some((trophy) => trophy.state === "earned")) {
    return [{ label: "Badge", value: "Badge earned" }];
  }
  return [];
};

/**
 * The profile card on the game-over screen, or null for no card at all.
 *
 * In Yeti Jump there is always a wallet, so the card always shows and links to
 * the player's own public profile. In Cosmic Jump it appears only for a player
 * who has linked one, under their shortened address, and links nowhere -
 * Cosmic Jump has no profile pages. A player who has connected nothing sees
 * nothing: no card, no slot, no invitation (Phase 4, ground rule 2).
 */
const sideWallet = async (): Promise<
  { name: string; named: boolean; href: string | null } | null
> => {
  if (EDITION.requiresWallet) {
    if (signedInAddress === "") return null;
    const profile = await yetiProfileNow();
    return {
      name: profile?.name ?? shortAddress(signedInAddress),
      named: profile?.named ?? false,
      href: `/yeti/player/${encodeURIComponent(signedInAddress)}`,
    };
  }
  if (linkedAddress === null || linkedAddress === "") return null;
  return { name: shortAddress(linkedAddress), named: false, href: null };
};

const panels = new SidePanels(sidePanelUi, {
  climb: () => climbMode,
  bandMetres: BAND_METRES,
  sky: {
    // A layer the renderer is already drawing, and the flat colour that stands
    // in for it until it arrives. `far`, `mid` and `near` stay retired.
    art: (band) => renderer.scene.skyArt(band),
    base: (band) => identity(band).base,
  },
  // One rule for the controls and the panels alike: see `desktopLike`.
  fine: desktopLike,
  /**
   * The reader's **own** run on screen, or null.
   *
   * Null while a replay is playing, which is the secrecy rule: a replay walks
   * somebody else's climb up the column, and following it with the tracker
   * would let anybody read the bands off the top of the leaderboard without
   * climbing to them.
   */
  height: () => (game.currentPhase === "attract" || game.watching ? null : game.metres),
  // The sky follows whatever world is on screen, a replay's included: the
  // column is already drawing that band, so the margins showing it say
  // nothing the middle of the screen has not said.
  scene: () => (game.currentPhase === "attract" ? null : game.metres),
  bandName: (index) => identity(index).name,
  board: sideBoard,
  /**
   * The newest verified climbs of the climb being played (the panels brief,
   * item 3). The server names them the way this climb's board names a climber,
   * so nothing here chooses between a nickname and a wallet.
   */
  highlights: async () => (await api.highlights(climbMode))?.entries ?? null,
  extraStats: sideExtraStats,
  skin: () => {
    const character = renderer.playerSprite.selected;
    const neutral = character?.poses.neutral;
    if (character === null || character === undefined || neutral === undefined) return null;
    return { name: character.name, art: `/player/${neutral}` };
  },
  wallet: sideWallet,
  // Built from the bindings themselves, so the hint cannot name a key the
  // game does not listen for (prompt G1, ground rule 10).
  hint: controlBindings(),
  showHint: () => runsStarted() <= HINT_RUNS,
  /**
   * This edition's drawn furniture (prompt G1).
   *
   * The vine and the gold star, or the snowcaps and the snowball, chosen here
   * from `EDITION` exactly as the board and the extra stats are - so nothing
   * inside `side/panels.ts` decides what to draw by looking at the address.
   */
  ornaments: EDITION.id === "yeti" ? YETI_ORNAMENTS : COSMIC_ORNAMENTS,
});

/**
 * The guide's words, chosen here rather than inside `side/guide.ts`.
 *
 * The same arrangement the panels' ornaments use: the module is handed what
 * this edition says, so nothing inside it reads the address. The durations
 * and the pickups' own lines are not here - those come out of the core, in
 * the module, which is what ground rule 9 asks for.
 *
 * **Yeti Jump's closing card names the Yeti Climber badge and nothing else.**
 * The other badge is secret (amendment 8 §8.7) and is not mentioned, here or
 * anywhere a player can read.
 */
const GUIDE_COPY: GuideCopy = EDITION.requiresWallet
  ? {
      kitTitle: "Field kit",
      kitLede: "Touch one as you pass. No need to land.",
      hazard: "",
      closing:
        "Every climb belongs to your Sui wallet and is checked before it reaches the board. Ten verified climbs earn the Yeti Climber badge.",
    }
  : {
      kitTitle: "Power-ups",
      kitLede: "Touch one as you pass. No need to land.",
      hazard: "On the Cinder climb, stay ahead of the Rising Flame - only a Halo saves you from it.",
      closing: "How high does it go? Nobody is saying. Every climb is checked before it reaches the board.",
    };

/**
 * The row the kit leads with: the weapon the player climbs with.
 *
 * Read when the panel is first opened rather than held, because Cosmic Jump's
 * character picker moves - Yeti Jump's does not, and always answers Lofi's
 * snowball. Null before a character has been chosen, and the kit simply
 * starts with the first power-up instead.
 */
const guideLead = (): GuideLead | null => {
  const character = renderer.playerSprite.selected;
  if (character === null || character === undefined) return null;
  const weapon = weaponOf(character.faction);
  const art = WEAPON_ART_ID[weapon];
  const name = WEAPON_NAME[weapon];
  if (art === undefined || name === undefined) return null;
  const fire = controlBindings().find((binding) => binding.label === "Fire")?.keys[0] ?? "Space";
  return {
    name,
    art: `/weapons/${art}/icon.webp`,
    chip: "yours",
    line: `${character.name}'s own. Press ${fire}.`,
  };
};

guide = new Guide(guideUi, {
  ornaments: EDITION.id === "yeti" ? YETI_ORNAMENTS : COSMIC_ORNAMENTS,
  copy: GUIDE_COPY,
  hint: controlBindings(),
  lead: guideLead,
});

input.onMode((mode) => {
  document.body.dataset.controls = mode === "touch" ? "on" : "off";
  attractHint.textContent =
    mode === "touch" ? "Hold the buttons to steer." : "Arrow keys or A and D to steer.";
  layout();
});
/**
 * A touch arrived, so this is not a desktop any more (item 5).
 *
 * `layout` is what writes `data-pointer`, because the answer depends on the
 * width of the window as well - so it has to be worked out again on a resize,
 * not only when a finger lands.
 */
input.onPointer(() => {
  layout();
});
input.attach(leftButton, rightButton, fireButton);

/**
 * The fire control's readiness sweep.
 *
 * Quantised to twentieths before it is written. This runs once a rendered
 * frame, and writing a custom property on every one of them would ask the
 * style engine to recalculate sixty times a second for a change nobody can
 * see; twenty steps is finer than the eye and twenty times less work.
 */
/**
 * The weapon-ready icon (amendment 4 v1.6, decision E).
 *
 * The element is one canvas in two places, which the stylesheet decides; what
 * this owns is **which weapon is on it** and **whether it is at 40% or full**.
 * Both are written only when they change, for the reason the sweep is
 * quantised: this runs once a rendered frame, and a dataset write that changes
 * nothing still asks the style engine to think about it.
 *
 * The art loads asynchronously, so a weapon drawn before its frames arrive
 * gets the outline fallback and is redrawn on the next frame until the real
 * icon is there. `renderer.drawReadyIcon` is what says which it managed.
 */
let iconWeapon: Weapon | -1 = -1;
let iconFromArt = false;
let iconCanFire: boolean | null = null;

const showWeaponReady = (weapon: Weapon, canFire: boolean): void => {
  if (weapon !== iconWeapon || !iconFromArt) {
    iconWeapon = weapon;
    const drawn = renderer.drawReadyIcon(weaponReady, weapon);
    iconFromArt = drawn === "art";
    const showing = drawn !== "none";
    weaponReady.dataset.weapon = showing ? "on" : "off";
    // On the body too, because the fire control's own star is a sibling's
    // child and CSS cannot look back up the tree.
    document.body.dataset.weapon = showing ? "on" : "off";
  }

  if (canFire === iconCanFire) return;
  const wasReady = iconCanFire;
  iconCanFire = canFire;
  weaponReady.dataset.ready = canFire ? "1" : "0";
  // The pulse is for the moment it becomes ready, so not for the first frame
  // of a run - a weapon that starts ready has not just become so.
  if (canFire && wasReady === false) pulseWeaponReady();
};

/**
 * Restarts the pulse animation. Removing the attribute and reading a layout
 * property is what makes the browser notice: without the read, setting it
 * again in the same frame is "the animation you already have".
 */
const pulseWeaponReady = (): void => {
  delete weaponReady.dataset.pulse;
  void weaponReady.offsetWidth;
  weaponReady.dataset.pulse = "on";
};

weaponReady.addEventListener("animationend", () => {
  delete weaponReady.dataset.pulse;
});

let lastReady = -1;
const showReadiness = (ready: number, attacking: boolean): void => {
  const step = Math.round(ready * 20) / 20;
  if (step !== lastReady) {
    lastReady = step;
    fireButton.style.setProperty("--ready", String(step));
    fireButton.dataset.ready = step >= 1 ? "1" : "0";
  }
  if (attacking) fireButton.dataset.attacking = "on";
  else delete fireButton.dataset.attacking;
};

window.addEventListener("resize", layout);
window.addEventListener("orientationchange", layout);
layout();

// --------------------------------------------------------------------- sound

/**
 * Sound (Phase 3G, decisions D and E).
 *
 * The output is built now and **silent until the player's first tap**, which
 * is what phones require: nothing creates an `AudioContext` before
 * `unlockSound`, and until then every sound is dropped rather than queued.
 * The watch is what decides when each one happens, from what it sees in the
 * simulation; the game loop hands it one frame at a time.
 *
 * The manifest is asked for once and may well not be there - the generated
 * set is the whole set until someone delivers a file - so a 404 is the
 * expected answer and not an error.
 */
const audio = new WebAudioOutput();
const sound = new SoundWatch(audio);
game.attachSound(sound);

/**
 * The soundtrack (prompt M1).
 *
 * The director is given two closures and nothing else: a band's opaque slug,
 * and the highest band this client has been told about. Both already exist for
 * the art, and both answer "nothing" for a band the server has not mentioned,
 * which is how the music can follow the climb without anything in it knowing
 * how long the climb is (amendment 4.2.2, ground rule 4).
 */
music = new MusicDirector({
  output: audio,
  slugFor: (band: number) => identity(band).scene,
  topKnownBand: highestKnownBand,
});
const theMusic = music;

/**
 * The music's own tick, four times a second, off the frame budget.
 *
 * Not from the render loop and not from `SoundWatch`: a band change takes
 * three seconds to fade, so frame precision buys nothing, and the climb's
 * frame budget is the one thing this must not spend (DECISIONS.md, the
 * frame-rate rule). It runs on every screen, because a start screen and a
 * result screen have music too.
 */
const MUSIC_TICK_MS = 250;
setInterval(() => {
  const phase = game.currentPhase;
  theMusic.tick(game.metres, phase === "climbing" || phase === "falling" || phase === "summit");
}, MUSIC_TICK_MS);

/**
 * Leaving the page (prompt M1). The music fades out and freezes, and comes
 * back where it left off - `game.ts` already pauses the climb on the same
 * event, so the two stop together.
 */
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") theMusic.hidden();
  else theMusic.shown();
});

const soundButton = need<HTMLButtonElement>("#sound");

let unlocked = false;
const unlockSound = (): void => {
  audio.unlock();
  if (unlocked) return;
  unlocked = true;
  // Absolute, like `/scene`, `/player` and `/music/`: the game is served at
  // `/play`, `/play/`, `/yeti/play` and `/yeti/play/`, and a relative
  // `sounds/` resolved under three of those to a folder that does not exist,
  // so every file 404'd and the generated sounds played in their place.
  void fetch("/sounds/sounds.json")
    .then((response) => (response.ok ? response.json() : null))
    .then((manifest: unknown) => {
      if (!manifest || typeof manifest !== "object") return;
      const sounds = (manifest as { sounds?: unknown }).sounds;
      if (!sounds || typeof sounds !== "object") return;
      audio.useFiles({ sounds: sounds as Record<string, string> }, "/sounds/");
    })
    .catch(() => {
      // No manifest is the ordinary case: every sound is generated in code.
    });
};

/**
 * The volume panel (prompt M1, milestone 3).
 *
 * The speaker button opens it; Mute lives inside it, with a Music slider and
 * a Sound effects slider. The start screen's two sliders are handed to the
 * same object, which is what binds them: there is one pair of values, in the
 * engine, and four controls showing them.
 *
 * `toGame` is the one thing this needs from the page that is not sound: after
 * a committed change during a climb, focus goes back to the stage so that the
 * next arrow key steers rather than moving the slider the player has just
 * finished with.
 */
volume = new VolumePanel(
  {
    button: soundButton,
    panel: need<HTMLElement>("#volume-panel"),
    mute: need<HTMLButtonElement>("#volume-mute"),
    music: [need<HTMLInputElement>("#volume-music"), need<HTMLInputElement>("#volume-music-start")],
    effects: [need<HTMLInputElement>("#volume-effects"), need<HTMLInputElement>("#volume")],
  },
  {
    audio,
    tapped: () => {
      unlockSound();
      sound.tapped();
    },
    climbing: () => {
      const phase = game.currentPhase;
      return phase === "climbing" || phase === "falling" || phase === "summit";
    },
    /**
     * The canvas, which carries `tabindex="-1"` for exactly this.
     *
     * `input.ts` listens for keys at the window, so steering works whatever
     * has focus - except that a focused `<input type="range">` eats the arrow
     * keys and moves itself. Taking focus off it is therefore the whole of
     * the rule, and the world is the honest place to put it.
     */
    toGame: () => canvas.focus(),
  },
);

// ------------------------------------------------------------- leaderboards

/**
 * Which window the board behind the screens is showing.
 *
 * `alltime` is **Yeti Jump's alone** (amendment 8.2.2): its three boards are
 * all best-run boards, where Cosmic Jump's monthly board is points and has no
 * all-time equivalent to offer. The third tab is hidden there rather than
 * shown and refused.
 */
type BoardMode = "daily" | "monthly" | "alltime";
let boardMode: BoardMode = "daily";

/**
 * The all-time tab, shown only where there is an all-time board.
 *
 * Today stays first and stays the default **in the game**, where the player
 * has just climbed and today's board is the one their run is on. The landing
 * page opens on All time for the opposite reason: a visitor arriving cold
 * must not meet an empty board (§8.4).
 */
for (const tab of document.querySelectorAll<HTMLElement>('[data-board="alltime"]')) {
  tab.hidden = EDITION.climb !== Mode.YETI;
}

const today = (): string => dayAt(Date.now());

/** A small gold crown, for a climb that reached the top. */
const CROWN_SVG =
  `<svg class="crown" viewBox="0 0 14 11" width="14" height="11" aria-hidden="true">` +
  `<path d="M1 9.5 L1 2 L4 4.8 L7 1 L10 4.8 L13 2 L13 9.5 Z" fill="currentColor"/></svg>`;

const escapeHtml = (text: string): string =>
  text.replace(/[&<>"]/g, (character) => {
    if (character === "&") return "&amp;";
    if (character === "<") return "&lt;";
    if (character === ">") return "&gt;";
    return "&quot;";
  });

const renderDaily = (target: HTMLElement, board: DailyBoardResponse | null): void => {
  if (!board) {
    target.innerHTML = `<p class="empty">Leaderboard unavailable while offline.</p>`;
    return;
  }
  if (board.entries.length === 0) {
    target.innerHTML = `<p class="empty">No climbs yet today. Take the first.</p>`;
    return;
  }
  const rows = board.entries
    .map((entry) => {
      const mine = board.best && board.best.runId === entry.runId ? ` class="mine"` : "";
      const who = escapeHtml(entry.nickname);
      const crown = entry.summited ? CROWN_SVG : "";
      const label = `Watch ${who} climb ${entry.metres} metres in ${formatTime(entry.frames)}`;
      // Every listed climb can be watched back, which is the point of storing
      // the tape rather than the score.
      return `<li${mine}><button type="button" data-run="${entry.runId}" aria-label="${label}"><span class="rank">${entry.rank}</span><span>${who}</span><span class="alt">${crown}${entry.metres} m</span><span class="time">${formatTime(entry.frames)}</span></button></li>`;
    })
    .join("");
  target.innerHTML = `<ol>${rows}</ol>`;
};

/**
 * The monthly board is points, not metres (amendment 4.1.11), so it lists a
 * player rather than a run and there is nothing to watch back.
 */
const renderMonthly = (target: HTMLElement, board: MonthlyBoardResponse | null): void => {
  if (!board) {
    target.innerHTML = `<p class="empty">Leaderboard unavailable while offline.</p>`;
    return;
  }
  if (board.entries.length === 0) {
    target.innerHTML = `<p class="empty">No climbs this month yet.</p>`;
    return;
  }
  const rows = board.entries
    .map((entry, index) => {
      const mine = board.best && board.best.rank === entry.rank ? ` class="mine"` : "";
      const days = entry.days === 1 ? "1 day" : `${entry.days} days`;
      return `<li${mine}><span class="rank">${index + 1}</span><span>${escapeHtml(entry.nickname)}</span><span class="alt">${entry.points} pts</span><span class="time">${days}</span></li>`;
    })
    .join("");
  target.innerHTML = `<ol class="points">${rows}</ol>`;
};

/**
 * Yeti Jump's board, inside the game (amendment 8.2.2).
 *
 * The same rows the landing page shows: **one entry per wallet**, its best
 * verified climb in the window, under its SuiNS name or its shortened address.
 * Not the nickname - a nickname is typed and is not the player's, and on a
 * board keyed by wallet two wallets could claim one (open question 9).
 *
 * The monthly tab is a **height** board here, not points: Yeti Jump's three
 * windows are all best-run boards, which is decision A of milestone 1.
 */
const renderYeti = (target: HTMLElement, board: YetiBoardResponse | null): void => {
  if (!board) {
    target.innerHTML = `<p class="empty">Leaderboard unavailable while offline.</p>`;
    return;
  }
  if (board.entries.length === 0) {
    target.innerHTML = `<p class="empty">${
      board.window === "day"
        ? "No climbs yet today. Take the first."
        : board.window === "month"
          ? "No climbs this month yet."
          : "No climbs yet. Take the first."
    }</p>`;
    return;
  }
  const rows = board.entries
    .map((entry) => {
      // The reader's own row, which the server names rather than the page
      // guessing from an address it would have to be told anyway.
      const mine = board.best && board.best.runId === entry.runId ? ` class="mine"` : "";
      const who = escapeHtml(entry.name);
      const crown = entry.summited ? CROWN_SVG : "";
      const label = `Watch ${who} climb ${entry.metres} metres in ${formatTime(entry.frames)}`;
      return `<li${mine}><button type="button" data-run="${entry.runId}" aria-label="${label}"><span class="rank">${entry.rank}</span><span>${who}</span><span class="alt">${crown}${entry.metres} m</span><span class="time">${formatTime(entry.frames)}</span></button></li>`;
    })
    .join("");
  target.innerHTML = `<ol>${rows}</ol>`;
};

const refreshBoard = async (target: HTMLElement): Promise<void> => {
  /**
   * Yeti Jump reads its own boards (amendment 8.2.2), which are keyed on
   * wallets rather than on player tokens. Today and This month are its `day`
   * and `month` windows; the all-time board is on the landing page, where a
   * visitor meets it first.
   */
  if (EDITION.climb === Mode.YETI) {
    const window = boardMode === "monthly" ? "month" : boardMode === "alltime" ? "all" : "day";
    renderYeti(target, await api.yetiBoard(window));
    return;
  }
  if (boardMode === "monthly") {
    renderMonthly(target, await api.monthlyBoard(monthOf(today()), playerToken, climbMode));
    return;
  }
  // The board of the climb on the picker: the climbs are separate contests.
  renderDaily(target, await api.dailyBoard(today(), playerToken, climbMode));
};

const visibleBoard = (): HTMLElement =>
  document.body.dataset.screen === "result" ? resultBoard : attractBoard;

for (const tabs of document.querySelectorAll<HTMLElement>(".board-tabs")) {
  tabs.addEventListener("click", (event) => {
    const target = event.target;
    const button = target instanceof Element ? target.closest<HTMLElement>("[data-board]") : null;
    const mode = button?.dataset.board;
    if (mode !== "daily" && mode !== "monthly" && mode !== "alltime") return;
    // A section with no all-time board cannot be put on one, whatever a
    // hidden button is made to do.
    if (mode === "alltime" && EDITION.climb !== Mode.YETI) return;
    boardMode = mode;
    for (const other of document.querySelectorAll<HTMLElement>("[data-board]")) {
      other.setAttribute("aria-selected", String(other.dataset.board === mode));
    }
    void refreshBoard(visibleBoard());
  });
}

for (const board of [attractBoard, resultBoard]) {
  board.addEventListener("click", (event) => {
    const target = event.target as HTMLElement | null;
    const button = target?.closest("[data-run]");
    const runId = button instanceof HTMLElement ? button.dataset.run : undefined;
    if (runId) void watchRun(runId);
  });
}

// ------------------------------------------------------------------- replay

/**
 * Where to go when a replay is left early, and what the result panel said
 * before it started.
 */
let replayReturn: {
  screen: "attract" | "result";
  metres: string;
  time: string;
  status: string;
  crowned: boolean;
  /** The watcher's own character, to put back when the replay ends. */
  character: string | null;
} = {
  screen: "attract",
  metres: "0",
  time: "00:00.00",
  status: "",
  crowned: false,
  character: null,
};

const rememberReturn = (): void => {
  replayReturn = {
    screen: document.body.dataset.screen === "result" ? "result" : "attract",
    metres: resultMetres.textContent ?? "0",
    time: resultTime.textContent ?? "00:00.00",
    status: resultStatus.textContent ?? "",
    crowned: !resultCrown.hidden,
    character: renderer.playerSprite.selected?.id ?? null,
  };
};

/** Puts the watcher's own character back after a replay in someone else's. */
const restoreCharacter = (): void => {
  const id = replayReturn.character;
  if (id && renderer.playerSprite.selected?.id !== id) void renderer.playerSprite.select(id, false);
};

/** Leave a replay at any point and go back to the leaderboard it started from. */
const exitReplay = (): void => {
  if (!game.watching) return;
  game.abandonReplay(replayReturn.screen);
  restoreCharacter();
  replayBanner.hidden = true;
  document.body.dataset.replay = "off";
  if (replayReturn.screen === "result") {
    resultMetres.textContent = replayReturn.metres;
    resultTime.textContent = replayReturn.time;
    resultStatus.textContent = replayReturn.status;
    resultCrown.hidden = !replayReturn.crowned;
    resultCrown.innerHTML = replayReturn.crowned ? CROWN_SVG : "";
  }
  void refreshBoard(replayReturn.screen === "result" ? resultBoard : attractBoard);
};

/**
 * Watches a run back. The tape is replayed through the same step function the
 * player drove, against the same column - which means fetching that run's
 * chunks again, exactly as the climber did.
 */
const watchRun = async (runId: string): Promise<void> => {
  const stored = await api.storedTape(runId);
  if (!stored) {
    resultStatus.textContent = "That climb could not be loaded.";
    return;
  }
  const tape = decodeTape(stored.tape);
  const watched = await openSession(stored.openRunId);
  if (!watched) {
    resultStatus.textContent = "That climb's column could not be loaded.";
    return;
  }
  rememberReturn();
  // Show the climb in the character it was climbed in. The run records its own
  // costume (amendment 4.7.2, v1.2); the tape's faction is the fallback for
  // runs stored before it did, and for those it is still right, because they
  // were climbed when each faction had exactly one character.
  await renderer.playerSprite.showCharacter(stored.characterId ?? "", tape.factionId);
  session = watched;
  // The fire track and the faction too, or the replay is a different run: a
  // v1 tape decodes as all-zero fire, which is what it was.
  // The climb too (amendment 5): a Cinder run watched back has its fire.
  game.watch(watched, tape.steer, watched, {
    fire: tape.fire,
    factionId: tape.factionId,
    modeId: tape.modeId ?? Mode.CLASSIC,
  });
};

// --------------------------------------------------------------------- runs

/**
 * A tape, encoded. Used both for the climb so far on every chunk request and
 * for the finished climb on submission, so the two can never drift into
 * describing the same frames differently.
 */
const tapeOf = (run: {
  steer: Int8Array;
  fire: Int8Array;
  factionId: number;
  modeId: number;
  metres?: number;
  frames: number;
}): string =>
  encodeTape({
    v: TAPE_VERSION,
    seed: "",
    steer: run.steer,
    fire: run.fire,
    // The faction the run was SIMULATED with, captured when it was armed -
    // not whatever character is selected now. The faction picks the weapon,
    // and the weapon is the part of a choice of character that changes the
    // run, so it has to describe the run that actually happened.
    factionId: run.factionId,
    // The climb the run was armed with (amendment 5), for the same reason.
    modeId: run.modeId,
    claimedMetres: run.metres ?? 0,
    claimedFrames: run.frames,
    clientBuild: __CLIENT_BUILD__,
  });

/**
 * Fetches the first chunks of an existing run, for a replay.
 *
 * **A replay's chunk requests carry a tape too** - the recorded one, as far as
 * the replay has got. They have to: the server bounds every request by
 * replaying what it is sent (amendment 4.1.6 v1.2), and an empty tape puts the
 * climber on row 0, which entitles the request to exactly the two chunks this
 * function already has. A replay that sent nothing would be refused the moment
 * it climbed past them. `game.tapeSoFar()` returns the frames the replay has
 * fed to `step` so far, which is the honest answer for a replay in exactly the
 * way it is for a climb.
 */
const openSession = async (openRunId: string): Promise<RunSession | null> => {
  forgetBands();
  const first = await api.chunk(openRunId, 0);
  if (first.state !== "ok") return null;
  const second = await api.chunk(openRunId, 1);
  const watched = new RunSession(
    api,
    openRunId,
    second.state === "ok" ? [first.chunk, second.chunk] : [first.chunk],
  );
  watched.tapeSoFar = () => tapeOf(game.tapeSoFar());
  return watched;
};

const needsConnection = (): void => {
  attractStatus.textContent = "You need a connection to climb. Check it and try again.";
  attractStatus.hidden = false;
  document.body.dataset.offline = "on";
};

/** Pressing Climb opens a run (amendment 4.1.6). */
const startRun = async (): Promise<void> => {
  if (opening) return;
  /**
   * The wallet is asked for **before** the climb starts, never part-way
   * through (amendment 8.1.3). The button is already disabled without a
   * session; this is the second line of defence, and it says the same thing.
   */
  if (!climbAllowed()) {
    showWalletGate();
    attractStatus.hidden = false;
    attractStatus.textContent = "Connect a Sui wallet to climb here. It is free and costs no gas.";
    return;
  }
  opening = true;
  attractGo.disabled = true;
  resultAgain.disabled = true;
  attractStatus.hidden = false;
  attractStatus.textContent = "Opening a climb...";

  // A run is told about its own bands, from its own chunks. Nothing a previous
  // run learned carries over.
  forgetBands();
  const opened = await api.openRun(playerToken, climbMode);

  opening = false;
  attractGo.disabled = false;
  resultAgain.disabled = false;
  // And straight back behind the wallet gate where there is one, so a climb
  // that failed does not leave Yeti Jump's Climb button enabled with no
  // session behind it (amendment 8.1.5).
  showWalletGate();

  if (!opened) {
    // `onWalletRequired` has already said its own, more useful line when the
    // refusal was a missing session, so this must not overwrite it.
    if (climbAllowed()) needsConnection();
    return;
  }
  document.body.dataset.offline = "off";
  attractStatus.hidden = true;
  attractStatus.textContent = "";

  if (opened.playerToken !== playerToken) {
    playerToken = opened.playerToken;
    localStorage.setItem(TOKEN_KEY, playerToken);
  }

  session = new RunSession(api, opened.runId, opened.chunks);
  // Every chunk request carries the climb so far, which is how the server
  // knows how high the player really is (amendment 4.1.6 v1.2). It is the
  // only statement about altitude it can trust: a claimed height is a number
  // this client chose, and a tape replays.
  session.tapeSoFar = () => tapeOf(game.tapeSoFar());
  // The weapon is fixed for the run here, from the character chosen on the
  // way in. Changing character afterwards changes what is drawn and nothing
  // else, which is the guarantee the character browser test rests on.
  // The side panels drop back to their calm state, forget the band they were
  // showing, and count the run (the keyboard hint is shown for the first few).
  noteRunStarted();
  panels.started();
  game.arm(session, session, {
    factionId: renderer.playerSprite.faction,
    characterId: renderer.playerSprite.characterId,
    // The climb the server says it opened, not the picker: a server from
    // before amendment 5 does not echo one, and what it opened was the
    // classic climb whatever was asked for.
    modeId: opened.mode ?? Mode.CLASSIC,
  });
};

// --------------------------------------------------------------- submission

/**
 * Checked on every run rather than by hand: replay the tape just recorded and
 * confirm it reproduces the altitude the player saw. If this ever fails, stop
 * feature work and find the divergence.
 */
const selfCheck = (outcome: RunOutcome, source: RunSession): void => {
  // The latency log of amendment 4.1.8, which exists so that ROWS_PER_CHUNK
  // and PREFETCH_CHUNKS can be set from a measurement rather than a guess.
  //
  // **On in production** (Phase 3H, decision J): the whole point of the
  // measurement is real networks, and a phone on a train is the network this
  // was always waiting for. One line per run.
  console.info(`cosmic-jump: ${source.reportLine()}`);

  // The replay, which is development only - it runs the whole climb a second
  // time, and asking a phone to do that at the end of every run would be
  // paying a battery for a check the server already performs on submission.
  if (!import.meta.env.DEV) return;
  const replay = runTape(source, outcome.steer, outcome.fire, outcome.factionId, outcome.modeId);
  if (replay.metres === outcome.metres && replay.frames === outcome.frames && !replay.starved) {
    console.info(
      `cosmic-jump: tape verified locally, ${replay.metres} m over ${replay.frames} frames, ` +
        `trace ${replay.traceHash}, ${replay.shots} shot(s), ` +
        `${replay.defeats.reduce((a, b) => a + b, 0)} defeated`,
    );
  } else {
    console.error("cosmic-jump: REPLAY DIVERGENCE", { played: outcome, replayed: replay });
  }
};

const showResultFigures = (metres: number, frames: number, summited: boolean): void => {
  resultMetres.textContent = String(metres);
  resultTime.textContent = formatTime(frames);
  resultCrown.hidden = !summited;
  resultCrown.innerHTML = summited ? CROWN_SVG : "";
  // No words for it. Amendment 4.2 rules out result and leaderboard text as a
  // place the ending may be announced, and a line of copy sitting hidden in
  // the markup announces it to anyone who opens the page source. The crown
  // says it, and only to someone who has just earned it.
  document.body.dataset.crowned = summited ? "yes" : "no";
};

/**
 * The congratulations panel (amendment 8.7.4).
 *
 * **The bundle has a panel with nothing in it.** The title, the lines, the
 * badge's name and its picture all arrive from the server, and only for a
 * wallet whose summit the server has verified - so nothing a player can see
 * before they get there mentions any of it, which is the owner's firmest
 * instruction (§8.7).
 *
 * It is drawn after the existing summit sequence, under the result figures,
 * and it never gets in the way of the climb: every path here is wrapped, and
 * the worst outcome is a result screen exactly like yesterday's.
 */
const showSummitPanel = async (summited: boolean): Promise<void> => {
  summitPanel.hidden = true;
  summitPanel.replaceChildren();
  if (!summited || !EDITION.requiresWallet || signedInAddress === "") return;

  const profile = await api.yetiProfile(signedInAddress).catch(() => null);
  const reveal = profile?.reveal;
  if (profile === null || reveal === undefined) return;

  const title = document.createElement("h3");
  title.className = "summit-title";
  title.textContent = reveal.title;

  const lines = reveal.lines.map((line) => {
    const paragraph = document.createElement("p");
    paragraph.textContent = line;
    return paragraph;
  });

  const art = document.createElement("img");
  art.src = reveal.trophy.art;
  art.alt = "";
  art.width = 120;
  art.height = 120;
  art.className = "summit-art";

  const name = document.createElement("p");
  name.className = "summit-badge-name";
  name.textContent = reveal.trophy.name;

  const note = document.createElement("p");
  note.className = "summit-note";
  note.textContent = reveal.trophy.mintNote ?? "";

  /**
   * The Mint button (§8.7.4, §8.8.10).
   *
   * **Live when the server says the badge is mintable**, which from Y2 means
   * the summit run is clean or the owner has cleared it. When it is not, the
   * panel still congratulates them and the words above say the climb is being
   * verified - a player who summited is told they summited, whatever the
   * signals said - and the link takes them to their profile, where the button
   * turns up once it is cleared.
   *
   * The page never explains the difference. Every word of it is the server's.
   */
  if (reveal.trophy.mintable === true) {
    const mint = document.createElement("button");
    mint.type = "button";
    mint.className = "summit-mint";
    mint.textContent = "Mint";
    const status = document.createElement("p");
    status.className = "summit-note";
    status.setAttribute("role", "status");
    status.hidden = true;
    mint.addEventListener("click", () => {
      void (async () => {
        if (mint.disabled) return;
        mint.disabled = true;
        status.textContent = MINT_MESSAGES.working;
        status.hidden = false;
        const { mintBadge } = await import("./landing/yeti-mint.js");
        const result = await mintBadge(api, reveal.trophy.slot, signedInAddress).catch(() => ({
          outcome: "failed" as const,
          message: MINT_MESSAGES.failed,
        }));
        status.textContent = result.message;
        mint.disabled = result.outcome === "done" || result.outcome === "already";
      })();
    });
    summitPanel.append(title, ...lines, art, name, mint, status, note);
  } else {
    const mint = document.createElement("a");
    mint.className = "summit-mint";
    mint.href = `/yeti/player/${encodeURIComponent(signedInAddress)}`;
    mint.textContent = "Open my profile";
    summitPanel.append(title, ...lines, art, name, mint, note);
  }
  summitPanel.hidden = false;
};

/**
 * The line that says a climb has earned the Yeti Climber badge (Y2 milestone
 * 5).
 *
 * **Only on the run that gets them there**, so it reads as something that
 * just happened rather than as a standing notice, and only when the badge is
 * actually mintable - a wallet whose tenth run is still being verified is told
 * nothing, because telling them would be telling them a verdict.
 *
 * The badge's name comes from the server's cabinet, like everything else.
 */
const showClimberEarned = async (): Promise<void> => {
  climberEarned.hidden = true;
  climberEarned.replaceChildren();
  if (!EDITION.requiresWallet || signedInAddress === "") return;
  const profile = await api.yetiProfile(signedInAddress).catch(() => null);
  const slot = profile?.trophies.find((trophy) => trophy.mintable === true);
  if (profile === null || slot === undefined) return;

  const line = document.createElement("p");
  line.textContent = `You have earned the ${slot.name} badge.`;
  const link = document.createElement("a");
  link.href = `/yeti/player/${encodeURIComponent(signedInAddress)}`;
  link.textContent = "Mint it on your profile";
  climberEarned.append(line, link);
  climberEarned.hidden = false;
};

const finishRun = async (outcome: RunOutcome): Promise<void> => {
  const run = session;
  showResultFigures(outcome.metres, outcome.frames, outcome.summited);
  // A new climb, so the box is empty and waiting again (Phase 3H, decision
  // F). Hidden until the server says which stored run it would be about.
  resetFeedback();
  // Empty until the server says otherwise, on every result screen.
  summitPanel.hidden = true;
  summitPanel.replaceChildren();
  climberEarned.hidden = true;
  climberEarned.replaceChildren();
  if (!run) {
    resultStatus.textContent = "Nothing to submit.";
    return;
  }
  lastOutcome = { ...outcome, openRunId: run.runId };
  selfCheck(outcome, run);

  /**
   * The side panels, between runs (the desktop panels brief, item 4).
   *
   * **Before the submission, not after it.** What the panels say is this
   * device's own history and this edition's board; none of it waits on a
   * verdict, and a player whose connection dropped should still be told how
   * their run compared with their best. The verdict has its own line on the
   * result screen and always has.
   *
   * The run is recorded whatever the server goes on to say about it, for the
   * same reason: this is "what you did on this device", not a score. No board
   * reads it and nothing is sent anywhere.
   */
  const recorded = recordRun(climbMode, outcome.metres);
  void panels.refresh();
  void panels.showRunEnd({ metres: outcome.metres, newBest: recorded.newBest });

  const tape = tapeOf(outcome);

  resultStatus.textContent = "Submitting...";
  // The costume travels beside the tape, not in it, so a replay can wear it;
  // the latency log travels beside it too (decision J), and is the climb's
  // own account of how the column arrived.
  const response = await api.submit(
    run.runId,
    tape,
    nickname,
    outcome.characterId,
    run.report(),
  );

  if (response === null) {
    resultStatus.textContent = "The climb could not be sent. Check your connection.";
  } else if (response.accepted) {
    const where = response.rank === null ? "" : `, rank ${response.rank}`;
    resultStatus.textContent = `Verified at ${response.metres} m${where}.`;
  } else {
    resultStatus.textContent = `Not accepted: ${response.rejection ?? "unknown"}.`;
  }
  // Feedback attaches to the stored run, so it waits for the verdict: a
  // submission that never reached the server has nothing for the owner to
  // read it against, and the box stays away rather than taking a sentence
  // nobody will ever see.
  if (response?.runId) openFeedback(response.runId);
  void refreshBoard(resultBoard);
  // After the existing summit sequence, and only once the server has accepted
  // the climb: a summit the verifier refused is not a summit (§8.2.4).
  if (response?.accepted === true) {
    void showSummitPanel(response.summited);
    // And, on the run that gets them there, the line that says the Yeti
    // Climber badge is theirs (Y2 milestone 5).
    void showClimberEarned();
  }
};

// ------------------------------------------------------------------ climbs

/**
 * The climb picker on the first screen (amendment 5). Two climbs today: the
 * first climb, which is the game as it was, and the Cinder Dominion's Ascent
 * of Ignivar, with the Rising Flame. The leaderboard below it follows the
 * choice, because the two are different contests.
 */
const climbList = need<HTMLElement>("#climb-list");

/**
 * A section with one climb hides the picker (amendment 6, decision D).
 *
 * The same rule the character picker follows: a choice of one is not a
 * choice. Yeti Jump has one climb, so the radio group is removed from the
 * page rather than shown with a single checked option - which would also be
 * the one piece of Cosmic Jump's start screen visible in the hackathon section.
 */
if (EDITION.fixedClimb) climbList.hidden = true;

const showClimb = (): void => {
  document.body.dataset.climb =
    climbMode === Mode.CINDER ? "cinder" : climbMode === Mode.YETI ? "yeti" : "classic";
  for (const button of climbList.querySelectorAll<HTMLElement>("[data-mode]")) {
    const chosen = Number(button.dataset.mode) === climbMode;
    button.setAttribute("aria-checked", String(chosen));
    button.tabIndex = chosen ? 0 : -1;
  }
};

const chooseClimb = (mode: number, focus: boolean): void => {
  if (EDITION.fixedClimb || !isMode(mode) || mode === climbMode) return;
  climbMode = mode;
  localStorage.setItem(CLIMB_KEY, String(mode));
  showClimb();
  if (focus) climbList.querySelector<HTMLElement>(`[data-mode="${mode}"]`)?.focus();
  void refreshBoard(visibleBoard());
  // The side panels are about one climb at a time: its board, its best height
  // and its bands. Changing the picker changes all three, and it happens on
  // the start screen, where no run is in progress.
  void panels.refresh();
};

climbList.addEventListener("click", (event) => {
  const target = event.target;
  const button = target instanceof Element ? target.closest<HTMLElement>("[data-mode]") : null;
  if (button) chooseClimb(Number(button.dataset.mode), false);
});

// A radio group's keys: the arrows move the choice, as they do for characters.
climbList.addEventListener("keydown", (event) => {
  if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
  event.preventDefault();
  const modes = [...climbList.querySelectorAll<HTMLElement>("[data-mode]")].map((button) =>
    Number(button.dataset.mode),
  );
  const step = event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 1;
  const index = modes.indexOf(climbMode);
  const next = modes[(index + step + modes.length) % modes.length];
  if (next !== undefined) chooseClimb(next, true);
});

showClimb();

// -------------------------------------------------------------- characters

/**
 * The character picker on the first screen.
 *
 * Hidden entirely until the character list arrives, and when only one character
 * exists: a choice of one is not a choice, and an empty row of buttons would
 * only invite a click that does nothing. Choosing is cosmetic, so nothing here
 * touches the game - it asks the renderer's sprite to swap, and that is all.
 */
const charactersPanel = need<HTMLElement>("#characters");
const characterList = need<HTMLElement>("#character-list");

const renderCharacters = (): void => {
  const sprite = renderer.playerSprite;
  const characters = sprite.characters;
  if (characters.length < 2) {
    charactersPanel.hidden = true;
    return;
  }
  charactersPanel.hidden = false;

  const selected = sprite.selected?.id;
  characterList.replaceChildren(
    ...characters.map((character) => {
      const chosen = character.id === selected;
      const button = document.createElement("button");
      button.type = "button";
      button.className = "character";
      // A real radio group: one tab stop, and the arrow keys move within it.
      button.setAttribute("role", "radio");
      button.setAttribute("aria-checked", String(chosen));
      button.tabIndex = chosen ? 0 : -1;
      button.id = `character-${character.id}`;
      button.dataset.character = character.id;

      // The name carries the button's accessible name, so the art is decorative.
      const art = document.createElement("img");
      art.className = "character-art";
      art.src = `/player/${character.poses.neutral}`;
      art.alt = "";
      button.append(art);

      const name = document.createElement("span");
      name.className = "character-name";
      name.textContent = character.name;
      button.append(name);

      return button;
    }),
  );
};

const chooseCharacter = async (id: string, focus: boolean): Promise<void> => {
  await renderer.playerSprite.select(id);
  if (focus) document.getElementById(`character-${id}`)?.focus();
};

characterList.addEventListener("click", (event) => {
  const target = event.target;
  const button = target instanceof Element ? target.closest<HTMLElement>("[data-character]") : null;
  const id = button?.dataset.character;
  if (!id) return;
  void chooseCharacter(id, false);
});

characterList.addEventListener("keydown", (event) => {
  const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
  if (step === 0) return;
  const characters = renderer.playerSprite.characters;
  const at = characters.findIndex((c) => c.id === renderer.playerSprite.selected?.id);
  if (at < 0) return;
  event.preventDefault();
  const next = characters[(at + step + characters.length) % characters.length];
  if (next) void chooseCharacter(next.id, true);
});

renderer.playerSprite.onChange = renderCharacters;

// ----------------------------------------------------------------- screens

/**
 * Every interface button makes the same tap (Phase 3G, decision D).
 *
 * One listener on the stage rather than one per button: the leaderboard rows
 * and the character tiles are built from markup at run time, so a listener
 * per control would have to be re-attached every time a board refreshed, and
 * a control added later would arrive silent. **The volume controls do their
 * own**, because unmuting has to be audible to mean anything, and because a
 * tap on every step of a slider drag would be a rattle (prompt M1).
 */
document.addEventListener(
  "click",
  (event) => {
    const target = event.target as Element | null;
    if (!target?.closest) return;
    const control = target.closest("button, [role='tab'], input[type='range']");
    if (!control) return;
    // The speaker button, the panel it opens, and the start screen's two
    // sliders: all of them are `volume.ts`'s, and it taps for itself.
    if (control.id === "sound" || control.closest("#volume-panel")) return;
    if (control.id === "volume" || control.id === "volume-music-start") return;
    unlockSound();
    sound.tapped();
  },
  // Captured, so the tap is heard even where a handler stops the event.
  true,
);

attractGo.addEventListener("click", () => void startRun());
resultAgain.addEventListener("click", () => void startRun());

need<HTMLButtonElement>("#result-watch").addEventListener("click", () => {
  if (!lastOutcome || !session) return;
  rememberReturn();
  // The fire track and the faction, like every other replay. Without them the
  // run you just climbed plays back unarmed and under no faction, which is a
  // different run - and with power-ups it is a different run that also sends
  // the wrong faction on every chunk request the replay makes.
  game.watch(session, lastOutcome.steer, session, {
    fire: lastOutcome.fire,
    factionId: lastOutcome.factionId,
  });
});

need<HTMLButtonElement>("#replay-exit").addEventListener("click", exitReplay);

need<HTMLButtonElement>("#result-back").addEventListener("click", () => {
  game.toAttract();
  panels.toAttract();
  void refreshBoard(attractBoard);
});

const beginIfReady = (event: Event): void => {
  if (game.currentPhase !== "ready") return;
  event.preventDefault();
  // The tap that begins a climb is also the tap audio is allowed to start on
  // (Phase 3G, decision E). Every path into a climb goes through here or
  // through a button, and both unlock, so the first sound a player hears is
  // `run_start` rather than whatever the first landing was.
  unlockSound();
  game.begin();
  // Space starts a climb and also fires (amendment 4.7.2). The press that
  // started the climb is not a shot: taking it as one would spend a
  // Flintlock's three-second cooldown on frame 0, on a press the player meant
  // as "begin". Releasing and pressing again fires.
  input.consumeFire();
};

need<HTMLElement>("#ready").addEventListener("pointerdown", beginIfReady);
window.addEventListener("keydown", (event) => {
  if (event.code === "Escape" && game.watching) {
    event.preventDefault();
    exitReplay();
    return;
  }
  if (event.code === "Space" || event.code === "Enter") beginIfReady(event);
});

// --------------------------------------------- the private play-test (3H)

/**
 * The invite code (decision D).
 *
 * The gate is a screen rather than a prompt, and it is in front of
 * everything: until the code is accepted the server will not open a run or
 * hand over a leaderboard, so there is nothing behind it worth showing and
 * nothing worth tabbing into (the stylesheet hides the rest).
 */
const showGate = (message = ""): void => {
  document.body.dataset.gate = "on";
  inviteStatus.textContent = message;
  inviteInput.focus();
};

const passGate = (): void => {
  document.body.dataset.gate = "off";
  inviteStatus.textContent = "";
};

inviteForm.addEventListener("submit", (event) => {
  event.preventDefault();
  void (async () => {
    const code = inviteInput.value.trim();
    if (code === "") {
      inviteStatus.textContent = "Enter the code you were given.";
      return;
    }
    inviteGo.disabled = true;
    inviteStatus.textContent = "Checking...";
    api.setInviteCode(code);
    // Deliberately **not** this section's climb (amendment 6, decision E).
    // Somebody typing a code is asking "is this code right", and an open
    // climb would answer "no code needed" to any code at all. This form is
    // only ever reachable in a section that has a gate, and the question it
    // asks is the gate's.
    const state = await api.inviteState();
    inviteGo.disabled = false;
    if (!state.ok) {
      // The code is kept out of storage until the server has accepted it, so
      // a wrong one is never remembered and never has to be cleared.
      api.setInviteCode("");
      inviteStatus.textContent = api.reachable
        ? "That code is not right. Check it and try again."
        : "No connection. Check it and try again.";
      return;
    }
    localStorage.setItem(INVITE_KEY, code);
    inviteInput.value = "";
    passGate();
    await openingBoard();
  })();
});

/**
 * The owner changed the code while somebody was playing. Asking again is the
 * honest answer: nothing is broken, the key has moved.
 */
api.onInviteRefused = () => {
  if (document.body.dataset.gate === "on") return;
  localStorage.removeItem(INVITE_KEY);
  api.setInviteCode("");
  showGate("The code has changed. Ask for the new one.");
};

/**
 * The nickname (decision H), so friends appear by name rather than as
 * "Climber 4213".
 *
 * Saved as it is typed, because there is no Save button to press and a name
 * that needed one would be a name half the players never set. The pattern is
 * the server's own `NICKNAME_PATTERN`, so the field cannot produce a name a
 * submission would be refused for; anything it strips is said out loud rather
 * than silently swallowed.
 */
const NICKNAME_ALLOWED = /[^A-Za-z0-9 _-]/g;

const showNickname = (): void => {
  nicknameInput.value = nickname;
};

nicknameInput.addEventListener("input", () => {
  const raw = nicknameInput.value;
  const cleaned = raw.replace(NICKNAME_ALLOWED, "").slice(0, 16);
  if (cleaned !== raw) {
    nicknameInput.value = cleaned;
    nicknameStatus.textContent = "Letters, numbers, spaces, - and _ only.";
  } else {
    nicknameStatus.textContent = "";
  }
  const trimmed = cleaned.trim();
  if (trimmed === "") return; // An empty box is a name not finished being typed.
  nickname = trimmed;
  localStorage.setItem(NICKNAME_KEY, nickname);
});

nicknameInput.addEventListener("blur", () => {
  // Whatever is in the box on the way out, the stored name is what the
  // leaderboard will show - so put it back rather than leaving an empty field
  // that looks like it means something.
  showNickname();
  nicknameStatus.textContent = "";
});

showNickname();

/** Feedback on the run just played (decision F). */
const resetFeedback = (): void => {
  lastRunId = "";
  feedbackPanel.hidden = true;
  feedbackText.value = "";
  feedbackText.disabled = false;
  feedbackSend.disabled = false;
  feedbackStatus.textContent = "";
};

const openFeedback = (runId: string): void => {
  lastRunId = runId;
  feedbackPanel.hidden = false;
};

feedbackSend.addEventListener("click", () => {
  void (async () => {
    const text = feedbackText.value.trim();
    if (lastRunId === "" || text === "") {
      feedbackStatus.textContent = "Write something first.";
      return;
    }
    feedbackSend.disabled = true;
    feedbackStatus.textContent = "Sending...";
    const sent = await api.sendFeedback(lastRunId, text.slice(0, FEEDBACK_MAX_CHARS));
    if (sent) {
      feedbackText.disabled = true;
      feedbackStatus.textContent = "Sent. Thank you.";
      return;
    }
    feedbackSend.disabled = false;
    feedbackStatus.textContent = "That did not send. Try again.";
  })();
});

/**
 * Crash reports (decision G).
 *
 * Uncaught errors and rejected promises, sent to the server so the owner
 * finds out about a phone they will never hold. Three limits, all here rather
 * than only on the server: at most a few per page load, never the same
 * message twice, and nothing longer than the schema accepts. A game that
 * crashes every frame must not also spend the player's data reporting it.
 */
const CRASH_LIMIT = 3;
let crashesSent = 0;
const crashesSeen = new Set<string>();

const reportCrash = (message: string, stack: string): void => {
  const text = message.trim().slice(0, CRASH_MESSAGE_MAX_CHARS);
  if (text === "") return;
  if (crashesSent >= CRASH_LIMIT || crashesSeen.has(text)) return;
  crashesSent += 1;
  crashesSeen.add(text);
  void api.reportCrash({
    message: text,
    ...(stack === "" ? {} : { stack: stack.slice(0, CRASH_STACK_MAX_CHARS) }),
    // The run it happened on, if there was one, so the owner can watch the
    // climb that broke it.
    ...(session === null ? {} : { runId: session.runId }),
  });
};

window.addEventListener("error", (event) => {
  const error = event.error as Error | undefined;
  const where = event.filename ? ` (${event.filename}:${event.lineno})` : "";
  reportCrash(`${event.message}${where}`, error?.stack ?? "");
});

window.addEventListener("unhandledrejection", (event) => {
  const reason = event.reason as { message?: string; stack?: string } | string | undefined;
  if (typeof reason === "string") {
    reportCrash(reason, "");
    return;
  }
  reportCrash(reason?.message ?? "an unhandled rejection with no message", reason?.stack ?? "");
});

/**
 * What to do once the game is allowed in: fill the leaderboard, and - if the
 * address names a climb - play that climb back.
 *
 * `?watch=<run>` is what the feedback page links to (decision F): the owner
 * reads a note, clicks the link and watches the climb it was written about.
 * It is the same path a leaderboard row takes, so there is nothing special
 * about a watched run except how it was asked for.
 */
/**
 * The Connect wallet button (amendment 7.1, Phase 4A milestone 2).
 *
 * It hides itself outright against a server with no wallet routes, and dApp
 * Kit is not loaded until somebody presses it.
 */
const wallet = new WalletButton(
  {
    root: walletRoot,
    connect: walletConnect,
    choices: walletChoices,
    linked: walletLinked,
    address: walletAddress,
    disconnect: walletDisconnect,
    status: walletStatus,
  },
  {
    api,
    token: () => playerToken,
    // The challenge route issues a token to a player who has none, and it is
    // kept exactly as the one `open` returns is kept.
    onToken: (token) => {
      if (token === playerToken) return;
      playerToken = token;
      localStorage.setItem(TOKEN_KEY, token);
    },
    /**
     * What connecting is for here (amendment 8.1).
     *
     * In Yeti Jump it opens a **session**, because a climb needs one. In
     * Cosmic Jump it links a wallet as the optional attribute amendment 7.1.4
     * describes, exactly as it did before Y1 - one button, two jobs, decided
     * by which section the page is being served in.
     */
    mode: EDITION.requiresWallet ? "session" : "link",
    // Only so the game-over side panel can show a card for a player who has
    // connected one, and nothing for a player who has not.
    onAddress: (address) => {
      linkedAddress = address;
    },
    onSession: holdSession,
    onSessionRoutes: (available) => {
      sessionsPossible = available;
      showWalletGate();
    },
  },
);

/**
 * A climb refused for want of a wallet (amendment 8.1.3).
 *
 * It should be unreachable: the Climb button is disabled until a session
 * exists. It is here for the session that expired while the start screen sat
 * open, which is the one case the button cannot know about - and the answer is
 * the same one the player would have got before pressing: connect, and nothing
 * was lost.
 */
api.onWalletRequired = () => {
  holdSession(null);
  void wallet.show().catch(() => undefined);
  attractStatus.hidden = false;
  attractStatus.textContent = "Connect a Sui wallet to climb here. Your climbs are still yours.";
};

/**
 * Everything the start screen needs, once it is actually being shown.
 *
 * **The wallet button lives here rather than in `enter`, and that is the fix
 * for a bug.** `enter` returns early when the invite gate is up, so a player
 * who had to type a code never reached the line that showed the button: the
 * gate's own submit handler calls this, not `enter`. Anyone whose browser
 * already held the code saw the button and anyone arriving fresh did not,
 * which is why it survived a 476-test browser suite - and why moving the game
 * to a new domain, where no browser holds anything, made it visible at once.
 *
 * One function is called by both paths now, so there is no second place to
 * forget.
 */
const openingBoard = async (): Promise<void> => {
  const asked = new URLSearchParams(window.location.search).get("watch");
  // Yeti Jump's Climb button starts behind the wallet gate (amendment 8.1.5),
  // before the board is even fetched: the player must never see an enabled
  // Climb button that is about to refuse them. Cosmic Jump is untouched.
  showWalletGate();
  await refreshBoard(attractBoard);
  /**
   * After the board, and never in front of it: in Cosmic Jump a wallet is
   * optional and the leaderboard is what the start screen is for.
   *
   * In Yeti Jump this is also what finds out whether the stored session is
   * still good, and `onSession` opens the gate when it is. A failure is
   * swallowed either way - and in Yeti Jump a swallowed failure leaves the
   * gate closed, which is the safe direction.
   */
  await wallet.show().catch(() => undefined);
  // The side panels' one scheduled fetch outside the end of a run: the board
  // and the stats, once, as the start screen comes up. After the wallet, so
  // that in Yeti Jump the panels already know which wallet is signed in and
  // can mark its own row and read its badge progress.
  void panels.refresh();
  if (asked) await watchRun(asked);
};

const enter = async (): Promise<void> => {
  // The gate is asked about **this section's climb** (amendment 6, decision
  // E): Yeti Jump is open to anyone, so the question comes back "no code
  // needed" there and the gate screen never appears.
  const state = await api.inviteState(EDITION.climb);
  if (state.required && !state.ok) {
    showGate(api.inviteCode === "" ? "" : "That code is no longer right.");
    return;
  }
  await openingBoard();
};

/**
 * The handle the browser suite drives the game through.
 *
 * **Present in a production build too** (Phase 3H, milestone 1). It was
 * development-only, and the acceptance criterion "the browser suite passes
 * against the production build served by the verifier" cannot be met while it
 * is: every spec but one begins by waiting for this object. The alternatives
 * were a second, nearly-production build for the suite to test instead - which
 * is testing something nobody plays - or rewriting three hundred tests to
 * drive the game through the screen.
 *
 * It discloses nothing. Everything on it is state this client already holds:
 * the bands it has been told about by its own chunks, the renderer, the input
 * layer and the session. The simulation is the server's to verify - a tape is
 * replayed there before a score counts - so a player who reaches in from the
 * console can change what their own screen shows and not what any leaderboard
 * says. The band table, the band count and the summit are not here, because
 * they are not in the client at all (`pnpm check:bundle`).
 */
{
  // Debug handle for the browser console, and the browser suite's one door in.
  (window as unknown as { __cosmicJump: unknown }).__cosmicJump = {
    game,
    api,
    input,
    renderer,
    // The browser suite drives the real flow rather than a parallel one, so
    // what it exercises is what a player gets.
    startRun,
    refreshBoard: () => refreshBoard(visibleBoard()),
    // What the client has been told about the bands. A chunk is the only
    // thing that writes this in play; the browser suite writes it directly so
    // it can look at a band without climbing to it.
    bands: { learnBand, setSummitBand, forgetBands, identity },
    // The desktop side panels, so the suite can drive them the way it drives
    // the game. Everything on them is this device's own: its best height, its
    // run count, the bands it has stood in, and whatever board it just read.
    panels,
    // Sound, for the browser suite: the output to look at and the watch the
    // loop is driving, so a test can swap the output for a recorder. The
    // music director is here for the same reason, and a `tick` to drive it
    // without waiting a quarter of a second for the timer.
    sound: {
      audio,
      watch: sound,
      music,
      volume,
      tick: () => theMusic.tick(game.metres, false),
    },
    get session() {
      return session;
    },
  };
}

game.toAttract();
panels.toAttract();
game.start();
void enter();
