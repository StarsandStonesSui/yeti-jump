# The Cosmic Jump brand kit

Everything with the name or the mark on it. **You do not need a designer or
any special program to use these** — every file here opens in a browser, and
the PNGs can be dragged straight into X, Discord, Telegram or a slide.

If you ever need one of these changed, say what you want; they are all built
by one command (`pnpm brand`) from the drawing instructions in the repository,
so a change is made once and every size is rebuilt from it.

---

## Which logo, where

There are three, and they are the same family: the same chunky letters, the
same ink outline, the same gold.

| | | Use it for |
|---|---|---|
| **A. Bounce** | `logo-bounce.svg` | The **big title**. The top of the website, the game's start screen, a poster, a video thumbnail. Use it whenever the name is the main thing on the picture. |
| **B. Platform** | `logo-platform.svg` | The **everyday logo**. The strip at the top of the website, the bottom of it, a banner across a profile page, the top of a slide. Use it whenever the name has to sit beside other things. |
| **C. Badge** | `badge.svg` | The **icon**. The little picture in a browser tab, the icon on a phone's home screen, your profile picture on X or Discord, a corner mark on a card. |

Two extras:

- `logo-platform-arc.svg` — B with the dotted bounce arc above it. Use it only
  when the logo is **large**: on a banner or a title slide. At small sizes the
  arc turns into grey dots.
- `logo-platform-ink.svg` — B in **one colour** (the dark ink), for printing,
  stickers, embroidery and anything that cannot do full colour.

**Rule of thumb:** if the name has to be read from across a room, use A. If it
has to sit politely in a corner, use B. If there is only room for a circle,
use C.

---

## Which file type

- **`.svg`** — the master. It stays sharp at any size, from a business card to
  a billboard. Use it anywhere that accepts it (websites, Figma, Canva,
  Illustrator, Google Slides).
- **`.png`** — a picture at a fixed size, in `png/`. Use it where SVG is not
  accepted, which is most social media. Pick the size at or just above the one
  you need: `-512` for a post, `-1024` for a banner, `-2048` for print.
- **`.jpg`** — only the share picture, because that is what link previews want.

Every PNG here has a **see-through background**, so it sits on any colour. The
only exceptions are the app icons, which have the navy tile behind them on
purpose, and the share picture.

---

## What is in this folder

```
logo-bounce.svg            A, the big title
logo-platform.svg          B, the everyday logo
logo-platform-arc.svg      B with the bounce arc, for large sizes only
logo-platform-ink.svg      B in one colour, for print and merch
badge.svg                  C, the icon
badge-small.svg            C simplified, for anything under about 48 pixels
favicon.svg                the browser tab icon (the small badge)
palette.svg                the five colours, to match one by eye

png/                       the same logos as pictures, 512 / 1024 / 2048 wide
icons/                     the app icons the website and phones use
share-1200x630.png         the picture a link unfurls into (master copy)
share-1200x630.jpg         the same picture, lighter — this is the one the site serves
```

The website serves its own copies of these from
`packages/client/public/brand` and `packages/client/public/icons`. Those are
written by the same command, so they can never drift apart; do not edit one
side by hand.

---

## The colours

Five, and nothing else. Everything on the site and the game's screens is made
of these.

| Name | Hex | Where it goes |
|---|---|---|
| **Night navy** | `#0D1230` | The background of nearly everything. |
| **Platform gold** | `#FFC24B` | Platforms, buttons, headings' eyebrows, anything that should be pressed or noticed. |
| **Cream** | `#FFF3DA` | The letters of the logo, headings, anything printed on navy. |
| **Ink** | `#141026` | Outlines and shadows, and the writing *inside* a gold button. |
| **Panel** | `#161D45` | A card or a box sitting on the navy. |

A few quieter shades do the supporting work — a slightly different panel for a
card inside a shaded strip, a hairline between sections, a softer cream for
long paragraphs. They are listed in `palette.svg` and defined once in the
site's code (`packages/client/src/brand.css`), so nothing has to be matched by
hand.

**Gold on navy is the pair that does the work.** Cream text on navy for
reading, gold for anything to press, ink inside gold.

---

## The letters

The logos use **Lilita One**; the website and the game use **Nunito** for
ordinary writing. Both are free under the SIL Open Font Licence, and both are
**served from our own site** rather than from Google, so no reader is reported
to anybody for visiting.

**The logo files do not need the font.** The letters in them were turned into
shapes, so they draw identically on a computer that has never heard of Lilita
One. If you make something new that needs the font, the files and their
licences are in `assets/fonts` and `packages/client/public/fonts`.

---

## Things not to do

- **Do not re-type the name in another font.** Use the logo files.
- **Do not recolour the logo.** Use the one-colour version if full colour is
  not available.
- **Do not stretch it.** Scale width and height together.
- **Do not put the logo on a busy picture** without the dark wash behind it,
  as the share picture does.

---

## Yeti Jump

The CLAY Hackathon collaboration has a small kit of its own, in
[`yeti/`](yeti/README.md): the same three logos in icy blue and white, for the
`/yeti` section of the site. Rebuilt with `pnpm brand:yeti`.

Everything above is **Cosmic Jump's** and is unchanged by it.
