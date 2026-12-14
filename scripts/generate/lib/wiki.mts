// Name keys for the generator: the same normalization as the game (src/lib/match.ts): case, accents, "&",
// leading "the", punctuation.
export function normalize(raw: string): string {
  let s = raw.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/&/g, " and ").replace(/\$/g, "s").trim();
  s = s.replace(/^the\s+/, "");
  return s.replace(/[^a-z0-9]+/g, "");
}
