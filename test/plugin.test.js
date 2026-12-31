const test = require("node:test");
const assert = require("node:assert/strict");
const { loadPlugin } = require("./harness/sandbox");
const { makeHost } = require("./harness/host");
const manifest = require("../manifest.json");

const RADIOHEAD = { id: 399, name: "Radiohead", link: "https://www.deezer.com/artist/399", nb_fan: 4152156 };
const song = (title, artist, rank = 500000) => ({
  title, rank, duration: 200, artist: { id: 1, name: artist }, album: { title: "An Album", cover_big: "https://cdn/x.jpg" },
});

function start(opts) {
  const host = makeHost(opts);
  const plugin = loadPlugin();
  plugin.activate(host.api);
  plugin._testHooks.setRandom(() => 0.9); // stay on the playing song's artist
  return { ...host, plugin, hooks: plugin._testHooks };
}

// Search answers from `artists`, /artist/<id>/<what> from `songs[id]`.
function catalog(artists, songs) {
  return (u) => {
    if (u.pathname === "/search/artist") return { data: artists };
    const id = u.pathname.split("/")[2];
    return songs[id] && { data: songs[id] };
  };
}

const top = (h, name) => h.handlers.artist_top_tracks({ kind: "artist", name, id: 0 });
const request = (over = {}) => ({
  current: { title: "Creep", artistName: "Radiohead", albumTitle: null, durationSecs: 238 },
  sessionSeed: null, recent: [], formatFilter: null, count: 8, ...over,
});

test("manifest declares what the plugin registers", () => {
  const h = start({ route: () => ({ data: [] }) });
  assert.deepEqual(manifest.contributes.informationTypes.map((t) => t.id), ["artist_top_tracks"]);
  assert.equal(typeof h.handlers.artist_top_tracks, "function");
  assert.equal(typeof h.handlers.next, "function");
  assert.deepEqual(manifest.contributes.autoContinue, { name: "Deezer", fallback: true });
  for (const p of manifest.permissions) assert.ok(manifest.permissionReasons[p], p);
});

test("activates on a host without auto-continue", () => {
  const h = start({ route: () => ({ data: [] }), noAutoContinue: true });
  assert.equal(h.handlers.next, undefined);
  assert.equal(typeof h.handlers.artist_top_tracks, "function");
});

// --- Artist matching ---

test("an artist is matched by name, never taken as the first hit", async () => {
  const h = start({ route: catalog([{ id: 1, name: "Pearl Jam", nb_fan: 9e6 }], { 1: [song("Alive", "Pearl Jam")] }) });
  assert.deepEqual(await top(h, "Nirvana"), { status: "not_found" });
  assert.equal(h.requests.length, 1);
});

test("accents, case and punctuation are ignored", () => {
  const { pickArtist } = start({ route: () => null }).hooks;
  const id = (name, list) => pickArtist(name, list)?.id;
  assert.equal(id("bjork", [{ id: 1, name: "Björk & Toffe" }, { id: 2, name: "Björk" }]), 2);
  assert.equal(id("ΜΙΚΗΣ ΘΕΟΔΩΡΑΚΗΣ", [{ id: 3, name: "Μίκης Θεοδωράκης" }]), 3);
  assert.equal(id("Guns N Roses", [{ id: 4, name: "Guns N' Roses" }]), 4);
  assert.equal(id("Simon and Garfunkel", [{ id: 5, name: "Simon & Garfunkel" }]), 5);
  assert.equal(id("!!!", [{ id: 6, name: "???" }, { id: 7, name: "!!!" }]), 7);
});

test("the same spelling beats the same letters, then most fans wins", () => {
  const { pickArtist } = start({ route: () => null }).hooks;
  assert.equal(pickArtist("Goat", [{ id: 1, name: "G.O.A.T", nb_fan: 9000 }, { id: 2, name: "Goat", nb_fan: 10 }]).id, 2);
  assert.equal(pickArtist("Genesis", [{ id: 1, name: "Genesis", nb_fan: 31 }, { id: 2, name: "Genesis", nb_fan: 1212025 }]).id, 2);
});

test("placeholder artists are never looked up", async () => {
  const h = start({ route: () => assert.fail("asked Deezer") });
  for (const name of ["Various Artists", "unknown artist", "V.A.", "V/A", "[Unknown]", "<unknown>", "", undefined]) {
    assert.deepEqual(await top(h, name), { status: "not_found" });
  }
});

// --- Top Songs ---

test("top songs keep Deezer's order, scored 0-100 and credited", async () => {
  const h = start({
    route: catalog([RADIOHEAD], { 399: [song("Creep", "Radiohead", 978547), song("No Surprises", "Radiohead", 703480), song("Let Down", "Radiohead", 897445), song("CREEP", "Radiohead", 5)] }),
  });
  const out = await top(h, "Radiohead");
  assert.equal(out.status, "ok");
  assert.deepEqual(out.value.items.map((i) => [i.name, i.value]), [["Creep", 98], ["No Surprises", 70], ["Let Down", 90]]);
  assert.deepEqual(out.value.items[0], { name: "Creep", subtitle: "Radiohead", value: 98, maxValue: 100, libraryKind: "track" });
  assert.deepEqual(out.value._meta, { url: RADIOHEAD.link, providerName: "Deezer" });
  assert.equal(h.requests[1].path, "/artist/399/top");
  assert.equal(h.requests[1].query.limit, "100");
  assert.ok(h.requests.every((r) => r.host === "api.deezer.com" && r.init.timeoutMs > 0));
});

test("a score is always 1-100", () => {
  const { score } = start({ route: () => null }).hooks;
  assert.deepEqual([undefined, 0, 1, 500000, 1200000].map(score), [1, 1, 1, 50, 100]);
});

test("errors sent with status 200 are errors, not empty lists", async () => {
  const quota = start({ route: () => ({ error: { type: "Exception", message: "Quota limit exceeded", code: 4 } }) });
  assert.deepEqual(await top(quota, "Radiohead"), { status: "error", message: "Deezer is busy (too many requests)" });
  assert.equal(quota.saved.artists, undefined, "a failure is not remembered as a miss");
  const down = start({ route: () => ({ status: 503, body: {} }) });
  assert.equal((await top(down, "Radiohead")).status, "error");
  const html = start({ route: () => ({ status: 200, body: null }) });
  assert.equal((await top(html, "Radiohead")).status, "error");
});

test("editions of one song are one row, at the best score", async () => {
  const h = start({ route: catalog([RADIOHEAD], { 399: [song("Heroes", "X", 500000), song("Heroes (2017 Remaster)", "X", 850000), song("Heroes (Live)", "X", 300000)] }) });
  assert.deepEqual((await top(h, "Radiohead")).value.items.map((i) => [i.name, i.value]), [["Heroes", 85], ["Heroes (Live)", 30]]);
});

test("a song is recognised across editions, and only those", () => {
  const { songKey } = start({ route: () => null }).hooks;
  const same = (a, b) => songKey(a, "x") === songKey(b, "x");
  assert.ok(same("Semi-Charmed Life", "Semi-Charmed Life - 2011 Remaster"));
  assert.ok(same("Re-Make / Re-Model", "Re-Make / Re-Model - Remastered 1999"));
  assert.ok(same("Song", "Song (Remastered 2009) [Explicit] - Bonus Track"));
  assert.ok(!same("Semi-Charmed Life", "Semi-Automatic - 2011 Remaster"));
  assert.ok(!same("Transmission", "Transmission - Live / 2007 Remaster"));
  assert.ok(!same("दिल", "दाल"));
});

test("marks that tell names apart are kept", () => {
  const { pickArtist } = start({ route: () => null }).hooks;
  assert.equal(pickArtist("バンド", [{ id: 1, name: "ハンド" }]), null);
  assert.equal(pickArtist("バンド", [{ id: 2, name: "バンド" }]).id, 2);
});

// --- Remembered artists ---

test("an artist match is remembered across restarts, a miss for less long", async () => {
  const saved = {};
  const route = catalog([RADIOHEAD], { 399: [song("Creep", "Radiohead")] });
  await top(start({ route, saved }), "Radiohead");
  const again = start({ route, saved });
  await top(again, "RADIOHEAD");
  assert.deepEqual(again.requests.map((r) => r.path), ["/artist/399/top"]);

  await top(again, "Nobody");
  const asked = () => again.requests.filter((r) => r.path === "/search/artist").length;
  assert.equal(asked(), 1);
  await top(again, "Nobody");
  assert.equal(asked(), 1);
  saved.artists.nobody.at -= 8 * 24 * 3600 * 1000;
  saved.artists.radiohead.at -= 8 * 24 * 3600 * 1000;
  const later = start({ route, saved });
  await top(later, "Nobody");
  await top(later, "Radiohead");
  assert.deepEqual(later.requests.map((r) => r.path), ["/search/artist", "/artist/399/top"]);
});

test("a remembered artist that now has nothing is looked up again", async () => {
  const saved = { artists: { radiohead: { at: Date.now(), artist: { id: 7, name: "Radiohead", link: "x" } } } };
  const h = start({ route: catalog([RADIOHEAD], { 399: [song("Creep", "Radiohead")] }), saved });
  assert.equal((await top(h, "Radiohead")).status, "ok");
  assert.equal(saved.artists.radiohead.artist.id, 399);
});

test("remembered artists are capped, oldest out first", async () => {
  const saved = { artists: {} };
  const h0 = start({ route: () => null });
  for (let i = 0; i < h0.hooks.ARTIST_CACHE_MAX; i++) saved.artists["artist " + i] = { at: Date.now(), artist: null };
  const h = start({ route: catalog([RADIOHEAD], { 399: [song("Creep", "Radiohead")] }), saved });
  await top(h, "Radiohead");
  assert.equal(Object.keys(saved.artists).length, h0.hooks.ARTIST_CACHE_MAX);
  assert.ok(saved.artists.radiohead && !saved.artists["artist 0"] && saved.artists["artist 1"]);
});

test("broken storage doesn't stop the lookup", async () => {
  const h = start({ route: catalog([RADIOHEAD], { 399: [song("Creep", "Radiohead")] }), storageFails: true });
  assert.equal((await top(h, "Radiohead")).status, "ok");
  assert.ok(h.logs.length > 0);
});

// --- Auto-continue ---

test("suggests other artists first, without what was just heard", async () => {
  const h = start({
    route: catalog([RADIOHEAD], {
      399: [song("There, There (2011 Remaster)", "Radiohead"), song("Lucky", "Radiohead"), song("Maps", "Yeah Yeah Yeahs"), song("Creep", "Radiohead"), song("Us and Them", "Pink Floyd"), song("Maps", "Yeah Yeah Yeahs")],
    }),
  });
  const out = await h.handlers.next(request({
    recent: [{ title: "There There", artistName: "Radiohead" }],
    sessionSeed: { title: "Us And Them", artistName: "Pink Floyd" },
  }));
  assert.deepEqual(out.map((t) => t.title), ["Maps", "Lucky"]);
  assert.deepEqual(out[0], { title: "Maps", artist_name: "Yeah Yeah Yeahs", album_title: "An Album", duration_secs: 200, image_url: "https://cdn/x.jpg" });
  assert.equal(h.requests.at(-1).path, "/artist/399/radio");
});

test("a credit's first artist counts as the one playing", async () => {
  const h = start({ route: catalog([{ id: 8, name: "Goat" }], { 8: [song("Let It Burn", "Goat"), song("Monaka", "Kikagaku Moyo")] }) });
  const out = await h.handlers.next(request({ current: { title: "Goatman", artistName: "Goat, MC Yallah" } }));
  assert.deepEqual(out.map((t) => t.title), ["Monaka", "Let It Burn"]);
});

test("answers with no more than asked for", async () => {
  const songs = Array.from({ length: 25 }, (_, i) => song("Song " + i, "Band " + i));
  const h = start({ route: catalog([RADIOHEAD], { 399: songs }) });
  assert.equal((await h.handlers.next(request({ count: 3 }))).length, 3);
});

test("sometimes goes back to the session's first artist", async () => {
  const h = start({ route: catalog([RADIOHEAD, { id: 5, name: "Blur" }], { 5: [song("Lazy", "Suede")], 399: [song("Maps", "Yeah Yeah Yeahs")] }) });
  h.hooks.setRandom(() => 0.1);
  const out = await h.handlers.next(request({ sessionSeed: { title: "Song 2", artistName: "Blur" } }));
  assert.equal(out[0].title, "Lazy");
});

test("an unknown credit falls back to its first artist, then the session's", async () => {
  const route = catalog([{ id: 8, name: "Goat" }, RADIOHEAD], { 8: [song("Run", "Kikagaku Moyo")], 399: [song("Maps", "Yeah Yeah Yeahs")] });
  const credit = (artistName, sessionSeed = null) => request({ current: { title: "X", artistName }, sessionSeed });
  assert.equal((await start({ route }).handlers.next(credit("Goat, MC Yallah")))[0].title, "Run");
  assert.equal((await start({ route }).handlers.next(credit("Nobody", { title: "Creep", artistName: "Radiohead" })))[0].title, "Maps");
  assert.equal(await start({ route }).handlers.next(credit("Nobody")), null);
});

test("a band Deezer knows is never cut down to its first word", async () => {
  const h = start({ route: catalog([{ id: 1, name: "Earth, Wind & Fire" }, { id: 2, name: "Earth" }], { 1: [], 2: [song("Drone", "Sunn O)))")] }) });
  assert.equal(await h.handlers.next(request({ current: { title: "September", artistName: "Earth, Wind & Fire" } })), null);
});

test("placeholder credits are not looked up, not even their first part", async () => {
  const h = start({ route: () => assert.fail("asked Deezer") });
  assert.equal(await h.handlers.next(request({ current: { title: "X", artistName: "V/A" } })), null);
});

test("all lookups of one suggestion fit the host's 15 seconds", async (t) => {
  t.mock.timers.enable({ apis: ["Date"] });
  const h = start({ route: () => { t.mock.timers.tick(5500); return { data: [] }; } });
  const out = await h.handlers.next(request({ current: { title: "X", artistName: "A, B" }, sessionSeed: { title: "Y", artistName: "C, D" } }));
  assert.equal(out, null);
  assert.deepEqual(h.requests.map((r) => r.init.timeoutMs), [6000, 6000, 2000]);
});

test("credits are split only where a credit is", () => {
  const { leadArtist } = start({ route: () => null }).hooks;
  assert.equal(leadArtist("Goat feat. MC Yallah"), "Goat");
  assert.equal(leadArtist("Radiohead"), null);
  assert.equal(leadArtist("Florence and the Machine"), null);
  assert.equal(leadArtist("Charli XCX"), null);
});

test("stays quiet for videos, unknown artists and when nothing can stream", async () => {
  const silent = { route: () => assert.fail("asked Deezer") };
  assert.equal(await start(silent).handlers.next(request({ formatFilter: "video" })), null);
  assert.equal(await start(silent).handlers.next(request({ current: { title: "Clip", artistName: null } })), null);
  const off = [{ id: "ytdlp", enabled: false, status: "active", capabilities: { streamResolvers: 1 } }];
  assert.equal(await start({ ...silent, plugins: off }).handlers.next(request()), null);
});

test("a failure is no suggestion, never a throw", async () => {
  const h = start({ route: () => ({ status: 500, body: {} }) });
  assert.equal(await h.handlers.next(request()), null);
  assert.equal(h.logs.at(-1).level, "warn");
});

// --- Rate limit ---

test("the 46th request in five seconds waits", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  const { waitForSlot } = start({ route: () => null }).hooks;
  let done = 0;
  for (let i = 0; i < 46; i++) waitForSlot().then(() => done++);
  await new Promise((r) => setImmediate(r));
  assert.equal(done, 45);
  t.mock.timers.tick(5000);
  await new Promise((r) => setImmediate(r));
  assert.equal(done, 46);
});
