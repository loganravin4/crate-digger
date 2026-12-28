// Verdicts per (prompt, normalized guess): an in-process LRU in front of the verdicts table.
// Only settled verdicts are stored; "unsure" is retried next time.

import { connect } from "@/lib/db";
import { isTier, type TierId } from "@/lib/tiers";

export type Settled = {
  verdict: "correct" | "wrong";
  answer?: { name: string; tier: TierId; aliases?: string[] };
  reason?: string;
  source: "list" | "catalog" | "llm";
};

const MAX = 5000;
const lru = new Map<string, Settled>();
const keyOf = (promptId: string, guess: string) => `${promptId}\u0000${guess}`;

function remember(key: string, v: Settled) {
  lru.delete(key);
  lru.set(key, v);
  if (lru.size > MAX) lru.delete(lru.keys().next().value as string);
}

const MISS_MS = 10 * 60_000;
const misses = new Map<string, { at: number; hint?: string }>();

/** A guess the catalog just looked up and didn't have. Not a verdict: the model may still be asked. */
export function recentMiss(promptId: string, guess: string): { hint?: string } | null {
  const hit = misses.get(keyOf(promptId, guess));
  return hit && Date.now() - hit.at < MISS_MS ? hit : null;
}

export function rememberMiss(promptId: string, guess: string, hint?: string) {
  misses.set(keyOf(promptId, guess), { at: Date.now(), hint });
  if (misses.size > MAX) misses.delete(misses.keys().next().value as string);
}

export function clearMemory() {
  lru.clear();
  misses.clear();
}

export async function cached(promptId: string, guess: string): Promise<Settled | null> {
  const key = keyOf(promptId, guess);
  const hit = lru.get(key);
  if (hit) {
    remember(key, hit);
    return hit;
  }
  if (!process.env.DATABASE_URL) return null;
  try {
    const sql = connect(process.env.DATABASE_URL);
    const [row] = await sql`
      update verdicts set hits = hits + 1 where prompt_id = ${promptId} and guess = ${guess}
      returning verdict, name, tier, aliases, reason, source`;
    if (!row) return null;
    const v: Settled = { verdict: row.verdict === "correct" ? "correct" : "wrong", source: row.source };
    if (v.verdict === "correct" && typeof row.name === "string" && isTier(row.tier))
      v.answer = { name: row.name, tier: row.tier, ...(row.aliases?.length ? { aliases: row.aliases } : {}) };
    else if (v.verdict === "correct") return null;
    if (row.reason) v.reason = row.reason;
    remember(key, v);
    return v;
  } catch {
    return null;
  }
}

export async function store(promptId: string, guess: string, example: string, v: Settled) {
  remember(keyOf(promptId, guess), v);
  if (!process.env.DATABASE_URL) return;
  try {
    const sql = connect(process.env.DATABASE_URL);
    await sql`
      insert into verdicts (prompt_id, guess, verdict, name, tier, aliases, reason, source, example)
      values (${promptId}, ${guess}, ${v.verdict}, ${v.answer?.name ?? null}, ${v.answer?.tier ?? null},
        ${v.answer?.aliases ?? []}::text[], ${v.reason ?? null}, ${v.source}, ${example})
      on conflict (prompt_id, guess) do nothing`;
  } catch {
    // The verdict still stands for this request and lives in memory.
  }
}
