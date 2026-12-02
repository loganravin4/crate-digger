import type { Prompt } from "@/data/types";
import { ROUNDS } from "./score";

/**
 * Today's set from the database (via /api/deal), published by scripts/generate/publish.mjs. Null
 * when there's no database, the date has no deal yet, or the request fails: the caller then falls
 * back to the built-in daily pick, so the game never waits on the database to be playable.
 */
export async function fetchDeal(packId: string, dateKey: string): Promise<Prompt[] | null> {
  try {
    const res = await fetch(`/api/deal/${encodeURIComponent(packId)}?date=${encodeURIComponent(dateKey)}`, { signal: AbortSignal.timeout(4000) });
    if (!res.ok) return null;
    const prompts = (await res.json()) as Prompt[] | null;
    return prompts?.length === ROUNDS ? prompts : null;
  } catch {
    return null;
  }
}
