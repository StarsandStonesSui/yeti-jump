# Art

Raw art goes in `assets/raw/`. The pipeline turns it into what the game loads:

```
pnpm assets:build      # process everything, check it, write the report
pnpm assets:report     # reopen the report
pnpm assets:check      # re-check what is on disk without reprocessing
```

Then open `artifacts/asset-report/index.html`, fix anything flagged, and commit
the processed output. Nothing in `assets/raw/` is ever modified by the pipeline.

## Where each file goes

The folder and file name are how the pipeline knows what a file is. A file with
a name it does not recognise is reported and skipped, never guessed at.

```
assets/raw/
├── b01/ … b11/             two digits, always
│   ├── sky.png far.png mid.png near.png fore.png
│   ├── prop_<name>.png     any number
│   └── props.json          required if there are props
├── platforms/
│   └── green/ arid/ storm/ ice/
│       ├── static.png moving.png breakable.png vanishing.png
│       ├── spring.png
│       └── chunks.png      every fragment in one image, not touching
├── player/
│   └── <character>/        one folder per character, e.g. ninja_frog
│       ├── neutral.png     required
│       └── rising.png falling.png summit.png
└── ui/
    └── crown.png
```

PNG, JPG and WebP are accepted. A band can be partial: missing layers are drawn
as the band's flat colour.

`props.json` says where each prop sits, which is the one thing the pipeline
cannot work out:

```json
[{ "file": "prop_cabin.png", "metres": 1720, "x": 240 }]
```

## Backgrounds

Everything except `sky` should be on **flat magenta, `#FF00FF`**. `sky` is
fully opaque.

Art that arrives with its own transparent background is also accepted: the
pipeline uses that alpha instead of keying, and says so in the report.

**Keep purples and pinks away from magenta.** A colour close to the key is
partly removed with it. A mid purple such as `#7B3FE4` sits inside the default
tolerance and comes out about 80% opaque; the report flags it as "key eating
art". Either deliver that art on a transparent background, or darken the
purple.

## Overriding a decision

Any raw file can have a sidecar named `<file>.override.json`, e.g.
`static.png.override.json`. Every key is optional:

| Key | Does |
|---|---|
| `surfaceY` | Platform landing surface, in raw image pixels, when detection picks the wrong row |
| `scale` | Force the scale factor (never above 1) |
| `keyTolerance` | Shorthand: inner tolerance, with outer 50 above it |
| `innerTolerance`, `outerTolerance` | The key's ramp, 0-255 |
| `erode` | Shrink the alpha by this many pixels, for a file that still fringes |
| `fixMargins` | Erase anything in a tiling layer's margins. Check the overlay first |
| `column`, `columnX` | Which strip of a `fore` source to use: `"left"`, `"right"`, or an x |
| `despill` | `"edges"` (default), `"all"` or `"off"` |
| `solidify` | Alpha at or above this becomes fully opaque, for art that was never made solid |
| `skip` | Leave this file out of the game. The raw art stays, the manifest stops naming it, and any output it wrote is removed. Delete the sidecar to bring it back |

Every override that was applied is listed in the report.

## Version control

`assets/raw/` is stored with Git LFS so raw generations do not bloat every
clone. Processed output under `packages/client/public/` is committed normally.

## Characters

Each character is a folder under `assets/raw/player/`, and the folder name is
the character's id. Adding a character is adding a folder: no code to change
and no list to keep in step. The name shown to the player comes from the id —
`ninja_frog` becomes "Ninja Frog", and words of two letters or fewer are
treated as initials, so `tv_head` becomes "TV Head". Rename the folder to
rename the character.

Every character needs `neutral.png`. The other poses are optional, and the
renderer falls back to neutral for any it does not find; a folder with no
neutral is reported and nothing in it is used, because it could not be drawn.

**Every character is drawn against the same collision box**, which is 28 x 36
world pixels and never changes. The sprite is 80 x 104 with the box at x 12-68,
y 32-104, and the art is scaled to fit with its feet on the bottom edge. So a
character may be any shape and overhang the box freely — choosing one changes
what is seen and nothing else. It cannot change where the player collides, and
a test proves the trace hash is identical whichever is chosen, including when
switched mid-climb.
