import type { Answer, Check, Prompt } from "@/data/types";

/** Lowercase, strip accents, "&" -> "and", drop a leading "the", remove punctuation and spaces. */
export function normalize(raw: string): string {
  let s = raw
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/\$/g, "s")
    .trim();
  s = s.replace(/^the\s+/, "");
  return s.replace(/[^a-z0-9]+/g, "");
}

const uncredited = (raw: string) => raw.replace(/\s*[([][^)\]]*[)\]]\s*/g, " ").replace(/\s+(feat\.?|ft\.?|featuring)\s.*$/i, "");

/** Same key with any parenthetical or "feat." tail removed, so "Umbrella (feat. Jay-Z)" matches "Umbrella". */
const loose = (raw: string) => normalize(uncredited(raw));

// Words that sound alike or get spelled as slang, each group read as its first word. Articles are dropped.
const SOUNDS = new Map(
  [
    "the da tha a an", "you u ya", "your ur youre", "are r", "and n", "to too two 2", "for four 4", "one 1", "three 3", "five 5", "six 6",
    "seven 7", "eight 8", "nine 9", "ten 10", "love luv", "with wit", "that dat", "this dis", "them dem em", "because cuz cause coz",
    "until til till", "through thru", "night nite", "tonight tonite", "little lil", "thing thang", "girl gurl", "what wut", "where wear ware", "though tho",
  ].flatMap((group) => group.split(" ").map((w, _, all) => [w, all[0]] as const)),
);

/** A title as it sounds, word by word: "Where Da Hood At" and "Where The Hood At" are both "where hood at". */
function sounds(raw: string): string[] {
  const words = uncredited(raw)
    .normalize("NFKD")
    .replace(/[\u0300-\u036f'’]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/\$/g, "s")
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .map((w) => SOUNDS.get(w) ?? w)
    .filter((w) => w !== "the");
  return words.map((w) => w.replace(/y/g, "i").replace(/(..)in$/, "$1ing").replace(/(..)z$/, "$1s").replace(/([a-z])\1+/g, "$1"));
}

/** Whether two titles sound the same, slang and articles aside. */
export function soundsLike(a: string, b: string): boolean {
  const key = sounds(a).join("");
  return key.length >= 3 && key === sounds(b).join("");
}

/** Whether this names the artist's self-titled album: the first guess anyone makes, so it's always a Radio Edit. */
export const selfTitled = (check: Check | undefined, name: string) => check?.kind === "artist-album" && normalize(name) === normalize(check.artist);

type Index = { key: string; words: string[]; sound: string; answer: Answer }[];
const cache = new WeakMap<Prompt, Index>();

function indexFor(prompt: Prompt): Index {
  const hit = cache.get(prompt);
  if (hit) return hit;
  const out: Index = [];
  for (const answer of prompt.answers) {
    const forms = [answer.name, ...(answer.aliases ?? [])];
    const seen = new Set<string>();
    for (const f of forms) {
      const words = sounds(f);
      for (const key of [normalize(f), loose(f)]) {
        if (!key || seen.has(key)) continue;
        seen.add(key);
        out.push({ key, words, sound: words.join(""), answer });
      }
    }
  }
  cache.set(prompt, out);
  return out;
}

/** Edits between two keys, two swapped letters counting as one, giving up past `max`. */
export function distance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let before: number[] = [];
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, before[j - 2] + 1);
      cur.push(v);
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > max) return max + 1;
    before = prev;
    prev = cur;
  }
  return prev[b.length];
}

function tolerance(len: number): number {
  if (len < 5) return 0;
  if (len < 9) return 1;
  if (len < 14) return 2;
  return 3;
}

/** The one answer among these entries, or null when there are none or several. */
function only(entries: Index): Answer | null {
  const answers = new Set(entries.map((e) => e.answer));
  return answers.size === 1 ? entries[0].answer : null;
}

/** Whether `part` is a run of at least two words making up most of `whole`: "x gon give it" of "X Gon' Give It to Ya". */
function mostOf(part: string[], whole: string[]): boolean {
  if (part.length < 2 || part.length >= whole.length || part.join("").length < 0.6 * whole.join("").length) return false;
  return whole.some((_, i) => part.every((w, j) => whole[i + j] === w));
}

/** Whether the input spells this name, case, punctuation and credits aside. Anything else gets a "did you mean…?". */
export function spells(input: string, name: string): boolean {
  const names = [normalize(name), loose(name)];
  return names.includes(normalize(input)) || names.includes(loose(input));
}

export type MatchResult = { answer: Answer; corrected: boolean };

/**
 * Find the answer a player meant. Exact (normalized) first, then the closest (see match).
 * `corrected` is true for a typo match, so the game can ask "did you mean…?" first.
 */
export function matchDetailed(prompt: Prompt, input: string): MatchResult | null {
  const key = normalize(input);
  if (!key) return null;
  const looseKey = loose(input);
  const exact = indexFor(prompt).find((e) => e.key === key || e.key === looseKey);
  if (exact) {
    // A nickname or alias ("pharrell" for Pharrell Williams) is confirmed first, the way a typo is.
    return { answer: exact.answer, corrected: !spells(input, exact.answer.name) };
  }
  const fuzzy = match(prompt, input);
  return fuzzy ? { answer: fuzzy, corrected: true } : null;
}

/** The answer this is, spelling aside (case, punctuation, "&" for "and"): no typo allowance. */
export function matchExact(prompt: Prompt, input: string): Answer | null {
  const key = normalize(input);
  if (!key) return null;
  const looseKey = loose(input);
  return indexFor(prompt).find((e) => e.key === key || e.key === looseKey)?.answer ?? null;
}

/** Find the answer a player meant: exact (normalized), then one that sounds the same, then a few typos, then most of its words. */
export function match(prompt: Prompt, input: string): Answer | null {
  const key = normalize(input);
  if (!key) return null;
  const index = indexFor(prompt);

  const exact = matchExact(prompt, input);
  if (exact) return exact;

  const words = sounds(input);
  const sound = words.join("");
  if (sound.length >= 3) {
    const same = only(index.filter((e) => e.sound === sound));
    if (same) return same;
  }

  // Looser help only within the curated list; the long tail would turn wrong guesses into odd suggestions.
  const curated = index.filter((e) => !e.answer.tail);
  let best: Index = [];
  let bestD = Infinity;
  for (const e of curated) {
    let d = Infinity;
    for (const [a, b] of [[key, e.key], [sound, e.sound]]) {
      const max = tolerance(Math.min(a.length, b.length));
      const n = max ? distance(a, b, max) : Infinity;
      if (n <= max) d = Math.min(d, n);
    }
    if (d === Infinity || d > bestD) continue;
    if (d < bestD) best = [];
    bestD = d;
    best.push(e);
  }
  if (best.length) return only(best);
  return only(curated.filter((e) => mostOf(words, e.words)));
}
