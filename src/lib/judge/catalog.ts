// Catalog checks on Deezer for guesses outside the list. A hit names the real title and a tier from
// its popularity; a mismatch is a confident "no" with a reason; a miss means ask the model.

import type { Check } from "@/data/types";
import { artistAlbums, artistTop, deezer, getAlbum, searchTracks, type DeezerAlbum, type DeezerTrack } from "@/lib/catalog/deezer";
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

/** One lookup per artist per instance per day: an artist's top tracks and albums barely move. */
function daily<T>(load: (artistId: number) => Promise<T>) {
  const kept = new Map<number, { at: number; value: Promise<T> }>();
  return (artistId: number): Promise<T> => {
    const hit = kept.get(artistId);
    if (hit && Date.now() - hit.at < 86_400_000) return hit.value;
    // The promise is kept, not the result, so a crowd on a new prompt shares one lookup
    const value = load(artistId);
    kept.set(artistId, { at: Date.now(), value });
    value.catch(() => kept.delete(artistId));
    return value;
  };
}
const topRanks = daily(async (id) => (await artistTop(id)).map((t) => t.rank));
const albumsOf = daily<DeezerAlbum[]>((id) => artistAlbums(id));

type Page = { data?: DeezerTrack[] };

async function artistTrack(check: Extract<Check, { kind: "artist-track" }>, guess: string): Promise<CatalogResult> {
  // Started together, since a player is waiting; the last two are only awaited when the first finds nothing.
  const plain = deezer<Page>("/search", { q: `${check.artist} ${guess}`.replace(/"/g, ""), limit: 15 }).then((p) => p.data ?? []);
  const albums = albumsOf(check.artistId);
  // Awaited below only if needed; until then a failure has no handler
  plain.catch(() => {});
  albums.catch(() => {});
  let results = await searchTracks(check.artist, guess);
  let matches = results.filter((t) => titleMatches(guess, t));
  // The field search is exact; a plain query forgives typos and loose wording.
  if (!matches.length) {
    results = [...results, ...(await plain)];
    matches = results.filter((t) => titleMatches(guess, t));
  }
  matches.sort(byRank);
  const credited = (t: DeezerTrack) => t.artist?.id === check.artistId || !!t.contributors?.some((c) => c.id === check.artistId);
  let ours = matches.filter(credited);
  // Search results only carry the lead artist; a featured credit needs the full track.
  if (!ours.length) {
    const top = matches.slice(0, 3);
    const full = await Promise.all(top.map((t) => deezer<DeezerTrack>(`/track/${t.id}`)));
    ours = top.filter((_, i) => credited(full[i])).slice(0, 1);
  }
  if (ours.length) {
    const best = ours[0];
    return { kind: "hit", name: display(best), tier: clampTier(tierFromPosition(best.rank, await topRanks(check.artistId).catch(() => []))) };
  }

  // A title the player knows from the right artist, just not a song: an album.
  const album =
    results.find((t) => t.artist?.id === check.artistId && t.album && sameTitle(guess, t.album.title)) ??
    (await albums).find((a) => a.record_type !== "single" && sameTitle(guess, a.title));
  if (album) return { kind: "mismatch", reason: "That’s an album, not a song." };
  if (matches[0]) return { kind: "miss", hint: `Deezer has a track called “${display(matches[0])}” by ${matches[0].artist?.name}, not credited to ${check.artist}.` };
  return { kind: "miss" };
}

async function artistAlbum(check: Extract<Check, { kind: "artist-album" }>, guess: string): Promise<CatalogResult> {
  const [albums, songs] = await Promise.all([albumsOf(check.artistId), searchTracks(check.artist, guess).catch(() => null)]);
  const full = albums.filter((a) => a.record_type !== "single");
  const hit = full.filter((a) => sameTitle(guess, a.title)).sort((a, b) => (b.fans ?? 0) - (a.fans ?? 0))[0];
  if (hit) {
    const name = hit.title.replace(/\s*[([][^)\]]*[)\]]\s*/g, " ").trim() || hit.title;
    return { kind: "hit", name, tier: clampTier(tierFromFans(hit.fans ?? 0, full.map((a) => a.fans ?? 0))) };
  }
  const single = albums.some((a) => a.record_type === "single" && sameTitle(guess, a.title));
  if (!single && !songs) throw new Error("Deezer lost the song search");
  const song = single || songs?.some((t) => t.artist?.id === check.artistId && titleMatches(guess, t));
  if (song) return { kind: "mismatch", reason: "That’s a song, not an album." };
  return { kind: "miss" };
}

const releaseDate = async (t: DeezerTrack) => (t.album?.id ? ((await getAlbum(t.album.id)).release_date ?? "") : "");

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
  let failed = false;
  const dated = await Promise.all(versions.map(async (t) => ({ t, date: await releaseDate(t).catch(() => ((failed = true), "")) })));
  const hit = dated.find((d) => d.date.startsWith(String(check.year)));
  if (hit) return { kind: "hit", name: display(hit.t), tier: clampTier(tierFromRank(hit.t.rank)) };
  if (failed) throw new Error("Deezer lost a release date");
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
  let failed = false;
  const years = (await Promise.all(versions.map((t) => releaseDate(t).catch(() => ((failed = true), "")))))
    .map((d) => Number(d.slice(0, 4)))
    .filter((y) => y > 0);
  if (!years.length && failed) throw new Error("Deezer lost a release date");
  if (!years.length) return { kind: "miss" };
  // The earliest release is the song's year; reissues only ever date it later.
  const first = Math.min(...years);
  if (first >= since) return { kind: "hit", name: display(lead), tier: clampTier(tierFromRank(lead.rank)) };
  return { kind: "mismatch", reason: `That one’s from ${first}; this crate starts in ${since}.` };
}

/** Throws when Deezer couldn't be asked, so a "miss" always means it looked and found nothing. */
export async function checkCatalog(check: Check | undefined, guess: string): Promise<CatalogResult> {
  if (!check || check.kind === "open") return { kind: "miss" };
  if (check.kind === "artist-track") return artistTrack(check, guess);
  if (check.kind === "artist-album") return artistAlbum(check, guess);
  if (check.kind === "year-track") return yearTrack(check, guess);
  if (check.kind === "word-track") return wordTrack(check, guess);
  if (check.kind === "theme-track") return themeTrack(check, guess);
  return { kind: "miss" };
}
