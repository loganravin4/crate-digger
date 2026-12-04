// Real Postgres for tests, in process: PGlite runs the actual db/schema.sql, so the SQL in the
// route handlers (date gating, caps, conflict handling) is what gets tested. Nothing here reaches Neon.
import fs from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";

type Row = Record<string, unknown>;
export type Sql = ((strings: TemplateStringsArray, ...values: unknown[]) => Promise<Row[]>) & {
  query: (text: string, params?: unknown[]) => Promise<Row[]>;
};

const schema = fs.readFileSync(path.resolve(import.meta.dirname, "../db/schema.sql"), "utf8");

/** A fresh database with the schema applied, and a client shaped like the one `neon(url)` returns. */
export async function freshDb(): Promise<{ pg: PGlite; sql: Sql }> {
  const pg = new PGlite();
  await pg.exec(schema);
  const query = async (text: string, params: unknown[] = []) => (await pg.query<Row>(text, params)).rows;
  const sql = Object.assign(
    (strings: TemplateStringsArray, ...values: unknown[]) =>
      query(strings.reduce((text, s, i) => text + "$" + i + s), values),
    { query },
  ) as Sql;
  return { pg, sql };
}

/** UTC date `offset` days from today, as YYYY-MM-DD (the format deals and the routes use). */
export const utcDay = (offset = 0) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

type PromptRow = { id: string; pack?: string; source?: "curated" | "generated"; answers?: { name: string; tier: string }[]; status?: string; template?: string; subject?: string };

export async function addPrompt(sql: Sql, p: PromptRow) {
  await sql.query(
    `insert into prompts (id, pack, source, template, subject, text, answers, status) values ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)`,
    [p.id, p.pack ?? "general", p.source ?? "generated", p.template ?? null, p.subject ?? null, `Prompt ${p.id}`, JSON.stringify(p.answers ?? [{ name: "Right Answer", tier: "common" }]), p.status ?? "queued"],
  );
}

/** A deal for `date` whose first prompt is `first`; the other six are filler prompts created here. */
export async function addDeal(sql: Sql, date: string, first: string, pack = "general") {
  const ids = [first];
  for (let i = 1; i < 7; i++) {
    const id = `filler-${pack}-${date}-${i}`;
    await addPrompt(sql, { id, pack });
    ids.push(id);
  }
  await sql.query(`insert into deals (pack, date, prompt_ids) values ($1, $2::date, $3::text[])`, [pack, date, ids]);
}
