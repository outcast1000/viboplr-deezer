// A fake plugin API: enough of it for activate() and the two handlers.
// `route(url: URL)` answers a request with a body, `{ status, body }`, or
// undefined for Deezer's "no data". Requests are recorded.
function makeHost(opts = {}) {
  const requests = [];
  const logs = [];
  const handlers = {};
  const saved = opts.saved || {};

  const api = {
    log: (level, message) => logs.push({ level, message }),
    network: {
      async fetch(url, init) {
        const u = new URL(url);
        requests.push({ path: u.pathname, query: Object.fromEntries(u.searchParams), host: u.host, init });
        const out = opts.route(u) ?? { error: { type: "DataException", message: "no data", code: 800 } };
        const wrapped = typeof out.status === "number" ? out : { status: 200, body: out };
        return { status: wrapped.status, json: async () => wrapped.body };
      },
    },
    storage: {
      async get(key) {
        if (opts.storageFails) throw new Error("disk full");
        return saved[key] && JSON.parse(JSON.stringify(saved[key]));
      },
      async set(key, value) {
        if (opts.storageFails) throw new Error("disk full");
        saved[key] = JSON.parse(JSON.stringify(value));
      },
    },
    informationTypes: { onFetch: (id, h) => { handlers[id] = h; } },
    playback: opts.noAutoContinue ? {} : { onAutoContinue: (h) => { handlers.next = h; } },
    plugins: {
      list: async () => opts.plugins || [{ id: "ytdlp", enabled: true, status: "active", capabilities: { streamResolvers: 1 } }],
    },
  };

  return { api, requests, logs, handlers, saved };
}

module.exports = { makeHost };
