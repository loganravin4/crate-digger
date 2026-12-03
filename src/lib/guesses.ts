import { deviceId } from "./report";
import type { Pick } from "./storage";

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
      body: JSON.stringify({ promptId: pick.promptId, device: deviceId(), day, matched: pick.matched, misses: misses.slice(0, 15) }),
      keepalive: true,
    }).catch(() => {});
  } catch {
    // No network or fetch blocked: the game doesn't depend on it.
  }
}
