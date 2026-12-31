#!/usr/bin/env node
// Run the plugin against the REAL Deezer API, the way the worker would (same
// sandbox, api.network.fetch limited to the manifest's hosts). Not part of
// `npm test`: it needs the network.
//
//   node scripts/live.cjs top "Radiohead"
//   node scripts/live.cjs next "Radiohead" "Creep"
const { loadPlugin } = require("../test/harness/sandbox");
const manifest = require("../manifest.json");

const allowed = manifest.permissions.filter((p) => p.startsWith("network:")).map((p) => p.slice(8));
const handlers = {};
const saved = {};

const api = {
  log: (level, message) => console.error(`[${level}] ${message}`),
  network: {
    async fetch(url, init = {}) {
      const host = new URL(url).hostname;
      if (!allowed.includes(host)) throw new Error(`PermissionError: network:${host} not in manifest`);
      const r = await fetch(url, { headers: init.headers, signal: AbortSignal.timeout(init.timeoutMs || 15000) });
      const text = await r.text();
      return { status: r.status, text: async () => text, json: async () => JSON.parse(text) };
    },
  },
  storage: { get: async (k) => saved[k], set: async (k, v) => { saved[k] = v; } },
  informationTypes: { onFetch: (id, h) => { handlers[id] = h; } },
  playback: { onAutoContinue: (h) => { handlers.next = h; } },
};

(async () => {
  const [mode, artist, title] = process.argv.slice(2);
  if (!artist || (mode !== "top" && mode !== "next")) {
    console.error("usage: live.cjs top <artist> | next <artist> <title>");
    process.exit(2);
  }
  loadPlugin().activate(api);
  const started = Date.now();
  const out = mode === "top"
    ? await handlers.artist_top_tracks({ kind: "artist", name: artist, id: 0 })
    : await handlers.next({ current: { title: title || "", artistName: artist }, sessionSeed: null, recent: [], formatFilter: null, count: 8 });
  console.log(JSON.stringify(out, null, 2));
  console.error(`(${Date.now() - started} ms)`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
