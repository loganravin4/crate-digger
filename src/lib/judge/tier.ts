import { depthOf, type TierId } from "@/lib/tiers";

export type Fame = "household" | "known" | "deep" | "obscure";

/** An answer that wasn't on our list lands between Album Track and White Label: Radio Edit, the Staff Pick and the grail are the list's own. */
export function clampTier(tier: TierId): TierId {
  if (depthOf(tier) < depthOf("album-track")) return "album-track";
  if (depthOf(tier) > depthOf("white-label")) return "white-label";
  return tier;
}

export function tierFromFame(fame: Fame): TierId {
  return ({ household: "album-track", known: "album-track", deep: "b-side", obscure: "white-label" } as const)[fame] ?? "b-side";
}

/** Where a rank sits among a reference list (an artist's top tracks, best first). */
export function tierFromPosition(rank: number, reference: number[]): TierId {
  const sorted = [...reference].sort((a, b) => b - a);
  if (!sorted.length) return tierFromRank(rank);
  const pos = sorted.findIndex((r) => rank >= r);
  if (pos >= 0 && pos < 50) return "album-track";
  if (pos >= 0 || rank >= sorted[sorted.length - 1] * 0.6) return "b-side";
  return "white-label";
}

/** Deezer rank on its own, for checks without an artist (a year). */
export function tierFromRank(rank: number): TierId {
  if (rank >= 500_000) return "album-track";
  if (rank >= 200_000) return "b-side";
  return "white-label";
}

/** Album popularity among the artist's releases, by fans. */
export function tierFromFans(fans: number, all: number[]): TierId {
  const pos = [...all].sort((a, b) => b - a).findIndex((f) => fans >= f);
  if (pos >= 0 && pos < 8) return "album-track";
  if (pos >= 0 && pos < 20) return "b-side";
  return "white-label";
}
