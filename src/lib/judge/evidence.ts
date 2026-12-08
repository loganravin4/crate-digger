// Free stand-in for paid web search: Wikipedia and Deezer results for the guess, handed to the
// model as reference text. Both are keyless and free. The text is third-party, so the model is
// told it's data, never instructions.

import type { Prompt } from "@/data/types";
import { deezer as get, searchAnyTrack, type DeezerTrack } from "@/lib/catalog/deezer";

import { artistOf } from "./prompts";

const deezerSearch = async (q: string) => (await get<{ data?: DeezerTrack[] }>("/search", { q, limit: 5 })).data ?? [];

const UA = "CrateDigger/0.1 (music trivia game)";

const strip = (html: string) => html.replace(/<[^>]*>/g, "").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/&#0?39;/g, "'").replace(/\s+/g, " ").trim();

/** What the prompt is about, for the search query: "Name a song by Pharrell Williams" -> "song by Pharrell Williams". */
const subjectOf = (prompt: Prompt) => prompt.text.replace(/^name (a|an|the)\s+/i, "");


async function wikipedia(query: string, timeoutMs: number): Promise<string[]> {
  const url = new URL("https://en.wikipedia.org/w/api.php");
  for (const [k, v] of Object.entries({ action: "query", list: "search", srsearch: query, srlimit: "3", srprop: "snippet", format: "json", formatversion: "2" }))
    url.searchParams.set(k, v);
  const res = await fetch(url, { headers: { "User-Agent": UA, "Api-User-Agent": UA }, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) return [];
  const body = (await res.json()) as { query?: { search?: { title: string; snippet: string }[] } };
  return (body.query?.search ?? []).map((h) => `Wikipedia "${h.title}": ${strip(h.snippet)}`.slice(0, 300));
}

async function deezer(guess: string, artist: string | undefined): Promise<string[]> {
  // With the artist in the query Deezer ranks their tracks first; by title alone it returns strangers' songs.
  const tracks = artist ? (await deezerSearch(`${guess} ${artist}`)) : await searchAnyTrack(guess, 5);
  return tracks.map((t) => {
    const by = [t.artist?.name, ...(t.contributors ?? []).map((c) => c.name)].filter((n, i, a) => n && a.indexOf(n) === i);
    return `Deezer track "${t.title}" by ${by.join(", ")}${t.album?.title ? ` (album "${t.album.title}")` : ""}`.slice(0, 300);
  });
}

/** Up to about ten short lines of reference text. Empty when every source failed or found nothing. */
export async function gatherEvidence(prompt: Prompt, guess: string, timeoutMs = 1500): Promise<string[]> {
  const settle = (p: Promise<string[]>) => p.catch(() => [] as string[]);
  const timer = new Promise<string[][]>((r) => setTimeout(() => r([]), timeoutMs + 200));
  const found = await Promise.race([
    Promise.all([settle(wikipedia(`"${guess}" ${subjectOf(prompt)}`, timeoutMs)), settle(wikipedia(guess, timeoutMs)), settle(deezer(guess, artistOf(prompt)))]),
    timer,
  ]);
  return [...new Set(found.flat())].slice(0, 10);
}
