/**
 * The admin replay viewer (amendment 8.6.5).
 *
 * **This file is not part of the game's bundle and never reaches a player.**
 * It is built on its own to `packages/client/dist-admin/replay.js`, which is
 * outside the directory the static handler serves, and the admin route reads
 * it from there behind the admin code. There is no hashed asset under `/` to
 * guess at and no path a player can follow to any of it.
 *
 * What it is for: the owner cannot judge a run from nine numbers. A bot looks
 * like a bot within five seconds and a good player looks like a good player,
 * so before deciding anything about a run they watch it.
 *
 * **It is the verifier's own replay, not a reconstruction.** The tape drives
 * `TapeRunner` - the same class `runTape` wraps and the server used to score
 * this run - against the run's own column, rebuilt from the same master seed.
 * The trace hash is recomputed as it plays and shown beside the stored one, so
 * if anything about this replay differed from the one that was verified, the
 * page says so instead of quietly showing a climb that never happened.
 *
 * Drawing is the game's own `Renderer`, so what the owner sees is what the
 * player saw.
 */
import {
  type ChunkData,
  type ChunkSource,
  PX_PER_METRE,
  TapeRunner,
  metresFrom,
} from "@cosmic-jump/core";
import { type ChunkKeys, chunkFromWire, decodeTape, formatTime } from "@cosmic-jump/shared";
import { Renderer, type Snapshot, snapshot } from "../src/render.js";
import { bandIndexForMetres, forgetBands, learnBand, setSummitBand } from "../src/theme.js";

/** What the data route hands over. Everything here came off a stored run. */
interface ReplayData {
  runId: string;
  tape: string;
  chunks: ChunkKeys[];
  moments: { flag: string; frame: number }[];
  factionId: number;
  mode: number;
  characterId: string;
  metres: number;
  frames: number;
  traceHash: number;
  summited: boolean;
  verdict: string;
  verdictScore: number;
  flags: string[];
  signals: Record<string, number>;
  walletAddress: string;
  rejection: string | null;
  createdAt: number;
}

const STEP_MS = 1000 / 60;
/** ¼x to 8x, which is slow enough to see a frame and fast enough to skim. */
const RATES = [0.25, 0.5, 1, 2, 4, 8];
/**
 * Which flags have a moment on the timeline, and which are properties of a
 * whole run (amendment 8.6.5). A run-wide flag has no frame to mark, and
 * inventing one would be the viewer lying about where it happened.
 */
const MARKABLE = new Set(["REACTION_FLOOR", "FIRE_REACTION", "PERFECT_LANDING"]);

const need = <T extends Element>(selector: string): T => {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error(`missing element ${selector}`);
  return element;
};

const canvas = need<HTMLCanvasElement>("#view");
const playButton = need<HTMLButtonElement>("#play");
const slower = need<HTMLButtonElement>("#slower");
const faster = need<HTMLButtonElement>("#faster");
const rateLabel = need<HTMLElement>("#rate");
const back = need<HTMLButtonElement>("#back");
const forward = need<HTMLButtonElement>("#forward");
const scrub = need<HTMLInputElement>("#scrub");
const timeline = need<HTMLElement>("#timeline");
const readout = need<HTMLElement>("#readout");
const hashLine = need<HTMLElement>("#hash");
const verdictCard = need<HTMLElement>("#verdict");

const runId = JSON.parse(need<HTMLElement>("#run-id").textContent ?? '""') as string;

const escape = (text: string): string =>
  text.replace(/[&<>"']/g, (character) =>
    character === "&"
      ? "&amp;"
      : character === "<"
        ? "&lt;"
        : character === ">"
          ? "&gt;"
          : character === '"'
            ? "&quot;"
            : "&#39;",
  );

const start = async (): Promise<void> => {
  const response = await fetch(`/admin/replay/${encodeURIComponent(runId)}/data`, {
    cache: "no-store",
  });
  if (!response.ok) {
    readout.textContent = "That run could not be loaded.";
    return;
  }
  const data = (await response.json()) as ReplayData;
  const tape = decodeTape(data.tape);

  /**
   * The whole column, in hand before the first frame.
   *
   * A player earns their column chunk by chunk (amendment 4.1.6); the owner
   * is behind the admin code watching a finished run, and a viewer that had to
   * earn each chunk could not scrub or seek. `step` therefore never pauses
   * here, which is also what makes the trace hash reproducible in one pass.
   */
  const held = new Map<number, ChunkData>();
  forgetBands();
  for (const wire of data.chunks) {
    held.set(wire.index, chunkFromWire(wire));
    for (const band of wire.bands) {
      learnBand(band.index, {
        name: band.identity.name,
        base: band.identity.base,
        accent: band.identity.accent,
        ...(band.identity.accentAlt === undefined ? {} : { accentAlt: band.identity.accentAlt }),
        platformSet: band.identity.platformSet,
        weather: band.identity.weather,
        scene: band.identity.scene,
      });
    }
    if (wire.terminal !== undefined) {
      setSummitBand(bandIndexForMetres(Math.floor(-wire.terminal.y / PX_PER_METRE)));
    }
  }
  const source: ChunkSource = { chunk: (index) => held.get(index) ?? null };

  const renderer = new Renderer(canvas, data.mode);
  // The costume the run was climbed in, like any other replay (amendment
  // 4.7.2): the run records its own, and the tape's faction is the fallback
  // for runs stored before it did.
  await renderer.playerSprite.showCharacter(data.characterId ?? "", tape.factionId);
  const fit = (): void => renderer.layout(Math.max(0, window.innerHeight - 300));
  fit();
  window.addEventListener("resize", fit);

  const steer = tape.steer;
  const fire = tape.fire;
  const total = steer.length;
  scrub.max = String(total);

  let runner = new TapeRunner(source, tape.factionId, data.mode);
  let previous: Snapshot = snapshot(runner.state);
  let current: Snapshot = previous;
  let playing = false;
  let rate = 2; // index into RATES: 1x
  let accumulator = 0;
  let last = performance.now();
  let liveHash = runner.result().traceHash;

  /** The marks, drawn once: they do not move as the run plays. */
  const marks = data.moments
    .filter((moment) => MARKABLE.has(moment.flag) && data.flags.includes(moment.flag))
    .map(
      (moment) =>
        `<span class="mark ${escape(moment.flag)}" style="left:${
          total === 0 ? 0 : (moment.frame / total) * 100
        }%" title="${escape(moment.flag)} at frame ${moment.frame}"></span>`,
    )
    .join("");
  const head = `<span class="head" id="head" style="left:0%"></span>`;
  timeline.innerHTML = `${marks}${head}`;
  const headMark = document.querySelector<HTMLElement>("#head");

  const runWide = data.flags.filter((flag) => !MARKABLE.has(flag));
  const fired = data.flags.filter((flag) => MARKABLE.has(flag));
  verdictCard.innerHTML =
    `<div class="who"><span class="verdict v-${escape(data.verdict)}">${escape(
      data.verdict === "" ? "not judged" : data.verdict,
    )}</span><span>score ${data.verdictScore}</span>` +
    `<span title="${escape(data.walletAddress)}">${escape(
      data.walletAddress === "" ? "no wallet" : data.walletAddress,
    )}</span>` +
    `${data.rejection === null ? "" : `<span class="bad">${escape(data.rejection)}</span>`}</div>` +
    `<p class="said">Marked on the timeline: ${
      fired.length === 0 ? "nothing" : escape(fired.join(", "))
    }.<br />Whole-run signals: ${
      runWide.length === 0 ? "none" : escape(runWide.join(", "))
    }.</p>` +
    `<p class="said">Signals are recorded, never shown to a player, and in Y1 the verdict changes nothing.</p>`;

  const say = (): void => {
    const metres = metresFrom(runner.state, runner.column.summitMetres);
    readout.textContent =
      `frame ${runner.frames} / ${total} · ${formatTime(runner.frames)} · ${metres} m` +
      ` · ${runner.state.outcome}`;
    scrub.value = String(runner.frames);
    if (headMark !== null) {
      headMark.style.left = `${total === 0 ? 0 : (runner.frames / total) * 100}%`;
    }
    /**
     * The proof (amendment 8.6.5). While the replay is part-way through, the
     * hash is a prefix's hash and says nothing; at the end it must equal the
     * one the verifier stored, and if it does not, the owner is not watching
     * the run that was checked.
     */
    const done = runner.frames >= total || !runner.running;
    if (!done) {
      hashLine.className = "readout";
      hashLine.textContent = `trace hash so far ${liveHash} · the verifier recorded ${data.traceHash}`;
      return;
    }
    const matches = liveHash === data.traceHash;
    hashLine.className = `readout ${matches ? "good" : "bad"}`;
    hashLine.textContent = matches
      ? `trace hash ${liveHash} — matches the verified run exactly`
      : `trace hash ${liveHash} does NOT match the verified ${data.traceHash}. This is not the run that was checked.`;
  };

  const resnap = (): void => {
    previous = snapshot(runner.state);
    current = previous;
  };

  /** One frame of the real simulation, through the verifier's own runner. */
  const advance = (): boolean => {
    if (runner.frames >= total || !runner.running) return false;
    const upto = runner.frames + 1;
    previous = current;
    runner.advance(steer.subarray(0, upto), fire.subarray(0, upto), runner.frames);
    current = snapshot(runner.state);
    // `result()` walks the column's tallies, so it is not asked for on every
    // frame at 8x - only often enough for the number on screen to move, and
    // always on the frame the replay ends.
    if (runner.frames % 6 === 0 || runner.frames >= total || !runner.running) {
      liveHash = runner.result().traceHash;
    }
    return true;
  };

  const seek = (frame: number): void => {
    const wanted = Math.max(0, Math.min(total, Math.floor(frame)));
    runner = new TapeRunner(source, tape.factionId, data.mode);
    if (wanted > 0) runner.advance(steer.subarray(0, wanted), fire.subarray(0, wanted), 0);
    liveHash = runner.result().traceHash;
    accumulator = 0;
    resnap();
    say();
  };

  const draw = (alpha: number, deltaMs: number, now: number): void => {
    renderer.draw(
      {
        previous,
        current,
        alpha,
        metres: metresFrom(runner.state, runner.column.summitMetres),
        showHud: true,
        dim: 0,
        deltaMs,
        now,
        summitMs: null,
      },
      runner.state,
      runner.column,
    );
  };

  const tick = (now: number): void => {
    const raw = Math.min(now - last, 250);
    last = now;
    if (playing) {
      accumulator += raw * (RATES[rate] as number);
      let moved = false;
      while (accumulator >= STEP_MS) {
        accumulator -= STEP_MS;
        if (!advance()) {
          playing = false;
          playButton.textContent = "Play";
          accumulator = 0;
          break;
        }
        moved = true;
      }
      if (moved) say();
    }
    draw(playing ? accumulator / STEP_MS : 0, raw, now);
    requestAnimationFrame(tick);
  };

  playButton.addEventListener("click", () => {
    if (runner.frames >= total) seek(0);
    playing = !playing;
    playButton.textContent = playing ? "Pause" : "Play";
    accumulator = 0;
  });
  const showRate = (): void => {
    rateLabel.textContent = `${RATES[rate]}x`;
  };
  slower.addEventListener("click", () => {
    rate = Math.max(0, rate - 1);
    showRate();
  });
  faster.addEventListener("click", () => {
    rate = Math.min(RATES.length - 1, rate + 1);
    showRate();
  });
  back.addEventListener("click", () => {
    playing = false;
    playButton.textContent = "Play";
    seek(runner.frames - 1);
  });
  forward.addEventListener("click", () => {
    playing = false;
    playButton.textContent = "Play";
    if (advance()) say();
  });
  scrub.addEventListener("input", () => {
    playing = false;
    playButton.textContent = "Play";
    seek(Number(scrub.value));
  });

  showRate();
  say();
  requestAnimationFrame(tick);
};

void start().catch((error: unknown) => {
  readout.textContent = `The replay could not start: ${String(error)}`;
});
