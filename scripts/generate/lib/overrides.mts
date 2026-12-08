// Tiers set by hand where Deezer's numbers mislead. They live here, not in the database, so every
// rebuild (including the weekly one) applies them again.
import type { Prompt } from "../../../src/data/types.ts";
import { normalize } from "../../../src/lib/match.ts";
import type { TierId } from "../../../src/lib/tiers.ts";

/** Prompt id, then answer name, then its tier. Naming a new Holy Grail demotes the old one to Album Track. */
export const OVERRIDES: Record<string, Record<string, TierId>> = {
  // Most of The Fame's plays are filed under The Fame Monster reissue, so it scored as an obscurity.
  "pop-c-albums-lady-gaga": { "The Fame": "radio-edit", Harlequin: "holy-grail" },
};

/** The prompt with its overrides applied. Throws when one names an answer the prompt lacks, so a typo can't pass quietly. */
export function applyOverrides(prompt: Prompt, overrides = OVERRIDES[prompt.id]): Prompt {
  if (!overrides) return prompt;
  const answers = prompt.answers.map((a) => ({ ...a }));
  for (const [name, tier] of Object.entries(overrides)) {
    const hit = answers.find((a) => normalize(a.name) === normalize(name));
    if (!hit) throw new Error(`${prompt.id}: override for "${name}" matches no answer`);
    if (tier === "holy-grail") for (const a of answers) if (a.tier === "holy-grail" && a !== hit) a.tier = "album-track";
    hit.tier = tier;
  }
  return { ...prompt, answers };
}
