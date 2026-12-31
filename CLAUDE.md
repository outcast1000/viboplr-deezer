# CLAUDE.md

Vibo plugin `deezer`. Plugin = `index.js` (a function body returning
`{ activate, deactivate, _testHooks }`) + `manifest.json`. Worker runtime: no `fetch`, only
`api.network.fetch`, and only to `api.deezer.com`.

## Rules

- **Exact artist name or nothing** (`pickArtist`): same spelling, then same letters, most fans breaks
  a tie. Never take the first search hit.
- **Never show the raw `rank`.** It reads as listeners. `score` maps it to 0-100 (owner decision), and
  the list keeps Deezer's own order, which isn't strictly by rank.
- **Credit Deezer**: `_meta.providerName` and `_meta.url` on every value.
- **Deezer sends errors with status 200**: go through `deezerGet`, which checks `body.error` and
  keeps under the rate limit.
- **Auto-continue is a fallback** (`contributes.autoContinue.fallback`): it follows the artist, not
  the song. It returns null rather than throwing, and all its
  calls share `AUTO_CONTINUE_BUDGET_MS` (the host gives up at 15s).
- No images and no similar tracks: the app's Artwork plugin has Deezer's images, and Deezer has no
  song-level similar endpoint.

## Commands

```
npm test
npm run check
node scripts/live.cjs top "<artist>"
node scripts/live.cjs next "<artist>" "<title>"
```

`test/harness/sandbox.js` loads `index.js` the way the worker does; `test/harness/host.js` is a fake
plugin API.
