// Shapes shared by the pipeline scripts, plus the pack list. Type imports are stripped when Node runs these files.
import type { Check } from "../../../src/data/types.ts";
import type { TierId } from "../../../src/lib/tiers.ts";

export type { Check, TierId };
export type Pack = "general" | "hiphop" | "pop";
export const PACK_IDS: Pack[] = ["general", "hiphop", "pop"];

/** One thing a template asks about: an artist, a label, a city, a word. */
export type Subject = {
  /** Category name (or `word:<w>`) the answers come from. */
  key: string;
  name: string;
  /** The subject's own Wikipedia article title, when it differs from `name`. */
  article?: string;
  size: number;
  /** Fixed packs, skipping the Wikidata lookup. */
  packs?: Pack[];
  /** The act's Deezer artist id, for catalog templates. */
  deezerId?: number;
};

/** A question shape: where its subjects and answers come from, and how it reads. */
export type Template = {
  id: string;
  packs?: Pack[];
  minSize: number;
  subjects(): Promise<Subject[]>;
  /** What a fitting answer's Wikipedia short description sounds like. */
  fits?: RegExp;
  /** 60-day views that make an answer well-known for this shape. */
  known?: number;
  /** In a genre pack, keep only that genre's answers. */
  genreOnly?: boolean;
  text(subject: Subject, pack: Pack): string;
  rule?: string;
  /** How the server judges a guess missing from the list. */
  check?(subject: Subject): Check;
  /** Wikipedia titles, ranked by pageviews. */
  answers?(subject: Subject): Promise<string[]>;
  /** Or answers already ranked by the catalog (views is the Deezer rank or chart score), most first. */
  ranked?(subject: Subject): Promise<{ name: string; views: number; fits: boolean }[]>;
  /** Least popularity a Holy Grail needs, on the ranked scale. */
  grailFloor?: number;
};

/** An answer as the generator writes it: the game's Answer plus review fields. */
export type GenAnswer = {
  name: string;
  aliases?: string[];
  tier: TierId;
  tail?: boolean;
  views: number;
  misfit?: boolean;
  quip?: string;
};

/** A generated prompt in out/<pack>.json (and out/<pack>.polished.json once the language pass has run). */
export type GenPrompt = {
  id: string;
  pack: Pack;
  template: string;
  subject: string;
  text: string;
  known: number;
  rule?: string;
  check?: Check;
  answers: GenAnswer[];
  grailCandidates: string[];
  fails: string[];
  polished?: boolean;
};
