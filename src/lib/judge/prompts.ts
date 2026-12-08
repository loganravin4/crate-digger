import { neon } from "@neondatabase/serverless";
import { getPack, PACKS } from "@/data/packs";
import type { Check, Prompt } from "@/data/types";
import { findArtist } from "@/lib/catalog/deezer";
import { normalize } from "@/lib/match";

/**
 * A prompt by id, from the server's own copy: the curated packs, or the prompts table for prompts
 * that are already public (curated, or dealt up to tomorrow), mirroring /api/guess.
 */
export async function loadPrompt(id: string): Promise<Prompt | null> {
  for (const meta of PACKS) {
    const hit = getPack(meta.id)?.data.prompts.find((p) => p.id === id);
    if (hit) return hit;
  }
  if (!process.env.DATABASE_URL) return null;
  const sql = neon(process.env.DATABASE_URL);
  const [row] = await sql`
    select p.id, p.text, p.rule, p.answers, to_jsonb(p) -> 'check_spec' as check_spec
    from prompts p
    where p.id = ${id}
      and (p.source = 'curated' or exists (select 1 from deals d where p.id = any (d.prompt_ids) and d.date <= (now() at time zone 'utc')::date + 1))`;
  if (!row || !Array.isArray(row.answers)) return null;
  const check = row.check_spec && typeof row.check_spec === "object" ? (row.check_spec as Check) : undefined;
  return { id: row.id, text: row.text, ...(row.rule ? { rule: row.rule } : {}), ...(check ? { check } : {}), answers: row.answers };
}

/** The artist a prompt names, from its check or from text like "Name a song by Pharrell Williams". */
export function artistOf(prompt: Prompt): string | undefined {
  if (prompt.check && "artist" in prompt.check) return prompt.check.artist;
  return prompt.text.match(/\b(songs?|albums?|tracks?|singles?) by (?:the )?(.+)$/i)?.[2]?.trim();
}

const inferred = new Map<string, Promise<Check | undefined>>();

/**
 * A prompt's check, or one worked out from its text when it has none (older database prompts):
 * "a song by X" becomes a Deezer check on X, so it's settled by the catalog instead of a model.
 */
export function checkFor(prompt: Prompt): Promise<Check | undefined> {
  if (prompt.check) return Promise.resolve(prompt.check);
  let hit = inferred.get(prompt.id);
  if (!hit) {
    hit = (async () => {
      const m = prompt.text.match(/\b(songs?|albums?|tracks?|singles?) by (?:the )?(.+)$/i);
      if (!m) return undefined;
      const name = m[2].trim();
      const found = await findArtist(name).catch(() => null);
      // Only the artist the prompt means: "Prince" mustn't resolve to "Prince Royce".
      if (!found || normalize(found.name) !== normalize(name)) return undefined;
      const kind = /^album/i.test(m[1]) ? "artist-album" : "artist-track";
      return { kind, artistId: found.id, artist: found.name } as Check;
    })();
    inferred.set(prompt.id, hit);
  }
  return hit;
}
