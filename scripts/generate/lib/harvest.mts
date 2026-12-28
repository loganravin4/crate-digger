// Answers the judge confirmed that a prompt's list lacks, merged into the list, so the next player
// who types one is matched at once instead of waiting on the judge.
import type { Answer, Prompt } from "../../../src/data/types.ts";
import { normalize, selfTitled } from "../../../src/lib/match.ts";
import { depthOf, isTier, oneStaffPick, type TierId } from "../../../src/lib/tiers.ts";

/** A correct row from the verdicts table. */
export type Verdict = { name: string; tier: string; aliases: string[]; source: string; hits: number };

/** A model's verdict needs this many asks before it joins a list. Deezer's needs one. */
export const MODEL_HITS = 2;

/** The judge grants no Staff Pick or Holy Grail, and Radio Edit only to a self-titled album; keep a harvested answer in its band. */
const band = (t: TierId): TierId => (depthOf(t) < depthOf("album-track") ? "album-track" : depthOf(t) > depthOf("white-label") ? "white-label" : t);

/** The prompt with the new answers appended, and which those are. Answers already listed are skipped. */
export function harvest(prompt: Prompt, verdicts: Verdict[], modelHits = MODEL_HITS): { prompt: Prompt; added: Answer[] } {
  const known = new Set(prompt.answers.flatMap((a) => [a.name, ...(a.aliases ?? [])]).map(normalize));
  const byName = new Map<string, { best: Verdict; aliases: Set<string>; hits: number; trusted: boolean }>();
  for (const v of verdicts) {
    const key = normalize(v.name);
    if (!key || !isTier(v.tier)) continue;
    const g = byName.get(key);
    if (!g) byName.set(key, { best: v, aliases: new Set(v.aliases), hits: v.hits, trusted: v.source === "catalog" });
    else {
      // Different spellings of one answer: their asks add up, and the most-asked row names it.
      if (v.hits > g.best.hits) g.best = v;
      v.aliases.forEach((a) => g.aliases.add(a));
      g.hits += v.hits;
      g.trusted ||= v.source === "catalog";
    }
  }
  const added: Answer[] = [];
  for (const [key, g] of byName) {
    if (known.has(key) || !(g.trusted || g.hits >= modelHits)) continue;
    known.add(key);
    const aliases = [...g.aliases].filter((a) => {
      const k = normalize(a);
      if (!k || known.has(k)) return false;
      known.add(k);
      return true;
    });
    added.push({ name: g.best.name, ...(aliases.length ? { aliases } : {}), tier: selfTitled(prompt.check, g.best.name) ? "radio-edit" : band(g.best.tier as TierId) });
  }
  return { prompt: added.length ? { ...prompt, answers: [...oneStaffPick(prompt.answers), ...added] } : prompt, added };
}
