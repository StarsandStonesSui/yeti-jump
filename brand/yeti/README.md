# Yeti Jump logos

Yeti Jump is the CLAY Hackathon section of Cosmic Jump: the same game, with
Lofi the Yeti and his snowball, at `/yeti`.

| File | Use it for |
| --- | --- |
| `logo-bounce.svg` | The big title: the landing hero and the game's start screen |
| `logo-platform.svg` | The everyday logo: a header, a footer, a slide |
| `badge.svg` | The round mark, beside the wordmark or on its own |
| `share-1200x630.png` | What a link to the page unfurls into |

## The colours

- Glacier night (background): `#0A1C3B`
- Ice (buttons and accents): `#6FD3FF`
- Snow (letters): `#FFFFFF`
- Ink (outlines): `#0A1226`

They are the same values the site uses, defined in
`tools/assets/src/brand.ts` as `YETI` and in
`packages/client/src/landing/yeti.css` as CSS tokens.

Rebuild every file here with `pnpm brand:yeti`. None of them needs a font
installed: the letters are outlines, like Cosmic Jump's.
