// The packs themselves. Their prompts and answers are in the database (src/lib/store.ts).

export type PackMeta = {
  id: string;
  name: string;
  /** Series line printed on the sleeve. */
  series: string;
  blurb: string;
  /** CSS custom-property suffix: --field-<tone>, --on-<tone>. */
  tone: "ochre" | "vermilion" | "cobalt";
  /** Average uppercase glyph width (em) of this pack's display voice, for fitting cover type. */
  glyph: number;
};

export const PACKS: PackMeta[] = [
  {
    id: "general",
    name: "General",
    series: "The Whole Shop",
    blurb: "Every genre since 2000. Taylor to Bad Bunny, plus each year's biggest hits.",
    tone: "ochre",
    glyph: 0.46,
  },
  {
    id: "hiphop",
    name: "Hip-Hop",
    series: "Breaks & Bars",
    blurb: "Rap and R&B from 50 Cent to now. Drake, Kendrick, SZA, and the crews.",
    tone: "vermilion",
    glyph: 0.9,
  },
  {
    id: "pop",
    name: "Pop",
    series: "Chart Material",
    blurb: "Divas, boy bands, and K-pop. Gaga to Sabrina Carpenter, 2000 through today.",
    tone: "cobalt",
    glyph: 0.52,
  },
];

export const packMeta = (id: string): PackMeta | null => PACKS.find((p) => p.id === id) ?? null;
