// Hand fixes from the answer_fixes table, for where Deezer, Billboard or Wikidata mislead. They live
// in the database, so every rebuild (the weekly one too) applies them again.
import type { Answer, Prompt } from "../../../src/data/types.ts";
import { normalize } from "../../../src/lib/match.ts";
import type { TierId } from "../../../src/lib/tiers.ts";
import type { Sql } from "./db.mts";

export type Fix = { prompt_id: string; answer: string; tier: TierId | null; aliases: string[]; remove: boolean };

export async function loadFixes(sql: Sql | null): Promise<Fix[]> {
  if (!sql) return [];
  return (await sql`select prompt_id, answer, tier, aliases, remove from answer_fixes`) as Fix[];
}

/**
 * The prompt with its fixes applied, and the fixes that found nothing to change (an answer the data
 * no longer has), for the log. Naming a new Holy Grail or Staff Pick demotes the old one to Album Track; a fix with
 * a tier for an answer the prompt lacks adds it.
 */
export function applyFixes(prompt: Prompt, fixes: Fix[]): { prompt: Prompt; unused: Fix[] } {
  const mine = fixes.filter((f) => f.prompt_id === prompt.id || f.prompt_id === "*");
  if (!mine.length) return { prompt, unused: [] };
  let answers: Answer[] = prompt.answers.map((a) => ({ ...a }));
  const unused: Fix[] = [];
  for (const f of mine) {
    const key = normalize(f.answer);
    let hit = answers.find((a) => normalize(a.name) === key || a.aliases?.some((x) => normalize(x) === key));
    if (f.remove) {
      if (hit) answers = answers.filter((a) => a !== hit);
      else unused.push(f);
      continue;
    }
    if (!hit) {
      // A '*' fix only adds aliases where the answer already is.
      if (f.prompt_id === "*" || !f.tier) {
        if (f.prompt_id !== "*") unused.push(f);
        continue;
      }
      hit = { name: f.answer, tier: f.tier };
      answers.push(hit);
    }
    if (f.tier) {
      if (f.tier === "holy-grail" || f.tier === "staff-pick") for (const a of answers) if (a.tier === f.tier && a !== hit) a.tier = "album-track";
      hit.tier = f.tier;
    }
    const taken = new Set(answers.flatMap((a) => [a.name, ...(a.aliases ?? [])]).map(normalize));
    const extra = f.aliases.filter((x) => {
      const k = normalize(x);
      if (!k || taken.has(k)) return false;
      taken.add(k);
      return true;
    });
    if (extra.length) hit.aliases = [...(hit.aliases ?? []), ...extra];
  }
  // Removing the grail leaves none: the deepest remaining answer takes it.
  if (!answers.some((a) => a.tier === "holy-grail") && answers.length) answers[answers.length - 1].tier = "holy-grail";
  return { prompt: { ...prompt, answers }, unused };
}
