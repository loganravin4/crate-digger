/* eslint-disable @typescript-eslint/no-require-imports -- node --require only loads CommonJS */
// Preload for a load test: Neon becomes local Postgres (port 5544, database crate), other hosts are fakes
const real = globalThis.fetch;
const http = require("node:http");
const pg = require("pg");
const raw = { getTypeParser: () => (v) => v };
let pool;
async function neonLocal(init) {
  pool ??= new pg.Pool({ host: "127.0.0.1", port: 5544, user: "postgres", database: "crate", max: 20 });
  const { query, params } = JSON.parse(init.body);
  await wait(5);
  try {
    const r = await pool.query({ text: query, values: params, rowMode: "array", types: raw });
    return json({ command: r.command, rowCount: r.rowCount, rows: r.rows, fields: r.fields.map((f) => ({ name: f.name, dataTypeID: f.dataTypeID })), rowAsArray: true });
  } catch (e) { return new Response(JSON.stringify({ message: e.message, code: e.code }), { status: 400 }); }
}
const n = { neon: 0, deezer: 0, deezerQuota: 0, wikipedia: 0, model: 0, other: 0 };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const json = (o) => new Response(JSON.stringify(o), { headers: { "content-type": "application/json" } });
let hits = [];
globalThis.fetch = async (input, init) => {
  const url = new URL(typeof input === "string" ? input : input.url ?? String(input));
  if (/neon\.(tech|local)$/.test(url.hostname)) { n.neon++; return neonLocal(init); }
  if (url.hostname === "api.deezer.com") {
    n.deezer++;
    await wait(120 + Math.random() * 120);
    const now = Date.now();
    hits = hits.filter((t) => now - t < 5000);
      // The real quota, so the test fails the way production would
    if (hits.length >= 50) { n.deezerQuota++; return json({ error: { type: "Exception", message: "Quota limit exceeded", code: 4 } }); }
    hits.push(now);
    const q = url.searchParams.get("q") ?? "";
    const real1 = /real (\d+)/i.exec(q);
    if (url.pathname === "/search" && real1) {
      const title = `Real ${real1[1]}`;
      return json({ data: [{ id: 1, title, title_short: title, rank: 300000, artist: { id: 1, name: "X" }, contributors: [], album: { id: 5, title: "Y" } }] });
    }
    if (/^\/album\/\d+$/.test(url.pathname)) return json({ id: 5, title: "Y", release_date: "2015-01-01" });
    return json({ data: [] });
  }
  if (url.hostname.endsWith("wikipedia.org")) { n.wikipedia++; await wait(150); return json({ query: { search: [] } }); }
  if (/googleapis|openrouter|cloudflare/.test(url.hostname)) {
    n.model++;
    await wait(2000 + Math.random() * 6000);
    const text = JSON.stringify({ correct: false, canonical: "", fame: "deep", reason: "" });
    return json({ output_text: text, choices: [{ message: { content: text } }] });
  }
  if (url.hostname === "localhost" || url.hostname === "127.0.0.1") return real(input, init);
  n.other++;
  if (process.env.STUB_ALLOW_OTHER) return real(input, init);
  throw new Error(`blocked outside call to ${url.hostname}`);
};
if (process.env.STUB_STATS) {
  const lag = require("node:perf_hooks").monitorEventLoopDelay(); lag.enable();
  http.createServer((_, r) => r.end(JSON.stringify({ ...n, rssMB: Math.round(process.memoryUsage().rss / 1e6), heapMB: Math.round(process.memoryUsage().heapUsed / 1e6), cpuS: Math.round(process.cpuUsage().user / 1e6), lagP99ms: Math.round(lag.percentile(99) / 1e6) }))).on("error", () => {}).listen(+process.env.STUB_STATS, "127.0.0.1");
}
