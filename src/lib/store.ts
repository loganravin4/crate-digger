// Prompts and their answers live in Neon (written by scripts/generate). This is the site's one way in.
//
// Without a database (the smoke tests' production build), PROMPT_FIXTURE can name a JSON file of
// { pack: Prompt[] } to stand in for it. Otherwise there are no prompts and the game says so.

import fs from "node:fs";
import path from "node:path";
import { neon } from "@neondatabase/serverless";
import { cacheLife } from "next/cache";
import type { Check, Prompt } from "@/data/types";
import { oneStaffPick } from "@/lib/tiers";

type Row = { id: string; text: string; rule: string | null; answers: unknown; check_spec: unknown };

const toPrompt = (r: Row): Prompt | null => {
  if (!Array.isArray(r.answers)) return null;
  const check = r.check_spec && typeof r.check_spec === "object" ? (r.check_spec as Check) : undefined;
  return { id: r.id, text: r.text, ...(r.rule ? { rule: r.rule } : {}), ...(check ? { check } : {}), answers: oneStaffPick(r.answers as Prompt["answers"]) };
};

function fixture(): Record<string, Prompt[]> | null {
  const file = process.env.PROMPT_FIXTURE;
  if (!file) return null;
  return JSON.parse(fs.readFileSync(path.resolve(process.cwd(), file), "utf8")) as Record<string, Prompt[]>;
}

const db = () => (process.env.DATABASE_URL ? neon(process.env.DATABASE_URL) : null);

/**
 * A pack's live curated prompts: the practice pool, and the daily pick when no deal is published.
 * Cached for hours, so the game still deals if the database blips. Throws on a database error,
 * so a failure is never cached.
 */
export async function packPool(pack: string): Promise<Prompt[]> {
  "use cache";
  cacheLife("hours");
  const sql = db();
  if (!sql) return fixture()?.[pack] ?? [];
  const rows = (await sql`
    select id, text, rule, answers, check_spec from prompts
    where pack = ${pack} and source = 'curated' and status = 'queued'
    order by id`) as Row[];
  return rows.map(toPrompt).filter((p): p is Prompt => p !== null);
}

/** The pool, or none when the database can't be reached: the page then says the shop is shut. */
export async function packPoolOrEmpty(pack: string): Promise<Prompt[]> {
  try {
    return await packPool(pack);
  } catch (e) {
    console.error(`prompts for ${pack}:`, e);
    return [];
  }
}

// Only prompts whose answers are already public: curated, or dealt up to tomorrow (UTC).
const PUBLIC = `(p.source = 'curated' or exists (select 1 from deals d where p.id = any (d.prompt_ids) and d.date <= (now() at time zone 'utc')::date + 1))`;

/** A public prompt by id, for /api/judge. */
export async function publicPrompt(id: string): Promise<Prompt | null> {
  const sql = db();
  if (!sql) return Object.values(fixture() ?? {}).flat().find((p) => p.id === id) ?? null;
  const [row] = (await sql.query(`select p.id, p.text, p.rule, p.answers, p.check_spec from prompts p where p.id = $1 and ${PUBLIC}`, [id])) as Row[];
  return row ? toPrompt(row) : null;
}

/** A public prompt's long tail: correct answers past the curated list, all White Label. Null if unknown. */
export async function publicTail(id: string): Promise<string[] | null> {
  const sql = db();
  if (!sql) return null;
  const [row] = await sql.query(`select coalesce(p.tail, '[]'::jsonb) as tail from prompts p where p.id = $1 and ${PUBLIC}`, [id]);
  return row && Array.isArray(row.tail) ? (row.tail as string[]) : null;
}
