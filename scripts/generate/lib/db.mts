// The generator's connection to Neon, with db/schema.sql applied (its statements are safe to repeat).
import fs from "node:fs";
import path from "node:path";
import { neon, type NeonQueryFunction } from "@neondatabase/serverless";
import type { Prompt } from "../../../src/data/types.ts";
import { lockedIds, type Deal } from "./schedule.mts";

export type Sql = NeonQueryFunction<false, false>;

const root = path.resolve(import.meta.dirname, "../../..");

/** Neon from DATABASE_URL with the schema applied, or null when it isn't set. */
export async function openDb(): Promise<Sql | null> {
  if (!process.env.DATABASE_URL) return null;
  const sql = neon(process.env.DATABASE_URL);
  // The HTTP driver sends one statement per query.
  const schema = fs.readFileSync(path.join(root, "db/schema.sql"), "utf8").replace(/--.*$/gm, "");
  for (const stmt of schema.split(";").map((s) => s.trim()).filter(Boolean)) await sql.query(stmt);
  return sql;
}

/** Ids in deals up to tomorrow (UTC): everyone may be playing them, so they never change. */
export async function locked(sql: Sql): Promise<Set<string>> {
  const deals = (await sql`select pack, to_char(date, 'YYYY-MM-DD') as date, prompt_ids from deals where date >= (now() at time zone 'utc')::date - 2`) as Deal[];
  return lockedIds(deals);
}

/**
 * Writes a pack's curated prompts and their tails. With retireOthers, the pack's curated prompts
 * that this run didn't build are retired, and the next publish takes them out of upcoming deals.
 */
export async function writeCurated(
  sql: Sql,
  pack: string,
  prompts: Prompt[],
  tails: Map<string, string[]>,
  { retireOthers }: { retireOthers: boolean },
): Promise<{ written: number; held: string[]; retired: number }> {
  const hold = await locked(sql);
  const rows = prompts
    .filter((p) => !hold.has(p.id))
    .map((p) => ({ id: p.id, pack, text: p.text, rule: p.rule ?? null, answers: p.answers, check_spec: p.check ?? null, tail: tails.get(p.id) ?? null }));
  for (let i = 0; i < rows.length; i += 20) {
    await sql.query(
      `insert into prompts (id, pack, source, text, rule, answers, check_spec, tail)
       select id, pack, 'curated', text, rule, answers, check_spec, tail
       from jsonb_to_recordset($1::jsonb) as r(id text, pack text, text text, rule text, answers jsonb, check_spec jsonb, tail jsonb)
       on conflict (id) do update set pack = excluded.pack, source = 'curated', text = excluded.text, rule = excluded.rule,
         answers = excluded.answers, check_spec = excluded.check_spec, tail = excluded.tail, status = 'queued', retired_at = null`,
      [JSON.stringify(rows.slice(i, i + 20))],
    );
  }
  let retired = 0;
  if (retireOthers) {
    const ids = prompts.map((p) => p.id);
    const gone = await sql`
      update prompts set status = 'retired'
      where pack = ${pack} and source = 'curated' and status = 'queued' and not (id = any (${ids}::text[]))
      returning id`;
    retired = gone.length;
  }
  return { written: rows.length, held: prompts.filter((p) => hold.has(p.id)).map((p) => p.id), retired };
}
