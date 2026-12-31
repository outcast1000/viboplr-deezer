# Deezer for Vibo

What [Deezer](https://www.deezer.com)'s public catalog knows about your artists. No account and no key.

- **Top Songs on artist pages.** Up to 100 of the artist's songs, in Deezer's order, each with
  Deezer's popularity score. They fill the popularity column of your own tracks and list the songs
  you don't have. If another plugin also provides Top Songs (Spotify), Vibo uses the first one that
  answers, in the order set in Settings → Providers.
- **Auto-continue.** When the queue runs out, songs from Deezer's radio for the artist: a mix of the
  artist and similar ones. Used for the "Similar" share in Settings → Playback → Auto-continue, and
  whenever your library has nothing to offer. Another plugin has to be able to stream the songs you
  don't own (yt-dlp, for example); without one, Deezer suggests nothing.

## The score

Deezer gives each song a `rank` of up to about 1,000,000. It is Deezer's own measure of popularity,
not a number of listeners or plays, so the plugin shows it as 0 to 100. Deezer's order doesn't
follow the score exactly.

## How it finds the right artist

By name, ignoring case and accents, then punctuation ("Guns N Roses" finds "Guns N' Roses"). When
several artists share the name, the one with the most fans on Deezer is used. No match means no
answer, never the closest guess. "Various Artists" and "Unknown Artist" are never looked up. For
auto-continue, a credit like "Goat, MC Yallah" falls back to its first artist.

## Limits

- Deezer has no "similar songs" for a single song, so auto-continue follows the artist. The plugin
  asks to be a fallback: Vibo versions that support it ask other auto-continue plugins first.
- It never suggests videos.
- Top Songs are kept for 7 days, artist matches for 90 (7 when nothing was found).
- Deezer allows 50 requests per 5 seconds; the plugin stays under that.

## Permissions

Worker plugin. `network:api.deezer.com` for the lookups, `playback:control` because its
auto-continue suggestions are played, and `plugins:call` to check that some plugin can stream them.

## Development

```
npm test                                       # node --test, no dependencies
npm run check                                  # node --check index.js
node scripts/live.cjs top "Radiohead"          # Top Songs, against the real API
node scripts/live.cjs next "Radiohead" "Creep" # auto-continue after a song
```

Release: bump `version` in `manifest.json` (`scripts/bump.sh`), fill in `CHANGELOG.md`, then
`git tag vX.Y.Z && git push origin vX.Y.Z`. The Release workflow signs, builds and publishes
`deezer.zip` and `update.json`; never run `gh release create` by hand.

Not affiliated with Deezer.
