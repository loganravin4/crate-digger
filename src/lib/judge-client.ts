import type { Answer } from "@/data/types";
import { isTier } from "./tiers";

export type Judgment = { verdict: "correct"; answer: Answer } | { verdict: "wrong"; reason?: string } | { verdict: "unsure" } | { verdict: "busy" };

/**
 * Asks /api/judge about a guess the list didn't match. "busy" means it couldn't be checked (rate
 * limit, server or network error, no answer within `timeoutMs`), so the same guess is worth resending.
 */
export async function judgeGuess(promptId: string, guess: string, opts: { exact?: boolean; timeoutMs?: number } = {}): Promise<Judgment> {
  const { exact = false, timeoutMs = 4500 } = opts;
  try {
    const res = await fetch("/api/judge", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ promptId, guess: guess.slice(0, 80), ...(exact ? { exact: true } : {}) }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return { verdict: res.status === 429 || res.status >= 500 ? "busy" : "unsure" };
    const data = (await res.json()) as { verdict?: string; answer?: { name?: unknown; tier?: unknown; aliases?: unknown }; reason?: unknown };
    if (data.verdict === "correct" && typeof data.answer?.name === "string" && isTier(data.answer.tier)) {
      const aliases = Array.isArray(data.answer.aliases) ? data.answer.aliases.filter((a): a is string => typeof a === "string") : [];
      return { verdict: "correct", answer: { name: data.answer.name, tier: data.answer.tier, ...(aliases.length ? { aliases } : {}) } };
    }
    if (data.verdict === "wrong") return { verdict: "wrong", ...(typeof data.reason === "string" && data.reason ? { reason: data.reason.slice(0, 120) } : {}) };
    return { verdict: data.verdict === "busy" ? "busy" : "unsure" };
  } catch {
    return { verdict: "busy" };
  }
}
