import type { Check, Prompt } from "@/data/types";
import { findArtist } from "@/lib/catalog/deezer";
import { normalize } from "@/lib/match";
import { publicPrompt } from "@/lib/store";

const KEEP_MS = 5 * 60_000;
const loaded = new Map<string, { at: number; prompt: Prompt }>();

/** A prompt by id, if its answers are public (curated, or dealt up to tomorrow), mirroring /api/guess. Kept a few minutes: a round's guesses all need it. */
export async function loadPrompt(id: string): Promise<Prompt | null> {
  const hit = loaded.get(id);
  if (hit && Date.now() - hit.at < KEEP_MS) return hit.prompt;
  const prompt = await publicPrompt(id);
  if (prompt) loaded.set(id, { at: Date.now(), prompt });
  return prompt;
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
      const found = await findArtist(name);
      // Only the artist the prompt means: "Prince" mustn't resolve to "Prince Royce".
      if (!found || normalize(found.name) !== normalize(name)) return undefined;
      const kind = /^album/i.test(m[1]) ? "artist-album" : "artist-track";
      return { kind, artistId: found.id, artist: found.name } as Check;
    })().catch(() => {
      // Deezer failed, so ask again next time
      inferred.delete(prompt.id);
      return undefined;
    });
    inferred.set(prompt.id, hit);
  }
  return hit;
}
