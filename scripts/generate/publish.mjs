#!/usr/bin/env node
// Phase 3 publisher: uploads prompts to Neon and keeps 30 days of deals queued per pack.
//
//   node --env-file=.env.local scripts/generate/publish.mjs            publish and schedule
//   node --env-file=.env.local scripts/generate/publish.mjs --dry-run  print the plan, write nothing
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

const { values: opt } = parseArgs({
  options: { "dry-run": { type: "boolean" }, days: { type: "string", default: "30" }, "allow-unpolished": { type: "boolean" } },
});
const DRY = opt["dry-run"];
const DAYS = Number(opt.days);
const ROUNDS = 7;
const PACKS = ["general", "hiphop", "pop"];
const PER_TEMPLATE = 2; // a day never has more than two prompts of one generated shape

const root = path.resolve(import.meta.dirname, "../..");
const outDir = path.join(import.meta.dirname, "out");
if (!DRY && !process.env.DATABASE_URL) {
  console.error("Set DATABASE_URL in .env.local, or pass --dry-run.");
  process.exit(1);
}
const sql = process.env.DATABASE_URL ? neon(process.env.DATABASE_URL) : null;

const day = (offset, base = new Date()) => new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), base.getUTCDate() + offset)).toISOString().slice(0, 10);
const TODAY = day(0);
const LOCKED_THROUGH = day(1);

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
const clean = (a) => ({
  name: a.name,
  ...(a.aliases?.length ? { aliases: a.aliases } : {}),
  tier: a.tier,
  ...(a.quip ? { quip: a.quip } : {}),
  ...(a.tail ? { tail: true } : {}),
});
const row = (p, pack, source) => ({
  id: p.id,
  pack,
  source,
  template: p.template ?? null,
  subject: p.subject ?? null,
  text: p.text,
  rule: p.rule ?? null,
  answers: p.answers.map(clean),
});

const local = [];
const rejected = [];
for (const pack of PACKS) {
  const curated = JSON.parse(fs.readFileSync(path.join(root, "src/data/packs", `${pack}.json`), "utf8")).prompts;
  local.push(...curated.map((p) => row(p, pack, "curated")));
  // A prompt's polished version replaces its raw one, so a partial language pass still publishes everything.
  const read = (f) => (fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : []);
  const generated = new Map(read(path.join(outDir, `${pack}.json`)).map((p) => [p.id, p]));
  for (const p of read(path.join(outDir, `${pack}.polished.json`))) generated.set(p.id, p);
  // Generated prompts publish only once the language pass has checked them; the rest wait for a later run.
  local.push(...[...generated.values()].filter((p) => !p.fails?.length && (p.polished || opt["allow-unpolished"])).map((p) => row(p, pack, "generated")));
  rejected.push(...[...generated.values()].filter((p) => p.fails?.length).map((p) => ({ id: p.id, reason: p.fails.join("; ") })));
}

const deals = sql && !DRY ? await sql`select pack, to_char(date, 'YYYY-MM-DD') as date, prompt_ids from deals where date >= ${day(-365)}::date order by date` : [];
const locked = new Set(deals.filter((d) => d.date <= LOCKED_THROUGH).flatMap((d) => d.prompt_ids));
const upload = local.filter((p) => !locked.has(p.id));

if (sql && !DRY) {
  // One statement per batch: the rows go in as a JSON array and Postgres unpacks them.
  for (let i = 0; i < upload.length; i += 100) {
    await sql.query(
      `insert into prompts (id, pack, source, template, subject, text, rule, answers)
       select id, pack, source, template, subject, text, rule, answers
       from jsonb_to_recordset($1::jsonb) as r(id text, pack text, source text, template text, subject text, text text, rule text, answers jsonb)
       on conflict (id) do update set pack = excluded.pack, source = excluded.source, template = excluded.template,
         subject = excluded.subject, text = excluded.text, rule = excluded.rule, answers = excluded.answers`,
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
const remote = sql && !DRY ? await sql`select id, pack, template, subject, status from prompts` : [];
const pool = new Map();
for (const p of [...remote, ...local]) if (p.status !== "retired" && !pool.has(p.id)) pool.set(p.id, p);
for (const p of remote) if (p.status === "retired") pool.delete(p.id);

function hash(s) {
  let h = 2166136261;
  for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return h >>> 0;
}

const created = [];
for (const pack of PACKS) {
  const lastUsed = new Map();
  for (const d of deals) if (d.pack === pack) for (const id of d.prompt_ids) lastUsed.set(id, d.date);
  const have = new Set(deals.filter((d) => d.pack === pack).map((d) => d.date));
  const candidates = [...pool.values()].filter((p) => p.pack === pack);
  if (candidates.length < ROUNDS) {
    console.error(`  ${pack}: only ${candidates.length} prompts, skipping`);
    continue;
  }

  // Days after the lock: fill any without a deal. Least recently used first, never used before all.
  for (let i = 2; i <= DAYS; i++) {
    const date = day(i);
    if (have.has(date)) continue;
    const order = candidates
      .map((p) => ({ p, used: lastUsed.get(p.id) ?? "", tie: hash(`${p.id}:${date}`) }))
      .sort((a, b) => (a.used < b.used ? -1 : a.used > b.used ? 1 : a.tie - b.tie));
    const picked = [];
    const shapes = new Map();
    const subjects = new Set();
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
  const mine = created.filter((d) => d.pack === pack);
  console.error(`  ${pack}: ${mine.length} new days from ${candidates.length} prompts`);
}

if (DRY) {
  const plan = path.join(outDir, "publish-plan.json");
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(plan, JSON.stringify(created, null, 1) + "\n");
  console.error(`\nDry run: nothing written. Plan in ${path.relative(root, plan)}. Today is ${TODAY} (UTC); ${LOCKED_THROUGH} and earlier are locked.`);
} else {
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
