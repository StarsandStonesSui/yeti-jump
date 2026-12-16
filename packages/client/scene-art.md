# Band art

One manifest per band, under `public/scene/`. These are the contract between
the art and the code: adding a band's artwork must not require touching any
code.

**The manifest names are opaque on purpose.** They used to be `b01.json`
through `b11.json`, which told anyone who asked for the next one how many
bands there are - and the last band is the summit (amendment 4.2.2). The names
now come from `SCENE_SLUGS` in `@cosmic-jump/bands`, which the asset pipeline
writes and the server hands to the client with the chunk that first reaches
that band. The raw side keeps its readable `b01 … b11` numbering, because
nobody can fetch `assets/raw`.

This file lives here rather than in `public/`, for the same reason: everything
under `public/` is served.

A layer with no `src` is drawn by the placeholder renderer, which generates the
same five-layer structure procedurally from `fallbackBase` and `accent`. That is
the state most bands are in today, and it is also the degraded state when a real
asset fails to load.

## Adding real art

1. Drop the raw files under `assets/raw/bNN/` and run `pnpm assets:build`. The
   pipeline writes the processed art and the manifest under the band's slug,
   and you never have to know what the slug is.
2. If you are hand-editing a manifest instead, set `tileHeight` to the asset's
   height **in source pixels**. Art is authored at 720 px wide, so a 1280 px
   tall tile is 640 world pixels.
3. Run `pnpm check:tiles`. A seam that ships is far more expensive to fix than
   one caught on delivery.

Nothing else. If a band's art needs a code change, the abstraction is wrong and
wants fixing before the next band lands, not after.

## Props

Two to four per band. They are placed by altitude in metres, which is the unit
the commissioning brief is written in:

```json
"props": [
  { "src": "<slug>/prop_cabin.webp", "metres": 1720, "x": 240 }
]
```

**The props are switched off.** `src/scene/art-ignore.json` is what the game
reads to decide whether to draw a piece of art, and it currently says
`"allProps": true` - so no prop is fetched, decoded or drawn, in any band, and
the procedural stand-ins a placeholder band would otherwise get are off with
them. Nothing else changed: the manifests still declare their props and the
files are still delivered, so turning them back on is one word in that file.

```json
{
  "allProps": false,
  "props": ["<slug>/prop_cabin.webp"]
}
```

With the blanket switch off, `props` names individual sources to keep out, by
the same `src` their manifest uses. The stand-ins answer to `placeholder-0` and
`placeholder-1`.

## Rules the art must hold to

- Every tiling layer loops top to bottom with no visible seam.
- `fore` framing columns occupy at most 52 source pixels each side, leaving a
  clear central channel of at least 616 of the 720.
- Nothing important sits at the very top or bottom of a tile; the loop point can
  land anywhere on screen.
