import type { TierId } from "@/lib/tiers";

export type Answer = {
  /** Canonical display name, e.g. "Purple Rain". */
  name: string;
  /** Other spellings players might type. Case, punctuation, accents, and a leading "the" are already handled. */
  aliases?: string[];
  /** Fixed rarity tier, assigned from popularity evidence plus judgment. Each prompt has one holy-grail. */
  tier: TierId;
  /** Optional one-line note shown when this answer lands, in the game's own voice. */
  quip?: string;
  /** Long-tail coverage loaded at runtime (/api/tail). Matches exactly, never by typo. */
  tail?: true;
};

/**
 * How the server judges a guess that isn't in `answers` (see /api/judge). A catalog check looks the
 * guess up on Deezer; anything else goes to a language model with web grounding.
 */
export type Check =
  /** Any track by this Deezer artist (lead or featured). */
  | { kind: "artist-track"; artistId: number; artist: string }
  /** Any album or EP by this Deezer artist. */
  | { kind: "artist-album"; artistId: number; artist: string }
  /** Any track released in this year. */
  | { kind: "year-track"; year: number }
  /** Any track released from `since` on with `word` in its title, as a whole word. */
  | { kind: "word-track"; word: string; since: number }
  /** Any track released from `since` on with one of `words` in its title ("#" is any number): "a color". */
  | { kind: "theme-track"; theme: string; words: string[]; since: number }
  /** No catalog fits (members of a group, artists from a city): ask a model. */
  | { kind: "open" };

export type Prompt = {
  id: string;
  /** Imperative prompt shown to the player, e.g. "Name a song by Prince". */
  text: string;
  /** Short clarifier of what counts, e.g. "Solo albums only". Optional. */
  rule?: string;
  /** How a guess outside the list gets checked. Missing means "open". */
  check?: Check;
  answers: Answer[];
};

