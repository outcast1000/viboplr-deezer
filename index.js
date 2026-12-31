// viboplr-deezer — deep Top Songs and auto-continue from Deezer's public API.
//
// Design notes:
//  - THE RIGHT ARTIST OR NOBODY. Deezer's search always returns something close
//    ("Nirvana" also brings Pearl Jam), so an artist is accepted only on a name
//    match (case, accents and punctuation ignored). Several artists can share a
//    name; the one with the most fans wins.
//  - RANK IS A SCORE, NOT PEOPLE. Deezer's `rank` runs to about a million and
//    would print as "979k", which reads as listeners. It is shown as 0-100.
//  - DEEZER REPORTS ERRORS WITH STATUS 200. Every body is checked for `error`.
//  - AUTO-CONTINUE IS A FALLBACK. Deezer knows songs like an ARTIST, not like a
//    song, so the manifest declares `fallback: true`: hosts that know the flag
//    ask the other auto-continue plugins first.
//  - WORKER RUNTIME. No fetch, only api.network.fetch, scoped to api.deezer.com.

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------
var API = "https://api.deezer.com";
// Two calls (search + radio) have to fit the host's 15s auto-continue budget.
var TIMEOUT_MS = 6000;
// Deezer allows 50 requests per 5 seconds.
var RATE_LIMIT = 45;
var RATE_WINDOW_MS = 5000;

var TOP_LIMIT = 100;
var RANK_MAX = 1000000;
var SEARCH_LIMIT = 10;

var DAY_MS = 24 * 60 * 60 * 1000;
var ARTIST_KEY = "artists";
var ARTIST_TTL_MS = 90 * DAY_MS;
var ARTIST_MISS_TTL_MS = 7 * DAY_MS;
var ARTIST_CACHE_MAX = 1000;

// One pick in four starts from the session's first song, so a long chain of
// suggestions doesn't drift away from what the user started with.
var SEED_RETURN_CHANCE = 0.25;
var MAX_SUGGESTIONS = 20;

// Names that mean "no particular artist". Deezer has an artist called "Various
// Artists", whose songs have nothing to do with the user's compilations.
var NOT_AN_ARTIST = { "various artists": 1, "various": 1, "unknown artist": 1, "unknown": 1 };

var api = null;
var random = Math.random;

// ---------------------------------------------------------------------------
// Names
// ---------------------------------------------------------------------------
function foldName(s) {
  return String(s || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

// Letters and numbers only: "Guns N Roses" = "Guns N' Roses". A name with none
// ("!!!") keeps its folded form, or every such name would be the same.
function looseName(s) {
  var folded = foldName(s);
  return folded.replace(/&/g, " and ").replace(/[^\p{L}\p{N}]+/gu, "") || folded;
}

// "There, There (2011 Remaster)" and "There There" are one song when deciding
// what was just heard.
function songKey(title, artist) {
  var bare = String(title || "").replace(/\s*[([\-–][^()[\]]*\bremaster(ed)?\b[^()[\]]*[)\]]?\s*$/i, "");
  return looseName(bare || title) + "|" + looseName(artist);
}

// "Goat, MC Yallah" → "Goat". Only for auto-continue, and only after the whole
// credit found nobody: "AC/DC" and "Simon & Garfunkel" are names, not credits.
function leadArtist(credit) {
  var lead = String(credit || "").split(/\s*[,;/&]\s*|\s+(?:feat\.?|ft\.?|featuring|with|vs\.?|x)\s+/i)[0].trim();
  return lead && lead !== String(credit).trim() ? lead : null;
}

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------
var sentAt = []; // send times of the last RATE_LIMIT requests, booked ones included

function waitForSlot() {
  var now = Date.now();
  var at = now;
  if (sentAt.length >= RATE_LIMIT) at = Math.max(now, sentAt[sentAt.length - RATE_LIMIT] + RATE_WINDOW_MS);
  sentAt.push(at);
  if (sentAt.length > RATE_LIMIT) sentAt.shift();
  if (at <= now) return Promise.resolve();
  return new Promise(function (resolve) { setTimeout(resolve, at - now); });
}

async function deezerGet(path) {
  await waitForSlot();
  var resp = await api.network.fetch(API + path, { timeoutMs: TIMEOUT_MS });
  if (resp.status !== 200) throw new Error("Deezer answered HTTP " + resp.status);
  var body = await resp.json();
  if (body && body.error) {
    // 800 = "no data": the id or the item doesn't exist.
    if (body.error.code === 800) return { data: [] };
    if (body.error.code === 4) throw new Error("Deezer is busy (too many requests)");
    throw new Error("Deezer error: " + (body.error.message || body.error.type || "unknown"));
  }
  if (!body || !Array.isArray(body.data)) throw new Error("Deezer sent an unexpected answer");
  return body;
}

// ---------------------------------------------------------------------------
// Artist name → Deezer artist
// ---------------------------------------------------------------------------
// One storage row holding { foldedName: { at, artist: { id, name, link } | null } },
// so artists looked up once don't each leave a row behind.
var artistsLoaded = null;

function loadArtists() {
  if (!artistsLoaded) {
    artistsLoaded = Promise.resolve(api.storage.get(ARTIST_KEY)).then(function (saved) {
      return new Map(Object.entries(saved && typeof saved === "object" ? saved : {}));
    }).catch(function (e) {
      api.log("warn", "Couldn't read the saved artist matches: " + message(e));
      return new Map();
    });
  }
  return artistsLoaded;
}

async function rememberArtist(key, artist) {
  var map = await loadArtists();
  map.delete(key); // re-added at the end: the map's order is oldest first
  map.set(key, { at: Date.now(), artist: artist });
  while (map.size > ARTIST_CACHE_MAX) map.delete(map.keys().next().value);
  try {
    await api.storage.set(ARTIST_KEY, Object.fromEntries(map));
  } catch (e) {
    api.log("warn", "Couldn't save an artist match: " + message(e));
  }
}

function pickArtist(name, candidates) {
  var folded = foldName(name);
  var loose = looseName(name);
  var best = null;
  var bestExact = false;
  candidates.forEach(function (c) {
    if (!c || !c.id || looseName(c.name) !== loose) return;
    // Same spelling beats same letters: "Goat" is not "G.O.A.T".
    var exact = foldName(c.name) === folded;
    if (!best || (exact && !bestExact) || (exact === bestExact && (c.nb_fan || 0) > (best.nb_fan || 0))) {
      best = c;
      bestExact = exact;
    }
  });
  return best && { id: best.id, name: best.name, link: best.link || "https://www.deezer.com/artist/" + best.id };
}

/** → { artist: {id, name, link} | null, cached } */
async function findArtist(name, opts) {
  var key = foldName(name);
  if (!key || NOT_AN_ARTIST[key]) return { artist: null, cached: false };
  if (!(opts && opts.fresh)) {
    var hit = (await loadArtists()).get(key);
    if (hit && Date.now() - hit.at < (hit.artist ? ARTIST_TTL_MS : ARTIST_MISS_TTL_MS)) {
      return { artist: hit.artist, cached: true };
    }
  }
  var body = await deezerGet("/search/artist?q=" + encodeURIComponent(name) + "&limit=" + SEARCH_LIMIT);
  var artist = pickArtist(name, body.data);
  await rememberArtist(key, artist);
  return { artist: artist, cached: false };
}

// An artist's songs from `path(id)`. A remembered id that now has nothing may
// have been merged into another on Deezer: look the name up once more.
async function artistSongs(name, path) {
  var found = await findArtist(name);
  if (!found.artist) return null;
  var songs = (await deezerGet(path(found.artist.id))).data;
  if (songs.length === 0 && found.cached) {
    var again = await findArtist(name, { fresh: true });
    if (!again.artist) return null;
    if (again.artist.id !== found.artist.id) {
      found = again;
      songs = (await deezerGet(path(found.artist.id))).data;
    }
  }
  return songs.length > 0 ? { artist: found.artist, songs: songs } : null;
}

// ---------------------------------------------------------------------------
// Top Songs
// ---------------------------------------------------------------------------
function score(rank) {
  var n = Math.round((Number(rank) || 0) / RANK_MAX * 100);
  return Math.max(1, Math.min(100, n));
}

// In Deezer's own order, which isn't strictly by rank.
function topItems(songs, artistName) {
  var seen = new Set();
  var items = [];
  songs.forEach(function (t) {
    if (!t || !t.title) return;
    var artist = (t.artist && t.artist.name) || artistName;
    var key = looseName(t.title) + "|" + looseName(artist);
    if (seen.has(key)) return;
    seen.add(key);
    items.push({ name: t.title, subtitle: artist, value: score(t.rank), maxValue: 100, libraryKind: "track" });
  });
  return items;
}

async function fetchTopTracks(entity) {
  try {
    var found = await artistSongs(entity && entity.name, function (id) {
      return "/artist/" + id + "/top?limit=" + TOP_LIMIT;
    });
    var items = found ? topItems(found.songs, found.artist.name) : [];
    if (items.length === 0) return { status: "not_found" };
    return { status: "ok", value: { items: items, _meta: { url: found.artist.link, providerName: "Deezer" } } };
  } catch (e) {
    api.log("warn", "Top Songs failed: " + message(e));
    return { status: "error", message: message(e) };
  }
}

// ---------------------------------------------------------------------------
// Auto-continue
// ---------------------------------------------------------------------------
// Suggestions are names only; some other plugin has to find a stream for them.
// When the host can't say, answer anyway.
async function hasPlaybackSource() {
  if (!api.plugins || typeof api.plugins.list !== "function") return true;
  try {
    return (await api.plugins.list()).some(function (p) {
      return p && p.enabled && p.status === "active" && p.capabilities && p.capabilities.streamResolvers > 0;
    });
  } catch (e) {
    api.log("warn", "Couldn't list the plugins: " + message(e));
    return true;
  }
}

function artistRadio(name) {
  return artistSongs(name, function (id) { return "/artist/" + id + "/radio"; });
}

function toTrack(t) {
  var album = t.album || {};
  return {
    title: t.title,
    artist_name: t.artist.name,
    album_title: album.title || null,
    duration_secs: t.duration || null,
    image_url: album.cover_big || album.cover_medium || null,
  };
}

function pickSuggestions(songs, request) {
  var skip = new Set();
  [request.current, request.sessionSeed].concat(request.recent || []).forEach(function (t) {
    if (t && t.title) skip.add(songKey(t.title, t.artistName));
  });
  var playing = [request.current.artistName, leadArtist(request.current.artistName)].filter(Boolean).map(looseName);
  var others = [];
  var same = [];
  songs.forEach(function (t) {
    if (!t || !t.title || !t.artist || !t.artist.name) return;
    var key = songKey(t.title, t.artist.name);
    if (skip.has(key)) return;
    skip.add(key);
    (playing.indexOf(looseName(t.artist.name)) !== -1 ? same : others).push(toTrack(t));
  });
  var count = Math.max(1, Math.min(Number(request.count) || 8, MAX_SUGGESTIONS));
  return others.concat(same).slice(0, count);
}

async function autoContinue(request) {
  try {
    if (!request || !request.current || request.formatFilter === "video") return null;
    var current = request.current.artistName;
    var seed = request.sessionSeed && request.sessionSeed.artistName;
    var credits = seed && random() < SEED_RETURN_CHANCE ? [seed, current] : [current, seed];
    if (!credits.some(Boolean) || !(await hasPlaybackSource())) return null;

    // The credit as written, then its first artist, then the other seed.
    var names = [];
    credits.filter(Boolean).forEach(function (credit) {
      [credit, leadArtist(credit)].forEach(function (n) {
        if (n && names.indexOf(n) === -1) names.push(n);
      });
    });
    for (var i = 0; i < names.length; i++) {
      var found = await artistRadio(names[i]);
      var tracks = found ? pickSuggestions(found.songs, request) : [];
      if (tracks.length > 0) return tracks;
    }
    return null;
  } catch (e) {
    api.log("warn", "Auto-continue failed: " + message(e));
    return null;
  }
}

// ---------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------
function message(e) {
  return (e && e.message) || String(e);
}

function activate(hostApi) {
  api = hostApi;
  artistsLoaded = null;
  sentAt = [];
  api.informationTypes.onFetch("artist_top_tracks", fetchTopTracks);
  if (api.playback && typeof api.playback.onAutoContinue === "function") {
    api.playback.onAutoContinue(autoContinue);
  }
}

function deactivate() {
  artistsLoaded = null;
  sentAt = [];
}

return {
  activate: activate,
  deactivate: deactivate,
  _testHooks: {
    pickArtist: pickArtist,
    leadArtist: leadArtist,
    songKey: songKey,
    score: score,
    waitForSlot: waitForSlot,
    setRandom: function (fn) { random = fn; },
    ARTIST_CACHE_MAX: ARTIST_CACHE_MAX,
  },
};
