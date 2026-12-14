// Deal scheduling for publish.mts, kept free of I/O so it can be tested.

export type Deal = { pack: string; date: string; prompt_ids: string[] };
export type Dealable = { id: string; pack: string; template?: string | null; subject?: string | null };

export const ROUNDS = 7;
export const PER_TEMPLATE = 2; // a day never has more than two prompts of one generated shape

/** UTC date `offset` days from `base`, as YYYY-MM-DD. */
export const day = (offset: number, base = new Date()): string =>
  new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), base.getUTCDate() + offset)).toISOString().slice(0, 10);

/** Days up to tomorrow (UTC) have started somewhere in the world: their deals and prompts never change. */
export const lockedThrough = (base = new Date()) => day(1, base);

/** Ids of prompts in a deal that has locked; publish never updates these. */
export const lockedIds = (deals: Deal[], base = new Date()): Set<string> => new Set(deals.filter((d) => d.date <= lockedThrough(base)).flatMap((d) => d.prompt_ids));

function hash(s: string): number {
  let h = 2166136261;
  for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return h >>> 0;
}

/**
 * New deals for every day from the day after tomorrow through `days` ahead that doesn't have one.
 * Existing deals are never replaced. Picks least recently used first (never used before all), with
 * no repeated subject and at most PER_TEMPLATE of one template in a day when the pool allows.
 *
 * deals: already in the database (any date). pool: prompts that may be dealt (retired ones excluded).
 */
export function schedule({
  deals,
  pool,
  packs,
  days,
  base = new Date(),
  log = () => {},
}: { deals: Deal[]; pool: Dealable[]; packs: string[]; days: number; base?: Date; log?: (line: string) => void }): Deal[] {
  const created: Deal[] = [];
  for (const pack of packs) {
    const lastUsed = new Map<string, string>();
    for (const d of deals) if (d.pack === pack) for (const id of d.prompt_ids) lastUsed.set(id, d.date);
    const have = new Set(deals.filter((d) => d.pack === pack).map((d) => d.date));
    const candidates = pool.filter((p) => p.pack === pack);
    if (candidates.length < ROUNDS) {
      log(`  ${pack}: only ${candidates.length} prompts, skipping`);
      continue;
    }

    for (let i = 2; i <= days; i++) {
      const date = day(i, base);
      if (have.has(date)) continue;
      const order = candidates
        .map((p) => ({ p, used: lastUsed.get(p.id) ?? "", tie: hash(`${p.id}:${date}`) }))
        .sort((a, b) => (a.used < b.used ? -1 : a.used > b.used ? 1 : a.tie - b.tie));
      const picked: Dealable[] = [];
      const shapes = new Map<string, number>();
      const subjects = new Set<string>();
      for (const { p } of order) {
        if (picked.length === ROUNDS) break;
        if (p.subject && subjects.has(p.subject)) continue;
        if (p.template && (shapes.get(p.template) ?? 0) >= PER_TEMPLATE) continue;
        picked.push(p);
        if (p.subject) subjects.add(p.subject);
        if (p.template) shapes.set(p.template, (shapes.get(p.template) ?? 0) + 1);
      }
      // Constraints can't always be met with a small pool; top up from the order rather than skip a day.
      for (const { p } of order) if (picked.length < ROUNDS && !picked.includes(p)) picked.push(p);
      for (const p of picked) lastUsed.set(p.id, date);
      created.push({ pack, date, prompt_ids: picked.map((p) => p.id) });
    }
    log(`  ${pack}: ${created.filter((d) => d.pack === pack).length} new days from ${candidates.length} prompts`);
  }
  return created;
}

/** The fewest days between two deals of one prompt in a pack's deals, or null when nothing repeats. */
export function shortestGap(deals: Deal[], pack: string): number | null {
  const last = new Map<string, number>();
  let gap: number | null = null;
  for (const d of [...deals].filter((x) => x.pack === pack).sort((a, b) => (a.date < b.date ? -1 : 1))) {
    const t = Date.parse(`${d.date}T00:00:00Z`) / 86_400_000;
    for (const id of d.prompt_ids) {
      const prev = last.get(id);
      if (prev !== undefined && (gap === null || t - prev < gap)) gap = t - prev;
      last.set(id, t);
    }
  }
  return gap;
}
