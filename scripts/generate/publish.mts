#!/usr/bin/env node
// Keeps 30 days of deals queued per pack, from the prompts deezer.mts writes to Neon.
//
//   node --env-file=.env.local scripts/generate/publish.mts            publish and schedule
//   node --env-file=.env.local scripts/generate/publish.mts --dry-run  print the plan, write nothing
//   node --env-file=.env.local scripts/generate/publish.mts --reschedule  redo every deal after tomorrow
//     (after the pool grows, so upcoming days spread over it instead of repeating the old few)
//
// Needs DATABASE_URL (Neon's connection string). Without it, --dry-run plans against an empty
// database. Every run applies db/schema.sql first; its statements are safe to repeat.
//
// Days up to tomorrow (UTC) are locked: their deals are never written, and deezer.mts never updates
// prompts in them, so everyone plays the same set. Until the first scheduled day arrives, the game
// falls back to its built-in daily pick.

import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { openDb } from "./lib/db.mts";
import { day, lockedThrough, schedule, shortestGap, type Deal, type Dealable } from "./lib/schedule.mts";
import { PACK_IDS } from "./lib/types.mts";

const { values: opt } = parseArgs({
  options: { "dry-run": { type: "boolean" }, days: { type: "string", default: "30" }, reschedule: { type: "boolean" } },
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
const sql = DRY ? null : await openDb();

const TODAY = day(0);
const LOCKED_THROUGH = lockedThrough();

if (sql && !DRY) {
  // Reported prompts come out of every deal that hasn't locked; the schedule below refills those days.
  const pulled = await sql`
    delete from deals
    where date > ${LOCKED_THROUGH}::date
      and prompt_ids && array(select id from prompts where status = 'retired')
    returning pack, to_char(date, 'YYYY-MM-DD') as date`;
  if (pulled.length) console.error(`Pulled ${pulled.length} upcoming deals that held a retired prompt.`);
  if (opt.reschedule) {
    const redone = await sql`delete from deals where date > ${LOCKED_THROUGH}::date returning 1`;
    console.error(`Rescheduling: cleared ${redone.length} deals after ${LOCKED_THROUGH}.`);
  }
  // Retention, as stated on /privacy: player guesses and reports are deleted after 12 months.
  // A retired prompt stays retired after its reports go.
  const purged = await sql`
    with g as (delete from guesses where day < (now() at time zone 'utc')::date - interval '12 months' returning 1),
         r as (delete from reports where created_at < now() - interval '12 months' returning 1)
    select (select count(*) from g)::int as guesses, (select count(*) from r)::int as reports`;
  if (purged[0].guesses || purged[0].reports) console.error(`Deleted ${purged[0].guesses} guesses and ${purged[0].reports} reports older than 12 months.`);
}

const deals = (sql && !DRY ? await sql`select pack, to_char(date, 'YYYY-MM-DD') as date, prompt_ids from deals where date >= ${day(-365)}::date order by date` : []) as Deal[];

// The queue to deal from: everything in the database that isn't retired.
const pool = (sql && !DRY ? await sql`select id, pack, template, subject from prompts where status <> 'retired'` : []) as Dealable[];

const created = schedule({ deals, pool, packs: PACKS, days: DAYS, log: (m) => console.error(m) });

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
// How soon a prompt comes back: the pool size sets it (about pool / 7 days).
for (const pack of PACKS) {
  const gap = shortestGap([...deals, ...created].filter((d) => d.date >= TODAY), pack);
  console.error(`  ${pack}: ${gap === null ? "no prompt repeats" : `shortest gap between repeats is ${gap} days`} in the scheduled deals`);
}
