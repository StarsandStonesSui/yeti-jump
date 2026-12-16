# Yeti Jump

**A climbing game where every climb is replayed and checked by the server, and
the best climbers earn soulbound badges on Sui Mainnet.** Lofi the Yeti
bounces up a column nobody has seen before, steering left and right and
throwing snowballs at whatever is in the way. Built for **CLAY Hackathon III**.

**Play it: <https://cosmicjump.xyz/yeti>.** The pages, the leaderboard and
every player's profile are open to anyone. You need a Sui wallet to climb.
Signing in is a free message signature, with no gas and no transaction.

![The Yeti Jump landing page](media/yeti-landing.png)

## How to play

- **Steer** with the arrow keys or A and D. On a phone, use the on-screen
  arrows. Lofi bounces by himself.
- **Throw a snowball** with Space or the up arrow, or the on-screen star on a
  phone.
- **Climb.** Platforms move, break and vanish. Enemies are in the way, and
  power-ups help: Spring Shoes, a Bubble, a Halo, a Rocket and three weapon
  pickups. **Field kit** and **How to play**, at the bottom of the game, list
  them all.
- **Every run counts.** Each climb goes to the server, is replayed, and lands
  on the Today, This month and All time boards. Each wallet holds one row.

![A climb in progress](media/yeti-climbing.png)

## How a climb is verified

The score is never taken from the browser. The server works it out again.

1. **A deterministic simulation.** `packages/core` is the whole game's rules:
   physics, platforms, enemies, power-ups and weapons. It runs at 60 steps a
   second in **Q16.16 fixed-point integers**, with no floating point, no clock
   and no randomness of its own, so the same inputs give the same climb on any
   machine. The browser and the server run the same code.
2. **A secret column, revealed as you climb.** When a run opens, the server
   draws a random 32-byte seed and keeps it. The column is generated from it
   and handed to the browser a piece at a time, as the climber reaches it.
   Nobody can see or plan the climb in advance.
3. **A tape of inputs.** The browser records only what the player pressed, and
   on which frame. That tape is what is submitted, not a height.
4. **The server's replay.** `packages/verifier` replays the tape frame by frame
   against the column it served. The height, the time and every event come
   from the replay. A made-up score, an edited tape or a tape from another
   column is refused.
5. **The trace hash.** The simulation folds its state into a running hash as
   it goes: position, hits dealt, pickups taken and more. A replay that drifts
   by one frame produces a different hash, and `fixtures/golden.json` pins
   known hashes so the rules cannot change by accident. The rules are
   versioned (`RULES_VERSION` 13).
6. **A signed record.** For each accepted run the server signs a record with
   Ed25519: run id, a hash of the tape, a hash of the seed, height, frames,
   rules version and time.
7. **Bot checks.** `packages/verifier/src/signals.ts` measures things a hand
   does and a program tends not to, and `verdict.ts` combines them into
   `clean`, `review` or `bot`. A run in review stays off the boards until a
   person watches it in a replay viewer and clears it. A player is never told
   a verdict.

## What is on-chain (Sui Mainnet)

| | |
|---|---|
| Package `cosmic_jump_badges` | [`0xc1fd…afaf`](https://suiscan.xyz/mainnet/object/0xc1fddf77794813a09d7ad7fc4c0f80c13768dadee4804da7a6568538ffd4afaf) |
| `BadgeRegistry` (shared) | [`0x52f9…784b`](https://suiscan.xyz/mainnet/object/0x52f94691194c99acf53bd3262e43231fbd6da534e21b64dc01521630ebfb784b) |
| Display, Yeti Climber | [`0xa6fd…e107`](https://suiscan.xyz/mainnet/object/0xa6fd1734d25c165c561fc81d35595cf5702e0b3e455b21390159bf0d417fe107) |
| Display, Summit Yeti | [`0x7216…1da8`](https://suiscan.xyz/mainnet/object/0x7216f541d74fe48aba5230e1a5411e1ebf9c2271f21743555ec33162f2321da8) |
| Picture on Walrus, Yeti Climber | [aggregator link](https://aggregator.walrus-mainnet.walrus.space/v1/blobs/dUu7q6NpK8IbURkRIgXIjhWNmCOfHTsDbF0Du1Pc0HQ) |
| Picture on Walrus, Summit Yeti | [aggregator link](https://aggregator.walrus-mainnet.walrus.space/v1/blobs/sXsYTHpq7x7MpcZkyw-PCybu50VoQtoqx10RUEyZqGc) |
| The publish transaction | [`2w53…7Jhg`](https://suiscan.xyz/mainnet/tx/2w539DfxV7TVJmVx44HFMaFGXLpS9JM1AoTrTg5A7Jhg) |

Every id, digest and cost is in [`tools/badges/mainnet.json`](tools/badges/mainnet.json).
The pictures are stored on Walrus Mainnet until December 2028.

## The two badges

<img src="https://aggregator.walrus-mainnet.walrus.space/v1/blobs/dUu7q6NpK8IbURkRIgXIjhWNmCOfHTsDbF0Du1Pc0HQ" alt="The Yeti Climber badge" width="160"> <img src="https://aggregator.walrus-mainnet.walrus.space/v1/blobs/sXsYTHpq7x7MpcZkyw-PCybu50VoQtoqx10RUEyZqGc" alt="The Summit Yeti badge" width="160">

| | How it is earned |
|---|---|
| **Yeti Climber** | Ten verified Yeti Jump climbs, any height |
| **Summit Yeti** | A verified climb that reaches the summit. The site keeps this badge a surprise: a player who has not summited is not told about it |

- **Soulbound.** Each badge has `key` and no `store`, so it cannot be
  transferred, sold or listed. It stays in the wallet that earned it.
- **One of each per wallet**, enforced by the contract's registry rather than
  by the server.
- **Free.** No price and no treasury. The player pays only the mint's gas.
- **Earned off-chain, checked on-chain.** A Move contract cannot replay a
  climb. So the server signs a short **eligibility note** (a label, the
  registry it is for, the badge type, the wallet address and an expiry of at
  most ten minutes) and
  signs it only for a wallet whose qualifying runs are `clean` or cleared by a
  person. The contract checks that signature against the keys its registry
  accepts before it mints. See [`packages/badges/sources`](packages/badges/sources)
  and [`packages/verifier/src/eligibility.ts`](packages/verifier/src/eligibility.ts).
- **A version gate and a stop switch.** The registry records which package
  version may mint, and an admin capability can pause minting or change the
  accepted keys.

## How the launch kept the owner in control

- **Every Mainnet transaction was signed by the project's owner, in their own
  wallet.** A local signing page ([`tools/badges/signer`](tools/badges/signer))
  runs only on the owner's computer and is never deployed. It built each of
  the five launch transactions (store each picture, certify them, publish,
  set the key and create both Displays) and showed what it did and cost,
  from a dry run, before the wallet asked for approval.
- **The owner's wallet holds everything that matters**: the upgrade
  capability, the admin capability, the publisher, both Display capabilities
  and both Walrus storage objects.
- **The server's key owns nothing.** It signs eligibility notes and nothing
  else. It holds no coins and no capabilities, so a stolen copy could at worst
  let a badge be minted that was not earned, still one per wallet, and the
  owner can remove that key in one transaction.
- **No gas sponsorship.** The server never signs a transaction for anybody.

## Run it yourself

You need **Git** and **Node.js 22 or 24**. That is all for the game.

```sh
git clone https://github.com/StarsandStonesSui/yeti-jump.git
cd yeti-jump
corepack enable
pnpm install --frozen-lockfile
pnpm play
```

Then open <http://localhost:8080/yeti>. `pnpm play` builds the game and starts
the real server on your computer, in development mode, with its own database
in `data/`. Nothing you do there reaches the live site.

- **To climb Yeti Jump locally**, connect any Sui browser wallet (Slush, for
  example) and sign the message. It is free, needs no coins, and is checked by
  the server on your computer. (A zkLogin wallet's signature is checked
  against Sui Testnet, so that needs the internet.) The server's network setting defaults to **Sui Testnet**.
- **Minting is switched off locally**, because the server has no eligibility
  key. (`pnpm badges:localnet`, below, leaves a local test key in
  `.yeti-badge-key`; delete that file before `pnpm play` to keep minting off.) Everything else works: the climb, the replay check, the boards, the
  profiles and the bot verdicts.
- **Cosmic Jump**, the edition Yeti Jump is built from, is at
  <http://localhost:8080/play> and needs no wallet.

If `corepack enable` is refused (on Windows it needs permission to write to
Node's folder) or missing (Node 25 and later no longer include it), install
the same pnpm with `npm install --global pnpm@9.12.3` and carry on from
`pnpm install`. Use that version: pnpm 10 skips the database driver's build
step by default.

The server's database driver, `better-sqlite3`, downloads a ready-made build
for common systems. Where there is none for your Node version, it compiles
itself, which needs Python and a C++ compiler (on Windows, the Visual Studio
Build Tools).

### The whole badge flow, on a throwaway local chain

With the [Sui CLI](https://docs.sui.io/guides/developer/getting-started/sui-install)
installed, start a local network in one terminal:

```sh
sui start --with-faucet --force-regenesis
```

and in another:

```sh
pnpm badges:localnet
```

It makes its own keys on your computer, publishes the package, sets the key,
creates both Displays, signs eligibility notes with the server's own code and
mints both badges. Nothing touches Testnet or Mainnet, nothing costs anything,
and restarting the local network wipes it.

## Run the tests

```sh
pnpm typecheck                     # every package
pnpm test                          # the unit tests: simulation, server, client, tools
cd packages/badges && sui move test   # the Move tests (needs the Sui CLI)
```

The browser suite drives the real game in real browsers:

```sh
pnpm exec playwright install chromium
pnpm test:browser --project=chromium
```

**Four test files are not in this repository**, because they read files that
are kept private: `packages/client/test/sound.test.ts` reads a design
document, and `tools/assets/test/pipeline.test.ts` and
`tools/assets/test/sounds.test.ts` read the source art. The fourth is the
solver's own test, which went with the solver (below).

## What is where

| | |
|---|---|
| [`packages/core`](packages/core) | The deterministic simulation. The rules of the game |
| [`packages/verifier`](packages/verifier) | The server: replay, signed records, boards, wallet sign-in, bot verdicts, eligibility notes, the admin page, the static site |
| [`packages/client`](packages/client) | The game in the browser, the landing pages, profiles, the browser suite |
| [`packages/shared`](packages/shared) | The tape format and the types the browser and server share |
| [`packages/bands`](packages/bands) | The band table. Only the server reads it; the browser learns each band as the climber reaches it |
| [`packages/badges`](packages/badges) | The Move package: the registry and the two badges, with tests |
| [`tools/badges`](tools/badges) | Keys, Walrus storage, publishing, the localnet proof, the owner's signing page, and the on-chain records |
| [`tools/assets`](tools/assets) | The asset pipeline that turned the source art into what the game serves |
| [`tools/music`](tools/music) | How the soundtrack's loops were cut and published |
| [`fixtures`](fixtures) | Golden traces that pin the simulation |
| [`brand`](brand) | Logos, icons and share images |

## What is not here

- **The source art and the music sources.** The game's processed art and its
  music loops are here, so nothing needs rebuilding to play. The pipeline's
  input is not, so `pnpm assets:build`, `pnpm brand` and `pnpm landing:art`
  cannot be re-run from this repository.
- **The design documents.** Comments in the code cite them by section
  ("amendment 8 §8.6.5", "DECISIONS.md"). They are the project's private
  working record.
- **The solver**, a tuned program that climbs the game by itself, written to
  measure difficulty. It is not part of what runs. (The simple autopilot in
  `packages/core/test` that records the golden traces is here.)
- **The hosting configuration**, and every key and secret.

The code here is copied unchanged from the project's private repository, from
the version the live site runs. The only edits are to `package.json`,
`pnpm-lock.yaml` and the `Dockerfile`, which lose the solver's entries so that
the install and the image build work without it.

## Credits

Made by the Cosmic Jump project ([StarsandStonesSui](https://github.com/StarsandStonesSui)),
with Lofi the Yeti as its guest climber ("Lofi the Yeti x Sui").
Built with [Claude Code](https://claude.com/claude-code). Sound effects by
[Kenney](https://kenney.nl), under CC0. Fonts: Lilita One and Nunito, under the
SIL Open Font Licence.

## Licence

The code is under the [MIT licence](LICENSE). The art, the music and the badge
pictures are not: see [NOTICE.md](NOTICE.md).

**Yeti Jump and Cosmic Jump are independent projects. They are not affiliated
with, endorsed by or sponsored by Mysten Labs, the Sui Foundation or Walrus.**
