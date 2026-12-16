# The two faces, served from here

Phase 3J, ground rule 5: the site loads its fonts from itself, never from
Google. A font fetched from a third party tells that third party about every
reader of the page, which a private play-test has no business doing.

| File | Face | What it is |
|---|---|---|
| `lilita-one-latin.woff2` | Lilita One | The display face: headings, the wordmark, big numbers. |
| `nunito-latin.woff2` | Nunito | Everything that is read rather than looked at. One variable file covers every weight. |

Both are the **Latin subsets** Google Fonts itself serves, so the pair costs
about 48 KB rather than the several hundred a full family would. Both are
under the **SIL Open Font Licence**, which permits exactly this; the licences
are `OFL-LilitaOne.txt` and `OFL-Nunito.txt`, beside the files, as the licence
requires.

The unsubsetted Lilita One — the file the logos' outlines were read out of —
is in `assets/fonts`, with its licence. Nothing at runtime reads it.

`packages/client/src/brand.css` is where the two `@font-face` rules live.
