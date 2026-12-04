// One request at a time to Wikimedia, cached on disk so reruns cost nothing.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const UA = "CrateDiggerGenerator/0.1 (music trivia prompt generator)";
const GAP_MS = 1000;
const CACHE = path.resolve(import.meta.dirname, "../.cache");
const TTL_MS = 14 * 24 * 3600 * 1000;
fs.mkdirSync(CACHE, { recursive: true });

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let last = 0;
export const stats = { network: 0, cached: 0 };

/** The slice of an action API reply the generator reads. Every field is optional because queries differ. */
export type WikiReply = {
  query?: {
    pages?: WikiPage[];
    categorymembers?: { title: string }[];
    search?: { title: string }[];
    redirects?: { from: string; to: string }[];
  };
  continue?: Record<string, string>;
};
export type WikiPage = {
  title: string;
  missing?: boolean;
  categoryinfo?: { pages?: number };
  pageviews?: Record<string, number | null>;
  description?: string;
  redirects?: { title: string; fragment?: string }[];
};

async function cached<T>(key: string, fetcher: () => Promise<T>): Promise<T> {
  const file = path.join(CACHE, crypto.createHash("sha1").update(key).digest("hex") + ".json");
  try {
    if (Date.now() - fs.statSync(file).mtimeMs < TTL_MS) {
      stats.cached++;
      return JSON.parse(fs.readFileSync(file, "utf8")) as T;
    }
  } catch {}
  const data = await fetcher();
  fs.writeFileSync(file, JSON.stringify(data));
  return data;
}

async function polite<T>(url: string, init: RequestInit & { headers?: Record<string, string> } = {}): Promise<T> {
  for (let attempt = 0; attempt < 20; attempt++) {
    const wait = last + GAP_MS - Date.now();
    if (wait > 0) await sleep(wait);
    last = Date.now();
    stats.network++;
    try {
      const res = await fetch(url, { ...init, headers: { "User-Agent": UA, "Api-User-Agent": UA, ...init.headers }, signal: AbortSignal.timeout(65000) });
      if (res.ok) return (await res.json()) as T;
      const retry = Math.min(300, Math.max(Number(res.headers.get("retry-after")) || 10, 15 * attempt));
      process.stderr.write(` [${res.status} ${retry}s]`);
      await sleep(retry * 1000);
    } catch (e) {
      process.stderr.write(` [${(e as Error).name}]`);
      await sleep(5000);
    }
  }
  throw new Error(`Gave up on ${url.slice(0, 120)}`);
}

/** English Wikipedia action API. */
export function wiki(params: Record<string, string>): Promise<WikiReply> {
  const url = `https://en.wikipedia.org/w/api.php?${new URLSearchParams({ format: "json", formatversion: "2", ...params })}`;
  return cached(url, () => polite<WikiReply>(url));
}

/** Wikidata Query Service, one row per result with each variable's value. Keep queries small: big aggregates time out on the public endpoint. */
export function sparql(query: string): Promise<Record<string, string>[]> {
  return cached(query, async () => {
    const data = await polite<{ results: { bindings: Record<string, { value: string }>[] } }>("https://query.wikidata.org/sparql", {
      method: "POST",
      headers: { Accept: "application/sparql-results+json", "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ query }),
    });
    return data.results.bindings.map((b) => Object.fromEntries(Object.entries(b).map(([k, v]) => [k, v.value])));
  });
}
