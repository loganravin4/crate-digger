// In-memory token buckets. Per instance, so a determined client spread across instances gets a few
// times the allowance; the verdict cache and the model cap below bound the cost either way.

type Bucket = { tokens: number; at: number };

export function bucket(capacity: number, perMinute: number, maxKeys = 10_000) {
  const buckets = new Map<string, Bucket>();
  return {
    take(key: string, now = Date.now()): boolean {
      const b = buckets.get(key) ?? { tokens: capacity, at: now };
      b.tokens = Math.min(capacity, b.tokens + ((now - b.at) / 60_000) * perMinute);
      b.at = now;
      buckets.delete(key);
      if (buckets.size >= maxKeys) buckets.delete(buckets.keys().next().value as string);
      if (b.tokens < 1) {
        buckets.set(key, b);
        return false;
      }
      b.tokens -= 1;
      buckets.set(key, b);
      return true;
    },
    reset() {
      buckets.clear();
    },
  };
}

/** Judge requests per client IP. */
export const perIp = bucket(20, 20);
/** Model calls per instance, across all players: the spend ceiling. */
export const modelCalls = bucket(60, 60);
