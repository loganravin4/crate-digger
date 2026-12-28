// Turns ranked answers into the game's fixed tiers, and decides whether a prompt is fit to publish.
import { normalize } from "../../src/lib/match.ts";
import type { Release } from "./lib/catalog.mts";
import type { TierId } from "./lib/types.mts";

/** Seeded so a rerun picks the same Holy Grail. */
function seeded(str: string) {
  let h = 2166136261;
  for (const c of str) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return () => ((h = Math.imul(h ^ (h >>> 15), 2246822507) >>> 0) / 2 ** 32);
}

export const KNOWN_VIEWS = 15000; // 60-day views (~250 a day): a casual fan has likely heard of it

type Ranked = { name: string; views: number; fits?: boolean };

/**
 * answers: sorted by views, most first.
 * Radio Edit is the obvious handful, the next one is the Staff Pick, then bands by rank. One Holy Grail from the bottom quarter.
 * known: the views that make an answer well-known for this template; the grail floor scales with it.
 * grailFloor: the least popularity a Holy Grail needs, for scales other than pageviews (Deezer rank).
 */
export function assignTiers<A extends Ranked>(
  id: string,
  answers: A[],
  known = KNOWN_VIEWS,
  { grailFloor = Math.max(50, Math.round(known / 50)) }: { grailFloor?: number } = {},
): { answers: (A & { tier: TierId })[]; grailCandidates: string[] } {
  const n = answers.length;
  const radio = Math.max(3, Math.min(8, Math.round(n * 0.06)));
  const staff = radio + 1;
  const album = Math.max(staff, Math.round(n * 0.45));
  const bside = Math.max(album, Math.round(n * 0.8));
  const tiered = answers.map((a, i) => ({
    ...a,
    tier: (i < radio ? "radio-edit" : i < staff ? "staff-pick" : i < album ? "album-track" : i < bside ? "b-side" : "white-label") as TierId,
  }));

  // Grail candidates: bottom quarter, but something people do play or visit, and a name worth typing.
  const floor = Math.floor(n * 0.75);
  const pool = tiered.slice(floor).filter((a) => a.fits !== false && a.views >= grailFloor && a.name.length >= 3 && !/^\d+$/.test(a.name));
  const rand = seeded(id);
  const candidates: typeof tiered = [];
  for (let i = 0; i < 5 && pool.length; i++) candidates.push(pool.splice(Math.floor(rand() * pool.length), 1)[0]);
  if (candidates[0]) candidates[0].tier = "holy-grail";
  return { answers: tiered, grailCandidates: candidates.map((c) => c.name) };
}

/** Every reason a prompt shouldn't ship. Empty means it passes. */
export function gate(prompt: { known?: number; answers: { views: number; misfit?: boolean; tier: TierId }[] }): string[] {
  const fails: string[] = [];
  const n = prompt.answers.length;
  if (n < 40) fails.push(`only ${n} answers`);
  const known = prompt.answers.filter((a) => a.views >= (prompt.known ?? KNOWN_VIEWS) && !a.misfit).length;
  if (known < 6) fails.push(`only ${known} well-known answers`);
  if (!prompt.answers.some((a) => a.tier === "holy-grail")) fails.push("no Holy Grail candidate");
  return fails;
}

/**
 * An artist has a dozen or so albums, too few for percentile bands: the last few would land in White
 * Label though fans know them all ("folklore" did). Ranks by followers and by how known the songs
 * are together, keeps studio albums at B-Side or better, and drops side releases few people follow
 * (a 1,300-fan single collection made the Taylor Swift list). A self-titled album is one more Radio
 * Edit whatever its numbers: it's what a player types first.
 */
export function albumTiers(all: Release[], artist: string): { order: Release[]; tiers: TierId[] } {
  const own = all.find((r) => normalize(r.name) === normalize(artist));
  const releases = all.filter((r) => r !== own);
  const studioFans = releases.filter((r) => r.studio).map((r) => r.fans).sort((a, b) => a - b);
  const median = studioFans[Math.floor(studioFans.length / 2)] ?? 0;
  const kept = releases.filter((r) => r.studio || r.fans >= median * 0.1);
  const place = (key: (r: Release) => number) => new Map([...kept].sort((a, b) => key(b) - key(a)).map((r, i) => [r, i]));
  const byFans = place((r) => r.fans);
  const bySongs = place((r) => r.score);
  const order = [...kept].sort((a, b) => byFans.get(a)! + bySongs.get(a)! - (byFans.get(b)! + bySongs.get(b)!) || b.score - a.score);
  const n = order.length;
  const album = 3 + Math.ceil((n - 3) * 0.7);
  const tiers = order.map((r, i): TierId => {
    if (i < 3) return "radio-edit";
    if (i === 3) return "staff-pick";
    if (i < album) return "album-track";
    return r.studio || r.fans >= median * 0.25 ? "b-side" : "white-label";
  });
  // The grail is the least known studio album in the bottom half: a real album few would think of.
  let grail = -1;
  order.forEach((r, i) => {
    if (r.studio && i >= n / 2) grail = i;
  });
  if (grail < 0) grail = n - 1;
  tiers[grail] = "holy-grail";
  return own ? { order: [own, ...order], tiers: ["radio-edit", ...tiers] } : { order, tiers };
}
