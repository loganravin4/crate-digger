#!/usr/bin/env node
// Phase 3 publisher: uploads prompts to Neon and keeps 30 days of deals queued per pack.
//
//   node --env-file=.env.local scripts/generate/publish.mts            publish and schedule
//   node --env-file=.env.local scripts/generate/publish.mts --dry-run  print the plan, write nothing
//
// Needs DATABASE_URL (Neon's connection string). Without it, --dry-run plans against an empty
// database. Every run applies db/schema.sql first; its statements are safe to repeat.
//
// Prompts: the curated packs plus every generated prompt that passed its gates (the polished
// version when the language pass has run). Days up to tomorrow (UTC) are locked: their deals are
// never written, and prompts in them are never updated, so everyone plays the same set. Until the
// first scheduled day arrives, the game falls back to its built-in daily pick.

import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { neon } from "@neondatabase/serverless";
import { day, lockedIds, lockedThrough, schedule, type Deal, type Dealable } from "./lib/schedule.mts";
import { PACK_IDS, type Check, type GenAnswer, type GenPrompt, type Pack } from "./lib/types.mts";

const { values: opt } = parseArgs({
  options: { "dry-run": { type: "boolean" }, days: { type: "string", default: "30" }, "allow-unpolished": { type: "boolean" } },
});
const DRY = opt["dry-run"];
const DAYS = Number(opt.days);
const PACKS = PACK_IDS;

const root = path.resolve(import.meta.dirname, "../..");
const outDir = path.join(import.meta.dirname, "out");
if (!DRY && !process.env.DATABASE_URL) {
  console.error("Set DATABASE_URL in .env.local, or pass --dry-run.");
  process.exit(1);
}
const sql = process.env.DATABASE_URL ? neon(process.env.DATABASE_URL) : null;

const TODAY = day(0);
const LOCKED_THROUGH = lockedThrough();

if (sql && !DRY) {
  // The HTTP driver sends one statement per query.
  const schema = fs.readFileSync(path.join(root, "db/schema.sql"), "utf8").replace(/--.*$/gm, "");
  for (const stmt of schema.split(";").map((s) => s.trim()).filter(Boolean)) await sql.query(stmt);
  // Reported prompts come out of every deal that hasn't locked; the schedule below refills those days.
  const pulled = await sql`
    delete from deals
    where date > ${LOCKED_THROUGH}::date
      and prompt_ids && array(select id from prompts where status = 'retired')
    returning pack, to_char(date, 'YYYY-MM-DD') as date`;
  if (pulled.length) console.error(`Pulled ${pulled.length} upcoming deals that held a retired prompt.`);
  // Retention, as stated on /privacy: player guesses and reports are deleted after 12 months.
  // A retired prompt stays retired after its reports go.
  const purged = await sql`
    with g as (delete from guesses where day < (now() at time zone 'utc')::date - interval '12 months' returning 1),
         r as (delete from reports where created_at < now() - interval '12 months' returning 1)
    select (select count(*) from g)::int as guesses, (select count(*) from r)::int as reports`;
  if (purged[0].guesses || purged[0].reports) console.error(`Deleted ${purged[0].guesses} guesses and ${purged[0].reports} reports older than 12 months.`);
}

// The game's Answer shape only; review fields (views, misfit) stay local.
type Answer = Pick<GenAnswer, "name" | "aliases" | "tier" | "quip" | "tail">;
/** A curated prompt as stored in src/data/packs/<pack>.json. */
type CuratedPrompt = { id: string; text: string; rule?: string; check?: Check; answers: Answer[]; template?: undefined; subject?: undefined };

const clean = (a: Answer) => ({
  name: a.name,
  ...(a.aliases?.length ? { aliases: a.aliases } : {}),
  tier: a.tier,
  ...(a.quip ? { quip: a.quip } : {}),
  ...(a.tail ? { tail: true } : {}),
});
const row = (p: CuratedPrompt | GenPrompt, pack: Pack, source: "curated" | "generated") => ({
  id: p.id,
  pack,
  source,
  template: p.template ?? null,
  subject: p.subject ?? null,
  text: p.text,
  rule: p.rule ?? null,
  answers: p.answers.map(clean),
  // How /api/judge checks a guess off the list; missing means "open".
  check_spec: p.check ?? null,
});

const local: (ReturnType<typeof row> & { status?: string })[] = [];
const rejected: { id: string; reason: string }[] = [];
for (const pack of PACKS) {
  const curated = JSON.parse(fs.readFileSync(path.join(root, "src/data/packs", `${pack}.json`), "utf8")).prompts as CuratedPrompt[];
  local.push(...curated.map((p) => row(p, pack, "curated")));
  // A prompt's polished version replaces its raw one, so a partial language pass still publishes everything.
  const read = (f: string): GenPrompt[] => (fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : []);
  const generated = new Map(read(path.join(outDir, `${pack}.json`)).map((p) => [p.id, p]));
  for (const p of read(path.join(outDir, `${pack}.polished.json`))) generated.set(p.id, p);
  // Generated prompts publish only once the language pass has checked them; the rest wait for a later run.
  local.push(...[...generated.values()].filter((p) => !p.fails?.length && (p.polished || opt["allow-unpolished"])).map((p) => row(p, pack, "generated")));
  rejected.push(...[...generated.values()].filter((p) => p.fails?.length).map((p) => ({ id: p.id, reason: p.fails.join("; ") })));
}

const deals = (sql && !DRY ? await sql`select pack, to_char(date, 'YYYY-MM-DD') as date, prompt_ids from deals where date >= ${day(-365)}::date order by date` : []) as Deal[];
const locked = lockedIds(deals);
const upload = local.filter((p) => !locked.has(p.id));

if (sql && !DRY) {
  // One statement per batch: the rows go in as a JSON array and Postgres unpacks them.
  for (let i = 0; i < upload.length; i += 100) {
    await sql.query(
      `insert into prompts (id, pack, source, template, subject, text, rule, answers, check_spec)
       select id, pack, source, template, subject, text, rule, answers, check_spec
       from jsonb_to_recordset($1::jsonb) as r(id text, pack text, source text, template text, subject text, text text, rule text, answers jsonb, check_spec jsonb)
       on conflict (id) do update set pack = excluded.pack, source = excluded.source, template = excluded.template,
         subject = excluded.subject, text = excluded.text, rule = excluded.rule, answers = excluded.answers, check_spec = excluded.check_spec,
         -- Curated rows come only from the current packs: one that's back in a pack is live again.
         status = case when excluded.source = 'curated' then 'queued' else prompts.status end,
         retired_at = case when excluded.source = 'curated' then null else prompts.retired_at end`,
      [JSON.stringify(upload.slice(i, i + 100))],
    );
  }
}
if (sql && !DRY && rejected.length) {
  // A prompt that passes later (say, after a fix to a template) can still publish: rejects only steer the generator.
  await sql.query(
    `insert into rejects (id, reason) select id, reason from jsonb_to_recordset($1::jsonb) as r(id text, reason text)
     where not exists (select 1 from prompts p where p.id = r.id)
     on conflict (id) do update set reason = excluded.reason`,
    [JSON.stringify(rejected)],
  );
}
console.error(`Prompts: ${local.length} local, ${upload.length} ${DRY ? "would be uploaded" : "uploaded"} (${local.length - upload.length} locked in live deals), ${rejected.length} rejected.`);

// The queue to deal from: everything in the database that isn't retired, plus this run's uploads.
const remote = (sql && !DRY ? await sql`select id, pack, template, subject, status from prompts` : []) as (Dealable & { status: string })[];
const pool = new Map<string, Dealable>();
for (const p of [...remote, ...local]) if (p.status !== "retired" && !pool.has(p.id)) pool.set(p.id, p);
for (const p of remote) if (p.status === "retired") pool.delete(p.id);

const created = schedule({ deals, pool: [...pool.values()], packs: PACKS, days: DAYS, log: (m) => console.error(m) });

if (DRY) {
  const plan = path.join(outDir, "publish-plan.json");
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(plan, JSON.stringify(created, null, 1) + "\n");
  console.error(`\nDry run: nothing written. Plan in ${path.relative(root, plan)}. Today is ${TODAY} (UTC); ${LOCKED_THROUGH} and earlier are locked.`);
} else if (sql) {
  if (created.length) {
    await sql.query(
      `insert into deals (pack, date, prompt_ids)
       select pack, date, prompt_ids from jsonb_to_recordset($1::jsonb) as r(pack text, date date, prompt_ids text[])
       on conflict (pack, date) do nothing`,
      [JSON.stringify(created)],
    );
  }
  console.error(`\nDone. ${created.length} deals scheduled after ${LOCKED_THROUGH}.`);
}
