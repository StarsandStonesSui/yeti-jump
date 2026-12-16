/**
 * The landing page's pictures (Phase 3J, decision D and ground rule 3).
 *
 *   pnpm landing:art
 *
 * The page shows the real art - the same climbers, power-ups, enemies and
 * skies the game uses - but it cannot share the game's files: the scene
 * folder is named opaquely on purpose (amendment 4.2.2), and a public page
 * linking to those names would let anyone walk the sequence and count the
 * bands. So the landing page gets **its own files with plain names**, under
 * `public/landing`, exported here from `assets/raw` and
 * `assets/player/master`, which are only ever read (ground rule 7).
 *
 * A plain name also says nothing: `hero-sky.webp` is a sky. Which band it
 * came from is not in the file name, the page or the bundle.
 *
 * Every size here is the size the page draws at, doubled where a retina
 * screen would otherwise show a soft edge, because the whole first screen has
 * to fit in half a megabyte.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import sharp from "sharp";
import { ROOT } from "../src/paths.js";

const OUT = join(ROOT, "packages/client/public/landing");

interface Job {
  /** Where it comes from, under the repository root. Read only. */
  readonly from: string;
  /** What the page calls it. Plain, and never a scene folder's name. */
  readonly to: string;
  /** Trim the transparent margin first: cut-outs are drawn on a big canvas. */
  readonly trim?: boolean;
  readonly width?: number;
  readonly height?: number;
  /** Crop to fill the box, for the two backgrounds. */
  readonly cover?: { width: number; height: number; position: string };
  readonly quality?: number;
}

const CHARACTERS = [
  ["ninja_frog", "ninja-frog"],
  ["pirate_kangaroo", "pirate-kangaroo"],
  ["monk_yeti", "monk-yeti"],
  ["knight_robot", "knight-robot"],
  ["agent_human", "agent-human"],
  ["clown_tree", "clown-tree"],
  ["millhouse", "millhouse"],
] as const;

const POWERUPS = [
  ["spring_shoes", "spring-shoes"],
  ["bubble", "bubble"],
  ["halo", "halo"],
  ["rocket", "rocket"],
] as const;

/**
 * Folder in, page name out. The two differ for the Walrus: the art folder,
 * the enum and every id stay `pug`, because they are hashed into fixtures and
 * records that exist now, while the page calls the creature what a player
 * sees. Internal name and player-facing name are allowed to disagree, and
 * this is the one place that says so out loud.
 */
const ENEMIES = [
  ["pug", "walrus"],
  ["squid", "squid"],
  ["robot", "robot"],
] as const;

const jobs: Job[] = [
  // The hero's sky, behind the title. The one picture that is a CSS
  // background, because it is above the fold and must not arrive late.
  {
    from: "assets/raw/b06/sky.png",
    to: "hero-sky.webp",
    cover: { width: 1440, height: 900, position: "north" },
    quality: 56,
  },
  // The calm sky behind "Every climb is checked", well below the fold.
  {
    from: "assets/raw/b01/sky.png",
    to: "calm-sky.webp",
    cover: { width: 1280, height: 720, position: "centre" },
    quality: 54,
  },
  // The hero collage.
  { from: "assets/raw/player/ninja_frog/rising.png", to: "hero-climber.webp", trim: true, height: 440 },
  { from: "assets/raw/platforms/green/static.png", to: "platform.webp", trim: true, width: 600 },
  { from: "assets/raw/platforms/green/spring.png", to: "platform-spring.webp", trim: true, width: 160 },
  // The seven climbers, on their cards.
  ...CHARACTERS.map(([folder, name]): Job => ({
    from: `assets/player/master/${folder}/neutral.png`,
    to: `climber-${name}.webp`,
    trim: true,
    height: 440,
  })),
  // The four power-ups.
  ...POWERUPS.map(([folder, name]): Job => ({
    from: `assets/raw/powerups/${folder}/pickup.png`,
    to: `powerup-${name}.webp`,
    trim: true,
    height: 180,
  })),
  // The three enemies.
  ...ENEMIES.map(([folder, name]): Job => ({
    from: `assets/raw/enemies/${folder}/idle.png`,
    to: `enemy-${name}.webp`,
    trim: true,
    height: 360,
  })),

  // --- Yeti Jump (amendment 6, decision D) ---------------------------------
  //
  // The hackathon section's own pictures, under the same rule as the rest of
  // this file: plain names, exported from art that is only ever read, and
  // never a scene folder's name. Lofi comes from the same master folder the
  // other climbers do, so his card is made the same way theirs are.
  //
  // The sky is the one that already snows. Which band it is stays out of the
  // name, the page and the bundle, exactly as `hero-sky.webp` does.
  {
    from: "assets/raw/b08/sky.png",
    to: "yeti-sky.webp",
    cover: { width: 1440, height: 900, position: "north" },
    quality: 56,
  },
  { from: "assets/player/master/lofi_the_yeti/rising.png", to: "yeti-climber.webp", trim: true, height: 440 },
  { from: "assets/player/master/lofi_the_yeti/neutral.png", to: "climber-lofi-the-yeti.webp", trim: true, height: 440 },
  { from: "assets/raw/weapons/snowball/icon.png", to: "weapon-snowball.webp", trim: true, height: 180 },
];

mkdirSync(OUT, { recursive: true });

let total = 0;
for (const job of jobs) {
  let pipeline = sharp(join(ROOT, job.from));
  if (job.trim === true) pipeline = pipeline.trim({ threshold: 10 });
  if (job.cover !== undefined) {
    pipeline = pipeline.resize(job.cover.width, job.cover.height, {
      fit: "cover",
      position: job.cover.position,
      kernel: "lanczos3",
    });
  } else if (job.width !== undefined || job.height !== undefined) {
    pipeline = pipeline.resize({
      ...(job.width === undefined ? {} : { width: job.width }),
      ...(job.height === undefined ? {} : { height: job.height }),
      fit: "inside",
      kernel: "lanczos3",
    });
  }

  const body = await pipeline
    .webp({
      quality: job.quality ?? 78,
      alphaQuality: 100,
      effort: 6,
      // The backgrounds have no alpha to keep, and dropping it is free bytes.
      ...(job.cover === undefined ? {} : { alphaQuality: 0 }),
    })
    .toBuffer();

  const file = join(OUT, job.to);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, body);
  const meta = await sharp(body).metadata();
  total += body.byteLength;
  console.log(
    `${String(Math.round(body.byteLength / 102.4) / 10).padStart(7)} KB  ${String(meta.width)}x${String(meta.height)}  landing/${job.to}`,
  );
}

console.log(`cosmic-jump: ${jobs.length} landing pictures, ${Math.round(total / 1024)} KB in all.`);
