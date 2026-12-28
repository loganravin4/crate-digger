import { distance, normalize, soundsLike } from "@/lib/match";

export { normalize };

/** Title with parentheticals, "feat." tails, and " - Remastered" style suffixes removed, normalized. */
export function loose(raw: string): string {
  return normalize(
    raw
      .replace(/\s*[([][^)\]]*[)\]]\s*/g, " ")
      .replace(/\s+(feat\.?|ft\.?|featuring)\s.*$/i, "")
      .replace(/\s+-\s+.*$/, ""),
  );
}

/** Sørensen–Dice similarity of character bigrams, 0..1. */
export function dice(a: string, b: string): number {
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;
  const grams = new Map<string, number>();
  for (let i = 0; i < a.length - 1; i++) grams.set(a.slice(i, i + 2), (grams.get(a.slice(i, i + 2)) ?? 0) + 1);
  let hits = 0;
  for (let i = 0; i < b.length - 1; i++) {
    const g = b.slice(i, i + 2);
    const n = grams.get(g) ?? 0;
    if (n > 0) {
      grams.set(g, n - 1);
      hits++;
    }
  }
  return (2 * hits) / (a.length + b.length - 2);
}

/** Title equality for catalog lookups: exact, loose, or the same by sound, with one typo allowed on titles of 5+ characters. */
export function sameTitle(guess: string, title: string): boolean {
  const g = [normalize(guess), loose(guess)].filter(Boolean);
  const t = [normalize(title), loose(title)].filter(Boolean);
  if (g.some((x) => t.includes(x)) || soundsLike(guess, title)) return true;
  return g.some((x) => x.length >= 5 && t.some((y) => distance(x, y, 1) <= 1));
}

/** Whether a model's canonical name is plausibly what the player typed, so it can't swap in another answer. */
export function plausiblySame(guess: string, canonical: string): boolean {
  if (sameTitle(guess, canonical)) return true;
  const a = loose(guess) || normalize(guess);
  const b = loose(canonical) || normalize(canonical);
  if (!a || !b) return false;
  const max = a.length < 9 ? 1 : 2;
  return distance(a, b, max) <= max || (Math.min(a.length, b.length) >= 6 && dice(a, b) >= 0.8);
}
