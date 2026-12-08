// Question shapes for the nightly generator. Everything stays mainstream and 2000 onward: songs by
// acts on a hand-picked list (lib/artists.mts) and words in titles, both ranked by Deezer plays,
// and Billboard year-end hits. No labels, producers, awards or scenes: nothing that needs insider knowledge.
import { ACTS } from "./lib/artists.mts";
import { artistSongs, resolveArtist, searchSongs, yearEndHits, cleanTitle } from "./lib/catalog.mts";
import { normalize } from "./lib/wiki.mts";
import type { Pack, Subject, Template } from "./lib/types.mts";

const FANS = 500_000; // Deezer fans: below this an act is too small for a daily prompt

export const TEMPLATES: Template[] = [
  {
    id: "songs-by",
    rule: "Lead or featured artist",
    minSize: 0,
    async subjects() {
      const out: Subject[] = [];
      for (const act of ACTS) {
        const a = await resolveArtist(act.name);
        if (!a || normalize(a.name) !== normalize(act.name) || (a.nb_fan ?? 0) < FANS) continue;
        out.push({ key: `deezer:${a.id}`, name: act.name, size: Infinity, packs: act.packs, deezerId: a.id });
      }
      return out;
    },
    known: 500_000, // Deezer rank: a song most fans of the act would know
    grailFloor: 100_000,
    text: (s) => `Name a song by ${s.name}`,
    check: (s) => ({ kind: "artist-track", artistId: s.deezerId!, artist: s.name }),
    async ranked(s) {
      const songs = await artistSongs({ id: s.deezerId!, name: s.name });
      return songs.map((x) => ({ name: x.name, views: x.rank, fits: x.deep }));
    },
  },
  {
    id: "word-in-title",
    packs: ["general", "pop"],
    minSize: 0,
    async subjects() {
      const words = ["love", "night", "heart", "girl", "baby", "fire", "rain", "dream", "money", "dance", "home", "summer", "time", "sun", "moon", "star", "boy", "kiss", "crazy", "party"];
      return words.map((w) => ({ key: `word:${w}`, name: w, size: Infinity, packs: ["general", "pop"] as Pack[] }));
    },
    known: 500_000,
    grailFloor: 100_000,
    text: (s) => `Name a song with "${s.name}" in the title`,
    rule: "The word itself, not inside another word",
    check: () => ({ kind: "open" }),
    async ranked(s) {
      return (await searchSongs(s.name)).map((x) => ({ name: x.name, views: x.rank, fits: true }));
    },
  },
  {
    id: "hits-of",
    packs: ["general"],
    minSize: 0,
    async subjects() {
      const ys = Array.from({ length: new Date().getFullYear() - 2000 }, (_, i) => 2000 + i);
      return ys.map((y) => ({ key: `year:${y}`, name: String(y), size: Infinity, packs: ["general"] as Pack[] }));
    },
    known: 60, // chart rows from the top: the top 40 of the year are well known
    grailFloor: 0,
    text: (s) => `Name a hit song from ${s.name}`,
    rule: "A big song released or charting that year",
    check: (s) => ({ kind: "year-track", year: Number(s.name) }),
    async ranked(s) {
      const seen = new Set<string>();
      return (await yearEndHits(Number(s.name))).flatMap((h) => {
        const name = cleanTitle(h.name);
        const k = normalize(name);
        if (!k || seen.has(k)) return [];
        seen.add(k);
        return [{ name, views: 101 - h.position, fits: true }];
      });
    },
  },
];
