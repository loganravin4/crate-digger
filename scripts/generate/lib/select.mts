// What the curated packs are about, derived from data instead of typed lists:
//   artists  every act with RULES.minHits Billboard Year-End Hot 100 hits since SINCE and RULES.minFans
//            Deezer fans, as lead or featured artist, plus album acts the radio missed: a Billboard 200
//            number-one album and RULES.albumActFans fans
//   packs    from the genre Deezer files most of an act's releases under
//   albums   the biggest acts of each pack, number-one albums counted (deezer.mts keeps those with five studio albums)
//   words    the words most year-end hit titles share, each given to the pack whose hits use it most
//   themes   kinds of title word (a color, a number), each kept if enough year-end hits have one and given
//            to the pack whose hits use it most
//   members  groups among the acts, with members from Wikidata (matched by Deezer id), best known first
//            by how many Wikipedias write about them
// Only the rules below are hand-set. Rerunning picks up next year's charts on its own.

import type { TierId } from "../../../src/lib/tiers.ts";
import { ANY_NUMBER } from "../../../src/lib/words.ts";
import { artistById, artistGenre, chartHits, cleanTitle, exactArtist, findWord, numberOneHits, OFFENSIVE, parallel } from "./catalog.mts";
import { sparql } from "./http.mts";
import type { Pack } from "./types.mts";
import { normalize } from "./wiki.mts";

export const SINCE = 2000;

export const RULES = {
  /** Year-End Hot 100 entries (lead or featured) that make an act mainstream. */
  minHits: 2,
  minFans: 250_000,
  /** An act with a number-one album and no chart run needs this many fans: past the Christmas records and cast albums. */
  albumActFans: 1_000_000,
  /** A number-one album counts as this many hits when ranking acts. */
  numberOneWeight: 2,
  /** Song prompts per pack, biggest acts first. */
  songs: { general: 60, hiphop: 80, pop: 70 } as Record<Pack, number>,
  /** General is the whole shop: it also takes this many of the biggest Hip-Hop and Pop acts. */
  generalStars: 15,
  /** Album prompts tried per pack, biggest acts first; acts with fewer than five studio albums drop out. */
  albums: 25,
  /** A word needs this many year-end hits with it in the title; in more than `wordMax` it's filler. */
  wordMin: 8,
  wordMax: 120,
  words: 12,
  /** Year-end hits a theme needs, any of its words counted, to be a prompt. */
  themeMin: 15,
  /** Themes a pack takes at most, so each pack gets some. */
  themesPerPack: 2,
  /** Members a group needs for a members prompt (two only for an act Wikidata calls a duo); past `groupMax` it's a rotating lineup, not a band people can name. */
  groupMin: 2,
  groupMax: 10,
};

/**
 * Kinds of title word. Which ones become prompts is up to the charts (RULES.themeMin); the lists only say
 * what counts, and the judge accepts any of them, so they're generous: "Lavender Haze" is a color.
 */
export const THEMES = {
  color: {
    label: "a color",
    words: "red blue green black white yellow pink purple violet lavender lilac gold golden silver orange grey gray brown scarlet crimson indigo navy teal turquoise maroon magenta ivory emerald".split(" "),
  },
  number: {
    label: "a number",
    words: [
      ...("zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen " +
        "twenty thirty forty fifty sixty seventy eighty ninety hundred thousand million billion").split(" "),
      ANY_NUMBER,
    ],
  },
  weather: {
    label: "weather",
    words: "rain raining rainy rainbow sun sunny sunshine snow snowing snowman storm stormy thunder lightning wind windy cloud clouds cloudy hurricane tornado fog hail frost ice weather".split(" "),
  },
  money: {
    label: "money",
    words: "money cash dollar dollars rich richer bank bands racks paid paycheck diamond diamonds millionaire billionaire cents dime".split(" "),
  },
  place: {
    label: "a place",
    words: [
      ..."california texas vegas paris london tokyo hollywood atlanta chicago tennessee georgia carolina alabama brooklyn detroit memphis america miami boston nashville kentucky mississippi florida seattle dallas houston harlem compton rome berlin mexico africa jamaica oklahoma ohio colorado montana arizona".split(" "),
      "new york", "new orleans", "los angeles", "san francisco", "las vegas", "l.a.",
    ],
  },
  sky: {
    label: "something in the sky",
    words: "moon moonlight stars star starlight sky skies heaven planet planets galaxy comet satellite constellation".split(" "),
  },
} as const satisfies Record<string, { label: string; words: readonly string[] }>;
export type ThemeId = keyof typeof THEMES;

/** Deezer genre ids to packs; everything else is General. */
const GENRE_PACK: Record<number, Pack> = { 116: "hiphop", 165: "hiphop", 132: "pop", 16: "pop" };

/** Words in titles that say nothing on their own. */
const STOPWORDS = new Set(
  ("a an the and or but if of in on at to for from by with without into onto over under up down out off about as is are was were be been am " +
    "i me my mine you your yours u ur he him his she her hers it its we us our they them their this that these those what who how when where why " +
    "im youre dont cant wont aint ive ill id its thats lets gonna wanna gotta not no yes oh ooh yeah hey la na da so too just all some " +
    "do does did got get gets go goes going make made can could would should will shall one two like feat remix version edit part " +
    // Common verbs and adverbs: a crate of every title with "know" in it is no crate at all.
    "know back let take away need way now more again right look want say never better come still really ever only feel think tell give " +
    "keep see put call stay leave thing things every everything nothing something someone somebody nobody another song around last gone wait talk")
    .split(" "),
);

export type Act = { id: number; name: string; fans: number; hits: number; ones: number; pack: Pack };
export type Member = [name: string, tier: TierId, aliases?: string[]];
export type Group = { act: Act; members: Member[] };
export type Selection = {
  songs: Record<Pack, Act[]>;
  albums: Record<Pack, Act[]>;
  words: Record<Pack, string[]>;
  themes: Record<Pack, ThemeId[]>;
  groups: Record<Pack, Group[]>;
  years: number[];
};

/** "Missy Elliott featuring Nas, Eve and Q-Tip" to its credited names: the featured split is certain, the list split only if the whole doesn't resolve. */
export function creditChunks(credit: string): { whole: string[]; parts: string[][] } {
  const chunks = credit.split(/\s+(?:featuring|feat\.?|ft\.?|with|x|vs\.?)\s+/i).map((c) => c.trim()).filter(Boolean);
  return { whole: chunks, parts: chunks.map((c) => c.split(/\s*,\s*|\s+and\s+|\s+&\s+/i).map((p) => p.trim()).filter(Boolean)) };
}

/** Distinct title words that carry meaning: "Shake It Off" -> ["shake"]. */
export function titleWords(title: string): string[] {
  const words = cleanTitle(title)
    .toLowerCase()
    .replace(/[’']/g, "")
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3 && !STOPWORDS.has(w) && !/^\d+$/.test(w) && !OFFENSIVE.test(w));
  return [...new Set(words)];
}

/** Tiers for a handful of names, best known first: the top third Radio Edit, the next one the Staff Pick, the last one the Holy Grail. */
export function smallListTiers(n: number): TierId[] {
  const radio = Math.max(1, Math.round(n / 3));
  return Array.from({ length: n }, (_, i): TierId => {
    if (i === n - 1) return "holy-grail";
    if (i < radio) return "radio-edit";
    if (i === radio) return "staff-pick";
    return i < n - 2 ? "album-track" : "b-side";
  });
}

async function resolveCredits(credits: string[], log: (m: string) => void): Promise<Map<string, Act[]>> {
  const seen = new Map<string, Promise<Awaited<ReturnType<typeof exactArtist>>>>();
  const look = (name: string) => {
    const key = normalize(name);
    if (!seen.has(key)) seen.set(key, exactArtist(name).catch(() => null));
    return seen.get(key)!;
  };
  const out = new Map<string, Act[]>();
  await parallel(credits, async (credit) => {
    const { whole, parts } = creditChunks(credit);
    const acts: Act[] = [];
    for (let i = 0; i < whole.length; i++) {
      // "Macklemore & Ryan Lewis" and "Florence + the Machine" are names; "Eve and Q-Tip" is a list.
      const one = await look(whole[i]);
      const found = one ? [one] : (await Promise.all(parts[i].length > 1 ? parts[i].map(look) : [])).filter((a) => a !== null);
      for (const a of found) acts.push({ id: a.id, name: a.name, fans: a.nb_fan ?? 0, hits: 0, ones: 0, pack: "general" });
    }
    out.set(credit, acts);
  });
  log(`  resolved ${seen.size} names in ${credits.length} credits`);
  return out;
}

async function members(acts: Act[]): Promise<Group[]> {
  const groups: Group[] = [];
  // Small batches: the public Wikidata endpoint times out on big ones.
  for (let i = 0; i < acts.length; i += 40) {
    const batch = acts.slice(i, i + 40);
    const rows = await sparql(`SELECT ?deezer ?member ?memberLabel ?memberDeezer ?links (GROUP_CONCAT(DISTINCT ?alt; separator="|") AS ?alts) WHERE {
      VALUES ?deezer { ${batch.map((a) => `"${a.id}"`).join(" ")} }
      ?group wdt:P2722 ?deezer .
      { ?member wdt:P463 ?group } UNION { ?group wdt:P527 ?member }
      ?member wdt:P31 wd:Q5 .
      OPTIONAL { ?member wdt:P2722 ?memberDeezer }
      OPTIONAL { ?member wikibase:sitelinks ?links }
      OPTIONAL { ?member skos:altLabel ?alt FILTER(lang(?alt) = "en") }
      SERVICE wikibase:label { bd:serviceParam wikibase:language "en,mul". }
    } GROUP BY ?deezer ?member ?memberLabel ?memberDeezer ?links`).catch(() => []);
    // Two listed members is a duo only when Wikidata says so; otherwise it's a band it half-lists.
    const duos = new Set(
      (
        await sparql(`SELECT DISTINCT ?deezer WHERE {
      VALUES ?deezer { ${batch.map((a) => `"${a.id}"`).join(" ")} }
      ?group wdt:P2722 ?deezer ; wdt:P31 ?kind .
      ?kind rdfs:label ?kindLabel FILTER(lang(?kindLabel) = "en" && CONTAINS(LCASE(?kindLabel), "duo"))
    }`).catch(() => [])
      ).map((r) => r.deezer),
    );
    for (const act of batch) {
      const mine = rows.filter((r) => r.deezer === String(act.id) && r.memberLabel && !/^Q\d+$/.test(r.memberLabel));
      const byName = new Map<string, { name: string; deezer?: string; links: number; alts: string[] }>();
      for (const r of mine) {
        const k = normalize(r.memberLabel);
        const prev = byName.get(k);
        if (!prev) byName.set(k, { name: r.memberLabel, deezer: r.memberDeezer, links: Number(r.links ?? 0), alts: (r.alts ?? "").split("|").filter(Boolean) });
        else prev.deezer ??= r.memberDeezer;
      }
      const list = [...byName.values()];
      if (list.length < RULES.groupMin || list.length > RULES.groupMax || (list.length === 2 && !duos.has(String(act.id)))) continue;
      // Best known first: Wikipedias that write about a member, then the fans of their own solo career.
      const fans = await parallel(list, async (m) => (m.deezer ? ((await artistById(m.deezer))?.nb_fan ?? 0) : 0));
      // The member the group is named for leads ("Zac Brown" of Zac Brown Band, Selena Gomez of The Scene).
      const named = (m: { name: string }) => (normalize(act.name).includes(normalize(m.name)) ? 1 : 0);
      const order = list
        .map((m, i) => ({ m, f: fans[i] }))
        .sort((a, b) => named(b.m) - named(a.m) || b.m.links - a.m.links || b.f - a.f || a.m.name.localeCompare(b.m.name));
      const tiers = smallListTiers(order.length);
      const used = new Set(order.map(({ m }) => normalize(m.name)));
      groups.push({
        act,
        members: order.map(({ m }, i): Member => {
          // Wikidata's English aliases: stage names, birth names. Short or shared ones would match too much.
          const aliases = m.alts.filter((a) => {
            const k = normalize(a);
            if (k.length < 3 || used.has(k)) return false;
            used.add(k);
            return true;
          });
          return aliases.length ? [m.name, tiers[i], aliases.slice(0, 4)] : [m.name, tiers[i]];
        }),
      });
    }
  }
  return groups;
}

/** Album credits that name no act: soundtracks, cast recordings, compilations. */
const NO_ACT = /soundtrack|various artists|original (broadway )?cast|\bcast\b|now that's what/i;

/** The whole selection, from the year-end charts, the number-one albums, Deezer and Wikidata. Cached through their clients. */
export async function select(log: (m: string) => void = () => {}): Promise<Selection> {
  const lastYear = new Date().getUTCFullYear() - 1;
  const hits = await chartHits();
  const years = [...new Set(hits.map((h) => h.year))].filter((y) => y >= SINCE && y <= lastYear).sort();
  log(`Billboard year-end: ${hits.length} hits, ${years.length} years`);

  const ones = (await numberOneHits()).filter((o) => o.year >= SINCE && o.year <= lastYear && !NO_ACT.test(o.artists));
  log(`Billboard 200: ${ones.length} number-one albums`);

  const credited = await resolveCredits([...new Set([...hits, ...ones].map((h) => h.artists))], log);
  const acts = new Map<number, Act>();
  const credit = (artists: string, field: "hits" | "ones") => {
    for (const a of new Map((credited.get(artists) ?? []).map((x) => [x.id, x])).values()) {
      const act = acts.get(a.id) ?? { ...a };
      act[field]++;
      acts.set(a.id, act);
    }
  };
  for (const h of hits) credit(h.artists, "hits");
  for (const o of ones) credit(o.artists, "ones");
  const score = (a: Act) => a.hits + a.ones * RULES.numberOneWeight;
  const big = [...acts.values()]
    .filter((a) => (a.hits >= RULES.minHits && a.fans >= RULES.minFans) || (a.ones > 0 && a.fans >= RULES.albumActFans))
    .sort((a, b) => score(b) - score(a) || b.fans - a.fans);
  const genres = await parallel(big, (a) => artistGenre(a.id).catch(() => 0));
  big.forEach((a, i) => (a.pack = GENRE_PACK[genres[i]] ?? "general"));
  const albumOnly = big.filter((a) => a.hits < RULES.minHits);
  log(`Acts: ${acts.size} credited, ${big.length - albumOnly.length} from the Hot 100, ${albumOnly.length} from number-one albums alone`);

  const packs: Pack[] = ["general", "hiphop", "pop"];
  const native = Object.fromEntries(packs.map((p) => [p, big.filter((a) => a.pack === p)])) as Record<Pack, Act[]>;
  const songs = Object.fromEntries(packs.map((p) => [p, native[p].slice(0, RULES.songs[p])])) as Record<Pack, Act[]>;
  const stars = big.filter((a) => a.pack !== "general").slice(0, RULES.generalStars);
  songs.general = [...stars, ...songs.general];
  // Albums stay with an act's own pack, so General's album prompts are its own and not the stars' again.
  const albums = Object.fromEntries(packs.map((p) => [p, native[p].slice(0, RULES.albums)])) as Record<Pack, Act[]>;

  // Words: count each title word once per hit, by the pack of the hit's lead act.
  const count = new Map<string, Record<Pack, number>>();
  const themeCount = new Map<ThemeId, Record<Pack, number>>();
  const packHits: Record<Pack, number> = { general: 0, hiphop: 0, pop: 0 };
  for (const h of hits) {
    const lead = credited.get(h.artists)?.[0];
    const pack = (lead && big.find((a) => a.id === lead.id)?.pack) || "general";
    packHits[pack]++;
    for (const t of Object.keys(THEMES) as ThemeId[]) {
      if (!findWord(cleanTitle(h.name), THEMES[t].words)) continue;
      const c = themeCount.get(t) ?? { general: 0, hiphop: 0, pop: 0 };
      c[pack]++;
      themeCount.set(t, c);
    }
    for (const w of titleWords(h.name)) {
      const c = count.get(w) ?? { general: 0, hiphop: 0, pop: 0 };
      c[pack]++;
      count.set(w, c);
    }
  }
  const words: Record<Pack, string[]> = { general: [], hiphop: [], pop: [] };
  const ranked = [...count]
    .map(([w, c]) => ({ w, c, total: c.general + c.hiphop + c.pop }))
    .filter((x) => x.total >= RULES.wordMin && x.total <= RULES.wordMax)
    .sort((a, b) => b.total - a.total);
  const chosen = new Set<string>();
  for (const { w, c } of ranked) {
    // "girls" is the same crate as "girl": the more common form keeps it.
    if (chosen.has(w.replace(/s$/, "")) || chosen.has(`${w}s`)) continue;
    // The pack whose hits use the word most, for the size of the pack.
    const home = [...packs].sort((a, b) => c[b] / Math.max(1, packHits[b]) - c[a] / Math.max(1, packHits[a]))[0];
    if (words[home].length < RULES.words) {
      words[home].push(w);
      chosen.add(w);
    }
  }
  log(`Words: ${packs.map((p) => `${p} ${words[p].join(", ")}`).join(" · ")}`);

  // Themes: kept if enough hits have one of the words. Then the strongest pairings first: a theme goes to
  // the pack whose hits use it most for the pack's size, if that pack has room and the theme isn't placed.
  const total = (c: Record<Pack, number>) => c.general + c.hiphop + c.pop;
  const share = (c: Record<Pack, number>, p: Pack) => c[p] / Math.max(1, packHits[p]) / (total(c) / Math.max(1, hits.length));
  const pairs = [...themeCount]
    .filter(([, c]) => total(c) >= RULES.themeMin)
    .flatMap(([t, c]) => packs.map((p) => ({ t, p, s: share(c, p) })))
    .sort((a, b) => b.s - a.s);
  const themes: Record<Pack, ThemeId[]> = { general: [], hiphop: [], pop: [] };
  const placed = new Set<ThemeId>();
  for (const { t, p } of pairs) {
    if (placed.has(t) || themes[p].length >= RULES.themesPerPack) continue;
    themes[p].push(t);
    placed.add(t);
  }
  log(`Themes: ${[...themeCount].map(([t, c]) => `${t} ${c.general + c.hiphop + c.pop}`).join(", ")} · ${packs.map((p) => `${p} ${themes[p].join(", ")}`).join(" · ")}`);

  const groups = await members(big);
  const byPack = Object.fromEntries(packs.map((p) => [p, groups.filter((g) => g.act.pack === p)])) as Record<Pack, Group[]>;
  log(`Groups: ${groups.map((g) => `${g.act.name} (${g.members.length})`).join(", ")}`);

  return { songs, albums, words, themes, groups: byPack, years };
}
