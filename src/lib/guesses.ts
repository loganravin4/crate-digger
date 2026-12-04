import type { Pick } from "./storage";

const DAY_ID = "crate-digger:day-id";

/**
 * A random id for one local date, replaced the next day, so a device's rounds count once per day but
 * can't be linked across days. Separate from the report id in report.ts.
 */
function dayId(day: string): string {
  try {
    const saved = JSON.parse(localStorage.getItem(DAY_ID) ?? "null") as { day?: string; id?: string } | null;
    if (saved?.day === day && saved.id) return saved.id;
    const id = crypto.randomUUID();
    localStorage.setItem(DAY_ID, JSON.stringify({ day, id }));
    return id;
  } catch {
    return crypto.randomUUID();
  }
}

/**
 * Logs a finished daily round to /api/guess: the answer landed and the guesses that missed. Fire
 * and forget; keepalive lets it finish when the player closes the tab right after the last round.
 */
export function logRound(pick: Pick, day: string) {
  const misses = pick.matched || !pick.input ? pick.tries : [...pick.tries, pick.input];
  try {
    void fetch("/api/guess", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ promptId: pick.promptId, device: dayId(day), day, matched: pick.matched, misses: misses.slice(0, 15) }),
      keepalive: true,
    }).catch(() => {});
  } catch {
    // No network or fetch blocked: the game doesn't depend on it.
  }
}
