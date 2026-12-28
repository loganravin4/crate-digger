// Deezer for the generator: whole discographies ranked by plays, cleaned into answers players
// would type. Every GET is cached on disk and paced under Deezer's quota (50 requests per 5 s).
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { deezer, type DeezerAlbum, type DeezerArtist, type DeezerTrack } from "../../../src/lib/catalog/deezer.ts";
import { sparql, wiki } from "./http.mts";
import { normalize } from "./wiki.mts";

const CACHE = path.resolve(import.meta.dirname, "../.cache/deezer");
// DEEZER_CACHE_DAYS shortens it: the weekly refresh sets 6, so plays and fan counts are this week's.
const TTL_MS = Number(process.env.DEEZER_CACHE_DAYS || 14) * 24 * 3600 * 1000;
const GAP_MS = 120;
fs.mkdirSync(CACHE, { recursive: true });

export const deezerStats = { network: 0, cached: 0 };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let next = 0;

async function get<T>(p: string, params: Record<string, string | number> = {}): Promise<T> {
  const key = p + JSON.stringify(params);
  const file = path.join(CACHE, crypto.createHash("sha1").update(key).digest("hex") + ".json");
  try {
    if (Date.now() - fs.statSync(file).mtimeMs < TTL_MS) {
      deezerStats.cached++;
      return JSON.parse(fs.readFileSync(file, "utf8")) as T;
    }
  } catch {}
  for (let attempt = 0; ; attempt++) {
    const wait = next - Date.now();
    next = Math.max(next, Date.now()) + GAP_MS;
    if (wait > 0) await sleep(wait);
    deezerStats.network++;
    try {
      const data = await deezer<T>(p, params, 15000);
      fs.writeFileSync(file, JSON.stringify(data));
      return data;
    } catch (e) {
      // Deezer said no (private playlist, missing item): retrying won't change that.
      if (attempt >= 4 || /Deezer error/.test((e as Error).message)) throw e;
      await sleep(2000 * (attempt + 1));
    }
  }
}

type Page<T> = { data?: T[]; total?: number; next?: string };

/** Map with a few requests in flight; get() still paces them. Results keep input order. */
async function parallel<T, R>(items: T[], fn: (item: T) => Promise<R>, width = 6): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  const worker = async () => {
    while (i < items.length) {
      const n = i++;
      out[n] = await fn(items[n]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, worker));
  return out;
}

async function all<T>(p: string, params: Record<string, string | number> = {}, max = 2000): Promise<T[]> {
  const out: T[] = [];
  for (let index = 0; out.length < max; index += 100) {
    // Error 800 is Deezer's "no data": a release with no tracks left, say. That's an empty page, not a failure.
    const page = await get<Page<T>>(p, { ...params, limit: 100, index }).catch((e: Error) => {
      if (/Deezer error 800\b/.test(e.message)) return {} as Page<T>;
      throw e;
    });
    out.push(...(page.data ?? []));
    if (!page.next || !page.data?.length) break;
  }
  return out.slice(0, max);
}

// A version of a song that isn't the song: never an answer, and its plays don't count.
const VARIANT = /\b(remix(es)?|rmx|live|acoustic|instrumentals?|sped[ -]?up|slowed|reverb|nightcore|demo|karaoke|a ?cappella|commentary|voice memo|track by track|stripped|orchestral|piano version|extended|club mix|dance mix(es)?|mixes|dub|8d|session|rehearsal|mashup|medley|megamix|ver\.?|(japanese|korean|english|chinese|spanish) version)\b/i;
// Tracks that aren't songs.
const NOT_SONG = /\b(skit|interlude|intro|outro|prelude|spoken word|speech|interview|announcement)\b/i;
// Hate and slurs never appear in an answer list (the reveal shows every answer).
export const OFFENSIVE = /\bhitler\b|\bnazi|\bnigg|\bfagg?ot|\bkike\b|\bchink\b|\bspic\b|\bretard/i;
// Releases made of variants or talk, not worth walking.
const SKIP_RELEASE = /\b(remix(es)?|live|karaoke|instrumentals?|track by track|commentary|acoustic|sped up|slowed|tour|setlist|session|stripped|chapter|playlist|piano|orchestral|lullaby|tribute|in the style|mixes|bonus tracks|alive (19|20)\d\d)\b/i;

/** Display title: drop trailing "(feat. …)", "[Remastered]", " - Radio Edit" and the like. */
export function cleanTitle(raw: string): string {
  let t = raw.trim();
  for (let i = 0; i < 4; i++) {
    const before = t;
    t = t.replace(/\s*[([][^)\]]*[)\]]\s*$/, "").trim();
    t = t.replace(/\s+-[^-]+-$/, "").trim(); // "Danger -Japanese Ver.-"
    t = t.replace(/\s+-\s+[^-]*\b(remaster(ed)?|version|edit|mix|remix(es)?|live|acoustic|unplugged|demo|instrumental|a ?cappella|sped up|slowed|session|rehearsal|mono|stereo|from|feat\.?|ft\.?|with|bonus|single|original|explicit|clean|recorded|soundtrack|theme)\b.*$/i, "").trim();
    t = t.replace(/\s+(feat\.?|ft\.?|featuring)\s.*$/i, "").trim();
    if (t === before) break;
  }
  return t;
}

export type Song = {
  name: string;
  rank: number;
  /** On one of the artist's own studio albums, credited to them: safe as a Holy Grail. */
  deep: boolean;
};

const mentions = (title: string, artist: string) => normalize(title).includes(normalize(artist)) && /feat|ft\.|with|featuring|&|,|x /i.test(title);

/**
 * Every song an artist leads or is credited on, best known first: their own releases walked album
 * by album, their top 100 (which carries featured credits), and a name search for "feat." credits.
 * Versions fold into the base title (highest rank wins); remixes, live cuts and skits are dropped.
 */
export async function artistSongs(artist: DeezerArtist): Promise<Song[]> {
  const songs = new Map<string, Song>();
  const add = (t: DeezerTrack, deep: boolean) => {
    const short = t.title_short || t.title;
    const name = cleanTitle(short);
    // Only the tags count: "Live While We're Young" is a song, "Song (Live)" isn't.
    const tags = `${short.slice(name.length)} ${t.title_version ?? ""} ${t.title.slice(short.length)}`;
    if (VARIANT.test(tags) || /\b(remix|sped up|slowed|karaoke)\b/i.test(name)) return;
    const key = normalize(name);
    if (!key || NOT_SONG.test(name) || OFFENSIVE.test(name)) return;
    const prev = songs.get(key);
    if (!prev) songs.set(key, { name, rank: t.rank ?? 0, deep });
    else {
      // Keep the better-known spelling's rank; any studio-album appearance makes it deep.
      if ((t.rank ?? 0) > prev.rank) prev.rank = t.rank ?? 0;
      prev.deep ||= deep;
    }
  };

  const albums = (await all<DeezerAlbum>(`/artist/${artist.id}/albums`, {}, 400)).filter((a) => !SKIP_RELEASE.test(a.title));
  const trackLists = await parallel(albums, (a) => all<DeezerTrack>(`/album/${a.id}/tracks`, {}, 300));
  for (const [i, album] of albums.entries()) {
    for (const t of trackLists[i]) {
      if (t.artist?.id !== artist.id && !mentions(t.title, artist.name)) continue;
      add(t, album.record_type === "album" && t.artist?.id === artist.id);
    }
  }
  for (const t of await all<DeezerTrack>(`/artist/${artist.id}/top`, {}, 100)) {
    if (t.artist?.id === artist.id || t.contributors?.some((c) => c.id === artist.id)) add(t, false);
  }
  for (const t of await all<DeezerTrack>("/search", { q: artist.name }, 300)) {
    if (t.artist?.id === artist.id || mentions(t.title, artist.name)) add(t, false);
  }
  // Featured credits past the top 100 ("Blurred Lines" for Pharrell): fans' playlists named after the
  // artist, each track by someone else checked against its contributor list.
  const lists = (await get<Page<{ id: number; title: string; nb_tracks?: number }>>("/search/playlist", { q: artist.name, limit: 25 })).data ?? [];
  const own = normalize(artist.name);
  const titled = (t: string) => [own, `100${own}`, `thisis${own}`, `bestof${own}`, `${own}hits`, `${own}essentials`, `${own}greatesthits`].includes(normalize(t));
  const size = (l: { nb_tracks?: number }) => l.nb_tracks ?? 0;
  const fanLists = lists.filter((l) => titled(l.title) && size(l) >= 15);
  // Big playlists find credits; short ones are someone's picks, which is the signal for ranking.
  const big = [...fanLists].sort((a, b) => size(b) - size(a)).slice(0, 4);
  const short = fanLists.filter((l) => size(l) <= 150 && !big.includes(l)).slice(0, 8);
  const named = [...big, ...short];
  const others = new Map<number, DeezerTrack>();
  // How many of those playlists carry each song: the hits fans reach for, not this month's streams.
  const picks = new Map<string, number>();
  let read = 0;
  for (const l of named) {
    const tracks = await all<DeezerTrack>(`/playlist/${l.id}/tracks`, {}, 400).catch(() => [] as DeezerTrack[]);
    for (const t of tracks) {
      const key = normalize(cleanTitle(t.title_short || t.title));
      if (t.artist?.id !== artist.id && !songs.has(key)) others.set(t.id, t);
    }
    if (!tracks.length || size(l) > 150) continue;
    read++;
    const inList = new Set<string>();
    for (const t of tracks) inList.add(normalize(cleanTitle(t.title_short || t.title)));
    for (const k of inList) picks.set(k, (picks.get(k) ?? 0) + 1);
  }
  // Fan playlists pad with producer credits and lookalikes: check the best-known first.
  const best = [...others.values()].sort((a, b) => (b.rank ?? 0) - (a.rank ?? 0)).slice(0, 150);
  for (const t of await parallel(best, (o) => get<DeezerTrack>(`/track/${o.id}`).catch(() => null))) {
    if (t?.contributors?.some((c) => c.id === artist.id)) add(t, false);
  }
  // Order by plays, weighted toward songs that fans' playlists agree on, so a seasonal or
  // brand-new spike doesn't outrank the signature hits. `rank` stays the raw Deezer number.
  // A Year-End Hot 100 hit is a signature song whatever it streams now.
  const charted = new Set((await chartHits()).filter((h) => normalize(h.artists).includes(own)).map((h) => normalize(cleanTitle(h.name))));
  const score = (s: Song) => s.rank * (0.4 + (read ? (picks.get(normalize(s.name)) ?? 0) / read : 0.6)) * (charted.has(normalize(s.name)) ? 1.8 : 1);
  return [...songs.values()].sort((a, b) => score(b) - score(a));
}

export type Release = {
  name: string;
  fans: number;
  studio: boolean;
  /** How well known its songs are: the top five track ranks, chart hits counted heavier. */
  score: number;
  aliases?: string[];
};

/** "Born This Way The Tenth Anniversary" to "Born This Way". */
export function editionless(title: string): string {
  let t = cleanTitle(title);
  for (let before = ""; before !== t; ) {
    before = t;
    t = t.replace(/\s+(deluxe|platinum|expanded|anniversary|special|complete|super deluxe|the tenth|reloaded|revisited|redux)$/i, "").replace(/\s+(\S+\s+){0,2}edition\.?$/i, "");
  }
  return t;
}

/** Albums, EPs and mixtapes the artist leads, deluxe and re-recorded editions folded in, best known first. */
export async function artistReleases(artist: DeezerArtist): Promise<Release[]> {
  const list = (await all<DeezerAlbum>(`/artist/${artist.id}/albums`, {}, 400)).filter(
    (a) => (a.record_type === "album" || a.record_type === "ep") && !SKIP_RELEASE.test(a.title) && !/greatest hits|best of|collection|essential|anthology|holiday|christmas|soundtrack|motion picture|music from|original score/i.test(a.title),
  );
  // The albums list includes soundtracks and compilations the artist only appears on.
  const own = await parallel(list, (a) => get<DeezerAlbum & { artist?: DeezerArtist }>(`/album/${a.id}`).catch(() => null));
  const mine = list.filter((_, i) => own[i]?.artist?.id === artist.id);
  // Fans favor recent releases; the songs on an album say more about how known it is.
  const me = normalize(artist.name);
  const charted = new Set((await chartHits()).filter((h) => normalize(h.artists).includes(me)).map((h) => normalize(cleanTitle(h.name))));
  const tracks = await parallel(mine, (a) => all<DeezerTrack>(`/album/${a.id}/tracks`, {}, 300));
  const scoreOf = new Map(
    mine.map((a, i) => {
      const ranks = tracks[i].map((t) => (t.rank ?? 0) * (charted.has(normalize(cleanTitle(t.title_short || t.title))) ? 1.8 : 1));
      return [a.id, ranks.sort((x, y) => y - x).slice(0, 5).reduce((x, y) => x + y, 0)];
    }),
  );
  const out = new Map<string, Release>();
  // Base titles first, so "Red (Taylor's Version)" and "Midnights (3am Edition)" fold into them.
  const bases = mine
    .map((a) => ({ a, name: editionless(a.title) }))
    .sort((x, y) => x.name.length - y.name.length);
  for (const { a, name } of bases) {
    let key = normalize(name);
    const colon = editionless(name.split(":")[0].trim());
    if (colon !== name && out.has(normalize(colon))) key = normalize(colon);
    if (!key || OFFENSIVE.test(name)) continue;
    // An EP named after one of its tracks is a single with its remixes: a song, not a release.
    const own = tracks[mine.indexOf(a)];
    if (a.record_type === "ep" && (own.length < 4 || own.some((t) => normalize(cleanTitle(t.title_short || t.title)) === key))) continue;
    const score = scoreOf.get(a.id) ?? 0;
    const prev = out.get(key);
    if (!prev) out.set(key, { name, fans: a.fans ?? 0, studio: a.record_type === "album", score });
    else {
      prev.fans = Math.max(prev.fans, a.fans ?? 0);
      prev.studio ||= a.record_type === "album";
      prev.score = Math.max(prev.score, score);
    }
  }
  // A single filed as an album under the long title's first words ("Viva La Vida" beside "Viva La
  // Vida or Death and All His Friends") is that album to a player.
  for (const [k, r] of out) {
    const long = [...out.values()].find((o) => o !== r && normalize(o.name).startsWith(k) && /^\s+or\s/i.test(o.name.slice(r.name.length)));
    if (long) {
      out.delete(k);
      long.aliases = [...(long.aliases ?? []), r.name];
    }
  }
  return [...out.values()].sort((a, b) => b.score - a.score);
}

/** Which of these acts (Deezer ids) have a studio album named after themselves, from Wikidata. */
export async function selfTitledActs(ids: number[]): Promise<Set<number>> {
  const out = new Set<number>();
  for (let i = 0; i < ids.length; i += 40) {
    // A date and an article, or it also finds a "Green Day" album that doesn't exist and an Ed Sheeran demo.
    const rows = await sparql(`SELECT DISTINCT ?deezer WHERE {
      VALUES ?deezer { ${ids.slice(i, i + 40).map((id) => `"${id}"`).join(" ")} }
      VALUES ?kind { wd:Q482994 wd:Q208569 }
      ?act wdt:P2722 ?deezer ; rdfs:label ?name .
      ?album wdt:P175 ?act ; wdt:P31 ?kind ; rdfs:label ?name ; wdt:P577 ?date .
      ?article schema:about ?album ; schema:isPartOf <https://en.wikipedia.org/> .
      FILTER(lang(?name) = "en")
    }`).catch(() => []);
    for (const r of rows) out.add(Number(r.deezer));
  }
  return out;
}

/** Billboard's Year-End Hot 100 for a year from Wikipedia, in chart order. Empty if the table doesn't parse. */
export async function yearEndHits(year: number): Promise<{ name: string; position: number; artists: string }[]> {
  const d = (await wiki({ action: "parse", page: `Billboard Year-End Hot 100 singles of ${year}`, prop: "wikitext", redirects: "1" })) as { parse?: { wikitext?: string } };
  const text = d.parse?.wikitext ?? "";
  const start = text.indexOf("{|");
  const end = text.indexOf("\n|}", start);
  if (start < 0) return [];
  const plain = (s: string) =>
    s
      .replace(/\{\{'\s*\}\}/g, "'")
      .replace(/\{\{[^{}]*\}\}/g, "")
      .replace(/\[\[(?:[^|\]]*\|)?([^\]]*)\]\]/g, "$1")
      .replace(/<[^>]+>/g, "")
      .trim();
  const out: { name: string; position: number; artists: string }[] = [];
  let artists = "";
  for (const row of text.slice(start, end).split(/\n\|-/).slice(1)) {
    if (/^\s*!/m.test(row) && !/\|\|/.test(row)) continue;
    const titles = [...row.matchAll(/(?<!=)"([^"\n]+)"/g)].map((m) => plain(m[1])).filter(Boolean);
    const first = titles[0];
    if (!first) continue;
    const position = out.length ? out[out.length - 1].position + 1 : 1;
    // The artist cell follows the title; a row without one shares the row above's (rowspan).
    const after = plain(row.slice(row.lastIndexOf('"') + 1).replace(/^[\s|]+/, ""));
    if (after) artists = after;
    out.push({ name: first, position, artists });
    // Double A-sides: "Song A" / "Song B".
    if (row.includes('/ "')) for (const t of titles.slice(1)) out.push({ name: t, position, artists });
  }
  return out.length >= 90 && out[out.length - 1].position >= 95 ? out : [];
}

type ChartHit = { name: string; artists: string; position: number; year: number };
let charts: Promise<ChartHit[]> | undefined;

/** Every Year-End Hot 100 entry since 2000: what counts as a hit everybody knows. */
export function chartHits(): Promise<ChartHit[]> {
  charts ??= (async () => {
    const out: ChartHit[] = [];
    for (let y = 2000; y < new Date().getFullYear(); y++) out.push(...(await yearEndHits(y)).map((h) => ({ ...h, year: y })));
    return out;
  })();
  return charts;
}

/** Billboard 200 number-one albums for a year from Wikipedia, one entry per album. Empty if the table doesn't parse. */
export async function numberOneAlbums(year: number): Promise<{ name: string; artists: string }[]> {
  const d = (await wiki({ action: "parse", page: `List of Billboard 200 number-one albums of ${year}`, prop: "wikitext", redirects: "1" })) as { parse?: { wikitext?: string } };
  return parseNumberOnes(d.parse?.wikitext ?? "");
}

/** The table on a "List of Billboard 200 number-one albums" page: the album cell is italic, the artist cell follows it. */
export function parseNumberOnes(text: string): { name: string; artists: string }[] {
  const start = text.indexOf("Issue date");
  if (start < 0) return [];
  const table = text.slice(start, text.indexOf("\n|}", start));
  const plain = (s: string) =>
    s
      .replace(/<ref[^>]*\/>|<ref[\s\S]*?<\/ref>/g, "")
      .replace(/\{\{\s*sort\s*name\s*\|([^|}]*)\|([^|}]*)[^}]*\}\}/gi, "$1 $2")
      .replace(/\{\{\s*(?:nowrap|small)\s*\|([^{}]*)\}\}/gi, "$1")
      .replace(/\{\{'\s*\}\}/g, "'")
      .replace(/\{\{[^{}]*\}\}/g, "")
      .replace(/\[\[(?:[^|\]]*\|)?([^\]]*)\]\]/g, "$1")
      .replace(/<[^>]+>/g, "")
      .replace(/'{2,}/g, "")
      .replace(/\s+/g, " ")
      .trim();
  // A cell's attributes (style=, rowspan=) end at the first lone "|" outside links and templates.
  const content = (cell: string) => {
    const m = cell.match(/^([^[{|]*=[^[{|]*)\|(?!\|)/);
    return m ? cell.slice(m[0].length) : cell;
  };
  const out = new Map<string, { name: string; artists: string }>();
  for (const row of table.split(/\n\|-/).slice(1)) {
    const cells = row
      .split("\n")
      .filter((l) => /^\|(?![-}])/.test(l))
      .map((l) => content(l.slice(1)));
    const at = cells.findIndex((c) => /''/.test(c));
    if (at < 0 || at + 1 >= cells.length) continue;
    const name = plain(cells[at]);
    const artists = plain(cells[at + 1]);
    if (name && artists && !/^[\d,.]+$/.test(artists)) out.set(normalize(`${name}|${artists}`), { name, artists });
  }
  return [...out.values()];
}

type NumberOne = { name: string; artists: string; year: number };
let numberOnes: Promise<NumberOne[]> | undefined;

/** Every Billboard 200 number-one album since 2000: the acts people know from albums, not radio. */
export function numberOneHits(): Promise<NumberOne[]> {
  numberOnes ??= (async () => {
    const out: NumberOne[] = [];
    for (let y = 2000; y < new Date().getFullYear(); y++) out.push(...(await numberOneAlbums(y).catch(() => [])).map((a) => ({ ...a, year: y })));
    return out;
  })();
  return numberOnes;
}

// Text-speak a player spells out. Whole words only; "4" only between words ("Moment 4 Life", not "4 Minutes").
const SWAPS: Record<string, string> = { u: "you", ur: "your", r: "are", n: "and", tha: "the", da: "the", luv: "love", til: "until", "'til": "until" };
const INNER: Record<string, string> = { "4": "for" };
const NUMBERS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
const ROMAN: Record<string, string> = { II: "2", III: "3", IV: "4", V: "5", VI: "6" };

/** Spellings players type that normalize() doesn't cover: "good for you" for "good 4 u", "Carter 3" for "Tha Carter III". */
export function autoAliases(name: string): string[] {
  const out = new Set<string>();
  // Medleys, and titles spelled out letter by letter ("a m a r i").
  if (name.includes("/") || name.split(" ").filter((w) => w.length === 1).length > 2) return [];
  const words = name.split(" ");
  const swapped = words.map((w, i) => SWAPS[w.toLowerCase()] ?? (i > 0 && i < words.length - 1 ? INNER[w] : undefined) ?? w).join(" ");
  out.add(swapped);
  const lead = name.match(/^(\d+)\s+(.+)$/);
  if (lead && Number(lead[1]) <= 10 && !INNER[lead[1]]) out.add(`${NUMBERS[Number(lead[1])]} ${lead[2]}`);
  const roman = name.match(/^(.+)\s(II|III|IV|V|VI)$/);
  if (roman) out.add(`${roman[1]} ${ROMAN[roman[2]]}`);
  const lp = name.match(/^(.+)\s\(([^)]+)\)$/);
  if (lp) out.add(lp[1]);
  const own = normalize(name);
  return [...out].filter((a) => normalize(a) && normalize(a) !== own);
}

/**
 * Songs released from `since` on with a word in the title, best ranked first. Deezer search has no
 * date filter, so the best-ranked `dated` titles are dated by their album; the rest are dropped.
 */
// The same whole-word rule as the judge: "Heartless" doesn't have "heart".
import { findWord, hasWord } from "../../../src/lib/words.ts";
export { findWord, hasWord };

/** Tags that say a release is an old song put out again. */
const REISSUE = /\bremaster(ed)?\b|\banniversary\b|\breissue\b|\bre-?release\b/i;
/** Albums whose date says when the collection came out, not the song. */
const COMPILATION = /greatest hits|\bbest of\b|\bhits\b|collection|essentials?\b|anthology|\bgold\b|\bicon\b|number ones|very best|definitive|ultimate|\bplatinum\b|\bnow\b.*\bmusic\b/i;

/** The year a song first came out: the earliest of its artist's versions. Compilations and remasters date the reissue, not the song, so they don't count; null when nothing else dates it. */
export function firstYear(versions: { tags: string; album?: DeezerAlbum | null }[]): number | null {
  const years = versions
    .filter((v) => v.album && v.album.record_type !== "compile" && !COMPILATION.test(v.album.title) && !REISSUE.test(v.tags) && !REISSUE.test(v.album.title))
    .map((v) => Number(v.album!.release_date?.slice(0, 4) ?? 0))
    .filter((y) => y > 0);
  return years.length ? Math.min(...years) : null;
}

/** Fans an artist needs for a song of theirs in a word crate: past game soundtracks and anonymous uploads. */
export const WORD_ARTIST_FANS = 100_000;

export type DatedSong = { name: string; rank: number; year: number };
const catalogs = new Map<number, Promise<DatedSong[]>>();

/** An act's own songs, each dated by the earliest of its releases that carries it, compilations and reissues aside. */
export function datedSongs(artistId: number): Promise<DatedSong[]> {
  if (!catalogs.has(artistId))
    catalogs.set(
      artistId,
      (async () => {
        const albums = (await all<DeezerAlbum>(`/artist/${artistId}/albums`, {}, 400)).filter(
          (a) => !SKIP_RELEASE.test(a.title) && !REISSUE.test(a.title) && !COMPILATION.test(a.title) && a.record_type !== "compile",
        );
        const lists = await parallel(albums, (a) => all<DeezerTrack>(`/album/${a.id}/tracks`, {}, 300).catch(() => [] as DeezerTrack[]));
        const songs = new Map<string, DatedSong>();
        for (const [i, album] of albums.entries()) {
          const year = Number(album.release_date?.slice(0, 4) ?? 0);
          if (!year) continue;
          for (const t of lists[i]) {
            if (t.artist?.id !== artistId) continue;
            const short = t.title_short || t.title;
            const name = cleanTitle(short);
            const tags = `${short.slice(name.length)} ${t.title_version ?? ""} ${t.title.slice(short.length)}`;
            const key = normalize(name);
            if (!key || NOT_SONG.test(name) || OFFENSIVE.test(name)) continue;
            const prev = songs.get(key);
            const clean = !VARIANT.test(tags) && !REISSUE.test(tags);
            // A remaster dates the reissue, not the song; the earliest other release dates it.
            const dated = REISSUE.test(tags) ? Infinity : year;
            if (!prev) songs.set(key, { name, rank: clean ? (t.rank ?? 0) : -1, year: dated });
            else {
              prev.year = Math.min(prev.year, dated);
              if (clean && (t.rank ?? 0) > prev.rank) prev.rank = t.rank ?? 0;
            }
          }
        }
        return [...songs.values()].filter((s) => s.rank >= 0 && Number.isFinite(s.year));
      })().catch(() => []),
    );
  return catalogs.get(artistId)!;
}

/** Whether a charted hit first came out before `since`: a holiday standard or a viral oldie charts decades later. */
export async function releasedBefore(title: string, artists: string, since: number): Promise<boolean> {
  const lead = artists.split(/\s+(?:featuring|feat\.?|ft\.?|with|and|&|x)\s+|,/i)[0].trim();
  const found = (await get<Page<DeezerTrack>>("/search", { q: `track:"${title.replace(/"/g, "")}" artist:"${lead.replace(/"/g, "")}"`, limit: 25 }).catch(() => ({}) as Page<DeezerTrack>)).data ?? [];
  const mine = found
    .filter((t) => normalize(cleanTitle(t.title_short || t.title)) === normalize(cleanTitle(title)) && normalize(t.artist?.name ?? "") === normalize(lead))
    .slice(0, 6);
  // Compilations and remasters only ever date a song later, so any version before `since` settles it.
  const albums = await parallel(mine, (t) => (t.album?.id ? get<DeezerAlbum>(`/album/${t.album.id}`).catch(() => null) : Promise.resolve(null)));
  return albums.some((a) => {
    const y = Number(a?.release_date?.slice(0, 4) ?? 0);
    return y > 0 && y < since;
  });
}

/** Songs with one of the words in the title from the given acts' own releases since `since`, best known first. */
export async function actWordSongs(words: readonly string[], since: number, artistIds: number[]): Promise<Song[]> {
  const best = new Map<string, Song>();
  for (const list of await parallel(artistIds, datedSongs))
    for (const s of list) {
      if (s.year < since || !findWord(s.name, words)) continue;
      const key = normalize(s.name);
      if ((best.get(key)?.rank ?? -1) < s.rank) best.set(key, { name: s.name, rank: s.rank, deep: true });
    }
  return [...best.values()].sort((a, b) => b.rank - a.rank);
}

export async function wordSongs(word: string, since: number, dated = 250): Promise<Song[]> {
  const whole = { test: (t: string) => hasWord(t, word) };
  type Version = { artist?: number; album?: number; tags: string };
  const best = new Map<string, { name: string; rank: number; artist?: number; versions: Version[] }>();
  for (const t of await all<DeezerTrack>("/search", { q: `track:"${word}"` }, 1000)) {
    const short = t.title_short || t.title;
    const name = cleanTitle(short);
    const tags = `${short.slice(name.length)} ${t.title_version ?? ""} ${t.title.slice(short.length)}`;
    const key = normalize(name);
    if (!key || !whole.test(name) || NOT_SONG.test(name) || OFFENSIVE.test(name) || KARAOKE.test(`${t.title} ${t.artist?.name ?? ""}`)) continue;
    const song = best.get(key) ?? { name, rank: -1, versions: [] };
    // Every version dates the song, a remaster included; only a clean one can be the answer.
    song.versions.push({ artist: t.artist?.id, album: t.album?.id, tags });
    if (!VARIANT.test(tags) && !REISSUE.test(tags) && (t.rank ?? 0) > song.rank) Object.assign(song, { rank: t.rank ?? 0, artist: t.artist?.id });
    best.set(key, song);
  }
  const top = [...best.values()]
    .filter((s) => s.rank >= 0)
    .sort((a, b) => b.rank - a.rank)
    .slice(0, dated);
  // Like the judge: the lead artist's versions, a few of them, earliest first.
  const years = await parallel(top, async (s) => {
    const mine = s.versions.filter((v) => v.artist === s.artist && v.album).slice(0, 4);
    const albums = await Promise.all(mine.map((v) => get<DeezerAlbum>(`/album/${v.album}`).catch(() => null)));
    return firstYear(mine.map((v, i) => ({ tags: v.tags, album: albums[i] })));
  });
  const fans = await parallel(top, async (s) => (s.artist ? ((await artistById(s.artist))?.nb_fan ?? 0) : 0));
  return top.filter((_, i) => (years[i] ?? 0) >= since && fans[i] >= WORD_ARTIST_FANS).map((s) => ({ name: s.name, rank: s.rank, deep: true }));
}

const KARAOKE = /karaoke|backing track|jam track|music track|\d+\s?bpm|in the style of|originally performed|made famous|tribute/i;

/** The genre most of an artist's releases are filed under on Deezer (its genre_id), or 0 if none. */
export async function artistGenre(artistId: number): Promise<number> {
  const albums = await all<DeezerAlbum & { genre_id?: number }>(`/artist/${artistId}/albums`, {}, 400);
  const count = new Map<number, number>();
  for (const a of albums) if (a.genre_id && a.genre_id > 0) count.set(a.genre_id, (count.get(a.genre_id) ?? 0) + 1);
  return [...count].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0;
}

/** An artist by Deezer id, with its fan count. */
export const artistById = (id: number | string) => get<DeezerArtist>(`/artist/${id}`).catch(() => null);

/** The artist whose name is exactly this one (by normalize), most fans first. Null rather than a near miss. */
export async function exactArtist(name: string): Promise<DeezerArtist | null> {
  const page = await get<Page<DeezerArtist>>("/search/artist", { q: name, limit: 10 });
  return (page.data ?? []).filter((a) => normalize(a.name) === normalize(name)).sort((a, b) => (b.nb_fan ?? 0) - (a.nb_fan ?? 0))[0] ?? null;
}

export { parallel };
