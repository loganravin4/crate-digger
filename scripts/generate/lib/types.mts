// Shapes shared by the pipeline scripts, plus the pack list. Type imports are stripped when Node runs these files.
import type { Check } from "../../../src/data/types.ts";
import type { TierId } from "../../../src/lib/tiers.ts";

export type { Check, TierId };
export type Pack = "general" | "hiphop" | "pop";
export const PACK_IDS: Pack[] = ["general", "hiphop", "pop"];
