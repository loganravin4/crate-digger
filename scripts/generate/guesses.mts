#!/usr/bin/env node
// What players typed, from the guesses table, as out/guesses.md:
//   node --env-file=.env.local scripts/generate/guesses.mts [--days 30] [--min 2]
// .env.local is the dev database; real players' guesses are in production's (README).
//
// Per prompt: rounds played, how many passed or timed out, the answers found most, and the misses
// typed by at least --min devices. A common miss is usually a correct answer the list lacks (or an
// alias it should accept). Nothing is changed in the database.
// Prompts players reported in the same days go to out/reports.md, for the nightly summary.

import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { neon } from "@neondatabase/serverless";

const { values: opt } = parseArgs({ options: { days: { type: "string", default: "30" }, min: { type: "string", default: "2" } } });
if (!process.env.DATABASE_URL) {
  console.error("Set DATABASE_URL in .env.local.");
  process.exit(1);
}
const sql = neon(process.env.DATABASE_URL);
const days = Number(opt.days);
const min = Number(opt.min);

const prompts = await sql`
  select g.prompt_id as id, p.pack, p.text, count(*)::int as rounds, count(*) filter (where g.matched is null)::int as empty
  from guesses g join prompts p on p.id = g.prompt_id
  where g.day > (now() at time zone 'utc')::date - ${days}::int
  group by g.prompt_id, p.pack, p.text
  order by rounds desc`;
const found = await sql`
  select prompt_id as id, matched as name, count(*)::int as n
  from guesses where matched is not null and day > (now() at time zone 'utc')::date - ${days}::int
  group by prompt_id, matched order by n desc`;
const missed = await sql`
  select prompt_id as id, miss, count(distinct device)::int as n
  from guesses, unnest(misses) as miss
  where day > (now() at time zone 'utc')::date - ${days}::int
  group by prompt_id, miss having count(distinct device) >= ${min}::int
  order by n desc`;
const reported = await sql`
  select r.prompt_id as id, p.text, p.status, count(*)::int as n
  from reports r join prompts p on p.id = r.prompt_id
  where r.created_at > now() - ${days}::int * interval '1 day'
  group by r.prompt_id, p.text, p.status order by n desc, r.prompt_id`;

type Row = Record<string, string | number>; // query rows, shaped by the SQL above
const foundBy = Map.groupBy(found as Row[], (r) => r.id);
const missedBy = Map.groupBy(missed as Row[], (r) => r.id);

const lines = [`# Guesses, last ${days} days`, "", `${prompts.length} prompts played, ${prompts.reduce((s, p) => s + p.rounds, 0)} rounds.`, ""];
for (const p of prompts) {
  lines.push(`## ${p.text} (${p.pack})`, "", `${p.rounds} rounds, ${p.empty} passed or timed out. \`${p.id}\``, "");
  const top = (foundBy.get(p.id) ?? []).slice(0, 8);
  if (top.length) lines.push(`Found: ${top.map((a) => `${a.name} ${a.n}`).join(", ")}`, "");
  const miss = missedBy.get(p.id) ?? [];
  if (miss.length) lines.push(`Missed by ${min}+ devices: ${miss.map((m) => `"${m.miss}" ${m.n}`).join(", ")}`, "");
}
const out = path.join(import.meta.dirname, "out", "guesses.md");
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, lines.join("\n"));
const reports = (reported as Row[]).map((r) => `- ${r.text}: ${r.n} (\`${r.id}\`${r.status === "retired" ? ", retired" : ""})`);
fs.writeFileSync(path.join(path.dirname(out), "reports.md"), [`## Reported prompts, last ${days} days`, "", ...(reports.length ? reports : ["None"]), ""].join("\n"));
console.error(`${prompts.length} prompts, ${missed.length} common misses, ${reported.length} reported. Wrote ${path.relative(process.cwd(), out)}.`);
