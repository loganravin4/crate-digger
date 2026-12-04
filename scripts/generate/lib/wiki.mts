import { sparql, wiki } from "./http.mts";

/** Same normalization as the game (src/lib/match.ts): case, accents, "&", leading "the", punctuation. */
export function normalize(raw: string): string {
  let s = raw.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/&/g, " and ").replace(/\$/g, "s").trim();
  s = s.replace(/^the\s+/, "");
  return s.replace(/[^a-z0-9]+/g, "");
}

const JUNK = /^(List|Lists) of |discography|videography|filmography| in popular culture|\(disambiguation\)|^Template:|^Category:| line-?ups?$| members$/i;

/** Article title to a display answer: drop the disambiguator, skip lists and meta pages. */
export function display(title: string): string | null {
  if (JUNK.test(title)) return null;
  const t = title.replace(/\s*\([^)]*\)\s*$/, "").trim();
  return t.length >= 1 && t.length <= 80 ? t : null;
}

export type Category = { name: string; size: number };

/** Every subcategory of a category, with its article count. */
export async function subcategories(cat: string): Promise<Category[]> {
  const out: Category[] = [];
  let cont = {};
  for (;;) {
    const d = await wiki({ action: "query", generator: "categorymembers", gcmtitle: `Category:${cat}`, gcmtype: "subcat", gcmlimit: "500", prop: "categoryinfo", ...cont });
    for (const p of d.query?.pages ?? []) out.push({ name: p.title.replace(/^Category:/, ""), size: p.categoryinfo?.pages ?? 0 });
    if (!d.continue) return out;
    cont = d.continue;
  }
}

/** Article titles in a category (no subcategories). */
export async function categoryArticles(cat: string): Promise<string[]> {
  const out: string[] = [];
  let cont = {};
  for (;;) {
    const d = await wiki({ action: "query", list: "categorymembers", cmtitle: `Category:${cat}`, cmlimit: "500", cmnamespace: "0", ...cont });
    for (const m of d.query?.categorymembers ?? []) out.push(m.title);
    if (!d.continue) return out;
    cont = d.continue;
  }
}

/** Titles of song articles whose title contains a word. */
export async function songsWithWord(word: string, max = 1500): Promise<string[]> {
  const out: string[] = [];
  const re = new RegExp(`\\b${word}\\b`, "i");
  let offset = "0";
  while (out.length < max) {
    const d = await wiki({ action: "query", list: "search", srsearch: `intitle:${word} hastemplate:"Infobox song"`, srlimit: "500", srprop: "", sroffset: offset });
    for (const h of d.query?.search ?? []) if (re.test(h.title.replace(/\s*\([^)]*\)\s*$/, ""))) out.push(h.title);
    if (!d.continue) break;
    offset = String(d.continue.sroffset);
  }
  return out;
}

export type Signals = { title: string; views: number; redirects: string[]; asked?: string; description?: string };

/**
 * Pageviews over the last 60 days and redirect titles, per article. Redirects become aliases.
 * Titles that are themselves redirects resolve to their target.
 */
export async function articleSignals(titles: string[], { redirects = true } = {}): Promise<Map<string, Signals>> {
  const out = new Map<string, Signals>();
  for (let i = 0; i < titles.length; i += 50) {
    const batch = titles.slice(i, i + 50);
    let cont = {};
    for (let guard = 0; guard < 40; guard++) {
      const d = await wiki({
        action: "query",
        titles: batch.join("|"),
        prop: redirects ? "pageviews|redirects" : "pageviews|description",
        pvipdays: "60",
        rdnamespace: "0",
        rdlimit: "max",
        rdprop: "title|fragment",
        redirects: "1",
        ...cont,
      });
      const alias = new Map((d.query?.redirects ?? []).map((r) => [r.to, r.from]));
      for (const p of d.query?.pages ?? []) {
        if (p.missing) continue;
        const entry = out.get(p.title) ?? { title: p.title, views: 0, redirects: [], asked: alias.get(p.title) };
        if (p.pageviews) entry.views = Object.values(p.pageviews).reduce<number>((a, b) => a + (b ?? 0), 0);
        if (p.description) entry.description = p.description;
        // A redirect to a section ("Flo Rida#Singles") is a song or album folded into the page, not another name.
        for (const r of p.redirects ?? []) if (!r.fragment) entry.redirects.push(r.title);
        out.set(p.title, entry);
      }
      if (!d.continue) break;
      cont = d.continue;
    }
  }
  return out;
}

const GENRES = { hiphop: "Q11401", pop: "Q37073" };
let closures: Record<string, Set<string>> | undefined;

/** Genre ids under hip-hop and pop, for sorting subjects into packs. */
async function genreClosures(): Promise<Record<string, Set<string>>> {
  if (closures) return closures;
  const found: Record<string, Set<string>> = {};
  for (const [pack, q] of Object.entries(GENRES)) {
    const rows = await sparql(`SELECT ?g WHERE { ?g wdt:P279* wd:${q} . }`);
    found[pack] = new Set(rows.map((r) => r.g.split("/").pop()!));
  }
  closures = found;
  return found;
}

export type Facts = { sitelinks: number; packs: Set<string> };

/** For enwiki titles: Wikidata sitelink count (how many wikis cover it) and which packs its genres fit. */
export async function subjectFacts(titles: string[]): Promise<Map<string, Facts>> {
  const sets = await genreClosures();
  const out = new Map<string, Facts>();
  for (let i = 0; i < titles.length; i += 80) {
    const batch = titles.slice(i, i + 80);
    const values = batch.map((t) => `"${t.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"@en`).join(" ");
    const rows = await sparql(`SELECT ?title ?sl ?g WHERE {
      VALUES ?title { ${values} }
      ?page schema:name ?title ; schema:isPartOf <https://en.wikipedia.org/> ; schema:about ?item .
      ?item wikibase:sitelinks ?sl .
      OPTIONAL { ?item wdt:P136 ?g . }
    }`);
    for (const r of rows) {
      const f = out.get(r.title) ?? { sitelinks: Number(r.sl), packs: new Set<string>() };
      const g = r.g?.split("/").pop();
      for (const [pack, set] of Object.entries(sets)) if (g && set.has(g)) f.packs.add(pack);
      out.set(r.title, f);
    }
  }
  return out;
}
