# Scene specs (SCE-1)

One JSON file per video setting. Render with:

```
npm run mfjs -- render --spec specs/escape-rings.live-12.json -o output/rings.mp4
npm run mfjs -- render --spec specs/escape-rings.live-12.json --set rings=10 -o output/rings10.mp4
npm run mfjs -- render escape-rings --set rings=10 --set ballSpeed=800 -o output/rings10.mp4
```

Keys: `scene` (required), `note`, `aspect` (`9:16` | `16:9`), `seed` (leave out to search), `durationSec`, `params`.
Unknown keys fail. A flag typed on the command line wins over the spec; `--set` wins over the spec's `params`.

Scenes with params (schemas in `src/scenes/params.ts`; a bad key prints the valid keys):

| Scene | Params (default) |
|---|---|
| escape-rings | rings (12), gapRad (1.5), ballSpeed (760) |
| block-race | rival (20), rounds (9), roundSec (2.6), ballSpeed (690) |
| exponential-boss | hp (trillion; million, billion), strikerSpeed (620) |
| gate-drop | gates (25), limitSec (25) |
| orb-survivor | orbs (36, max 36), ringSpeed (1.55) |

Defaults are the live Short settings: no params = the same video as before.
Scene spec v1 (SCE-3) replaces this format later.
