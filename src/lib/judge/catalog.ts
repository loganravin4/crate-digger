// Catalog checks on Deezer for guesses outside the list. A hit names the real title and a tier from
// its popularity; a mismatch is a confident "no" with a reason; a miss means ask the model.

import type { Check } from "@/data/types";
import { artistAlbums, artistTop, deezer, getAlbum, searchTracks, type DeezerTrack } from "@/lib/catalog/deezer";
import type { TierId } from "@/lib/tiers";
import { findWord, hasWord } from "@/lib/words";
import { sameTitle } from "./text";
import { clampTier, tierFromFans, tierFromPosition, tierFromRank } from "./tier";

export type CatalogResult =
  | { kind: "hit"; name: string; tier: TierId }
  | { kind: "mismatch"; reason: string }
  /** Not confirmed. `hint` is what the catalog did see, passed to the model as context. */
  | { kind: "miss"; hint?: string };

/** "Get Lucky (feat. Pharrell Williams)" -> "Get Lucky"; version tags are already gone from title_short. */
const display = (t: DeezerTrack) => (t.title_short || t.title).replace(/\s*[([](feat|ft|with)\.?\s[^)\]]*[)\]]/gi, "").trim();
const titleMatches = (guess: string, t: DeezerTrack) => sameTitle(guess, t.title_short || t.title) || sameTitle(guess, t.title);
const byRank = (a: DeezerTrack, b: DeezerTrack) => (b.rank ?? 0) - (a.rank ?? 0);

// An artist's top-track ranks barely move within a day; one lookup per artist per instance.
const tops = new Map<number, { at: number; ranks: number[] }>();
async function topRanks(artistId: number): Promise<number[]> {
  const hit = tops.get(artistId);
  if (hit && Date.now() - hit.at < 86_400_000) return hit.ranks;
  const ranks = (await artistTop(artistId)).map((t) => t.rank);
  tops.set(artistId, { at: Date.now(), ranks });
  return ranks;
}

type Page = { data?: DeezerTrack[] };

async function artistTrack(check: Extract<Check, { kind: "artist-track" }>, guess: string): Promise<CatalogResult> {
  let results = await searchTracks(check.artist, guess);
  let matches = results.filter((t) => titleMatches(guess, t));
  // The field search is exact; a plain query forgives typos and loose wording.
  if (!matches.length) {
    const plain = (await deezer<Page>("/search", { q: `${check.artist} ${guess}`.replace(/"/g, ""), limit: 15 })).data ?? [];
    results = [...results, ...plain];
    matches = plain.filter((t) => titleMatches(guess, t));
  }
  matches.sort(byRank);
  const credited = (t: DeezerTrack) => t.artist?.id === check.artistId || !!t.contributors?.some((c) => c.id === check.artistId);
  let ours = matches.filter(credited);
  // Search results only carry the lead artist; a featured credit needs the full track.
  if (!ours.length) {
    for (const t of matches.slice(0, 3)) {
      const full = await deezer<DeezerTrack>(`/track/${t.id}`);
      if (credited(full)) {
        ours = [{ ...t, contributors: full.contributors }];
        break;
      }
    }
  }
  if (ours.length) {
    const best = ours[0];
    return { kind: "hit", name: display(best), tier: clampTier(tierFromPosition(best.rank, await topRanks(check.artistId))) };
  }

  // A title the player knows from the right artist, just not a song: an album.
  const album =
    results.find((t) => t.artist?.id === check.artistId && t.album && sameTitle(guess, t.album.title)) ??
    (await artistAlbums(check.artistId)).find((a) => a.record_type !== "single" && sameTitle(guess, a.title));
  if (album) return { kind: "mismatch", reason: "That’s an album, not a song." };
  if (matches[0]) return { kind: "miss", hint: `Deezer has a track called “${display(matches[0])}” by ${matches[0].artist?.name}, not credited to ${check.artist}.` };
  return { kind: "miss" };
}

async function artistAlbum(check: Extract<Check, { kind: "artist-album" }>, guess: string): Promise<CatalogResult> {
  const albums = await artistAlbums(check.artistId);
  const full = albums.filter((a) => a.record_type !== "single");
  const hit = full.filter((a) => sameTitle(guess, a.title)).sort((a, b) => (b.fans ?? 0) - (a.fans ?? 0))[0];
  if (hit) {
    const name = hit.title.replace(/\s*[([][^)\]]*[)\]]\s*/g, " ").trim() || hit.title;
    return { kind: "hit", name, tier: clampTier(tierFromFans(hit.fans ?? 0, full.map((a) => a.fans ?? 0))) };
  }
  const single = albums.some((a) => a.record_type === "single" && sameTitle(guess, a.title));
  const song = single || (await searchTracks(check.artist, guess)).some((t) => t.artist?.id === check.artistId && titleMatches(guess, t));
  if (song) return { kind: "mismatch", reason: "That’s a song, not an album." };
  return { kind: "miss" };
}

const KARAOKE = /karaoke|backing track|instrumental|in the style of|originally performed|made famous|tribute/i;

async function yearTrack(check: Extract<Check, { kind: "year-track" }>, guess: string): Promise<CatalogResult> {
  // The plain query ranks the original first; the track: field search buries it under karaoke.
  const found = (await deezer<Page>("/search", { q: guess.replace(/"/g, ""), limit: 15 })).data ?? [];
  const matches = found.filter((t) => titleMatches(guess, t) && !KARAOKE.test(t.title) && !KARAOKE.test(t.artist?.name ?? "")).sort(byRank);
  if (!matches.length) return { kind: "miss" };
  // The best-ranked version is the one players mean; covers from other years don't count. Its
  // artist's other releases of it (single, album) can carry the original date.
  const lead = matches[0];
  const versions = matches.filter((t) => t.artist?.id === lead.artist?.id).slice(0, 3);
  const dated = await Promise.all(
    versions.map(async (t) => ({ t, date: t.album?.id ? ((await getAlbum(t.album.id).catch(() => null))?.release_date ?? "") : "" })),
  );
  const hit = dated.find((d) => d.date.startsWith(String(check.year)));
  if (hit) return { kind: "hit", name: display(hit.t), tier: clampTier(tierFromRank(hit.t.rank)) };
  // Reissues and compilations carry later dates, so a different year is a hint, not a no.
  const years = [...new Set(dated.map((d) => d.date.slice(0, 4)).filter(Boolean))].sort();
  return { kind: "miss", hint: years.length ? `Deezer has “${display(lead)}” by ${lead.artist?.name}, dated ${years.join(", ")}.` : undefined };
}

export { hasWord };

async function wordTrack(check: Extract<Check, { kind: "word-track" }>, guess: string): Promise<CatalogResult> {
  // Settled without a lookup: the rule is about the title the player typed.
  if (!hasWord(guess, check.word)) return { kind: "mismatch", reason: `That title doesn’t have “${check.word}” in it.` };
  return sinceTrack(check.since, guess);
}

async function themeTrack(check: Extract<Check, { kind: "theme-track" }>, guess: string): Promise<CatalogResult> {
  if (!findWord(guess, check.words)) {
    const some = check.words.filter((w) => w !== "#").slice(0, 5);
    return { kind: "mismatch", reason: `That title has no ${check.theme} we count (${some.join(", ")}…).` };
  }
  return sinceTrack(check.since, guess);
}

/** A real track that first came out in `since` or later. */
async function sinceTrack(since: number, guess: string): Promise<CatalogResult> {
  const found = (await deezer<Page>("/search", { q: guess.replace(/"/g, ""), limit: 15 })).data ?? [];
  const matches = found.filter((t) => titleMatches(guess, t) && !KARAOKE.test(t.title) && !KARAOKE.test(t.artist?.name ?? "")).sort(byRank);
  if (!matches.length) return { kind: "miss" };
  const lead = matches[0];
  const versions = matches.filter((t) => t.artist?.id === lead.artist?.id).slice(0, 3);
  const years = (
    await Promise.all(versions.map(async (t) => (t.album?.id ? ((await getAlbum(t.album.id).catch(() => null))?.release_date ?? "") : "")))
  )
    .map((d) => Number(d.slice(0, 4)))
    .filter((y) => y > 0);
  if (!years.length) return { kind: "miss" };
  // The earliest release is the song's year; reissues only ever date it later.
  const first = Math.min(...years);
  if (first >= since) return { kind: "hit", name: display(lead), tier: clampTier(tierFromRank(lead.rank)) };
  return { kind: "mismatch", reason: `That one’s from ${first}; this crate starts in ${since}.` };
}

export async function checkCatalog(check: Check | undefined, guess: string): Promise<CatalogResult> {
  if (!check || check.kind === "open") return { kind: "miss" };
  if (check.kind === "artist-track") return artistTrack(check, guess);
  if (check.kind === "artist-album") return artistAlbum(check, guess);
  if (check.kind === "year-track") return yearTrack(check, guess);
  if (check.kind === "word-track") return wordTrack(check, guess);
  if (check.kind === "theme-track") return themeTrack(check, guess);
  return { kind: "miss" };
}
