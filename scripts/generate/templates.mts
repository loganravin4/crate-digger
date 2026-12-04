// Question shapes. Each finds its subjects in a Wikipedia category tree (Wikidata aggregates time
// out at this size) and its answers in that subject's category or a title search.
import type { Category } from "./lib/wiki.mts";
import { categoryArticles, songsWithWord, subcategories } from "./lib/wiki.mts";
import type { Pack, Subject, Template } from "./lib/types.mts";

const strip = (s: string) => s.replace(/\s*\([^)]*\)\s*$/, "").trim();

// What a fitting answer's Wikipedia short description sounds like. Misfits stay valid but rank low.
const ACT = /rapper|singer|musician|producer|\bdj\b|disc jockey|band|group|duo|trio|songwriter|hip.?hop|vocalist|composer|record|music|emcee|\bmc\b|artist/i;
const SONG = /song|single|track|composition|anthem|instrumental|ballad|hymn|recording|music/i;

/** "Recording artists by label" style trees mix in lists and odd pages; keep the plain ones. */
const plain = (suffix: string) => (c: Category) => c.name.endsWith(suffix) && !/^(List|Lists) of|by |Various artists/i.test(c.name);

export const TEMPLATES: Template[] = [
  {
    id: "produced-by",
    minSize: 40,
    async subjects() {
      return (await subcategories("Song recordings by producer")).flatMap((c): Subject[] => {
        const m = c.name.match(/^Song recordings produced by (.+)$/);
        return m ? [{ key: c.name, name: strip(m[1]), article: m[1], size: c.size }] : [];
      });
    },
    fits: SONG,
    known: 4000,
    text: (s) => `Name a song produced by ${s.name}`,
    rule: "Credited as producer",
    answers: (s) => categoryArticles(s.key),
  },
  {
    id: "songs-by",
    rule: "Songs they released or performed",
    minSize: 40,
    async subjects() {
      return (await subcategories("Songs by artist")).filter(plain(" songs")).map((c) => ({
        key: c.name,
        name: strip(c.name.replace(/ songs$/, "")),
        article: c.name.replace(/ songs$/, ""),
        size: c.size,
      }));
    },
    fits: SONG,
    known: 4000, // songs draw far fewer views than the people who sing them
    text: (s) => `Name a song by ${s.name}`,
    answers: (s) => categoryArticles(s.key),
  },
  {
    id: "rappers-from",
    packs: ["hiphop"],
    minSize: 40,
    async subjects() {
      return (await subcategories("American rappers by populated place")).filter(plain("")).flatMap((c): Subject[] => {
        const m = c.name.match(/^Rappers from (.+)$/);
        return m ? [{ key: c.name, name: strip(m[1]).replace(/, .*$/, ""), size: c.size }] : [];
      });
    },
    fits: ACT,
    text: (s) => `Name a rapper from ${s.name}`,
    rule: "Born or raised there",
    answers: (s) => categoryArticles(s.key),
  },
  {
    id: "signed-to",
    minSize: 40,
    async subjects() {
      return (await subcategories("Recording artists by label")).filter(plain(" artists")).map((c) => ({
        key: c.name,
        name: strip(c.name.replace(/ artists$/, "")),
        article: c.name.replace(/ artists$/, ""),
        size: c.size,
      }));
    },
    fits: ACT,
    // Labels sign every genre: in a genre pack, keep only that genre's artists and say so.
    genreOnly: true,
    text: (s, pack) => `Name ${pack === "hiphop" ? "a hip-hop artist" : pack === "pop" ? "a pop artist" : "an artist"} signed to ${s.name}`,
    rule: "Past or present roster",
    answers: (s) => categoryArticles(s.key),
  },
  {
    id: "word-in-title",
    packs: ["general", "pop"],
    minSize: 40,
    async subjects() {
      const words = ["love", "night", "heart", "girl", "baby", "fire", "rain", "dream", "money", "dance", "home", "summer", "time", "sun", "moon", "star", "boy", "kiss", "crazy", "rock"];
      return words.map((w) => ({ key: `word:${w}`, name: w, size: Infinity, packs: ["general", "pop"] as Pack[] }));
    },
    fits: SONG,
    known: 4000,
    text: (s) => `Name a song with "${s.name}" in the title`,
    rule: "The word itself, not inside another word",
    answers: (s) => songsWithWord(s.name),
  },
];
