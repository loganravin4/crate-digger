#!/usr/bin/env node
// Adds answers the judge confirmed to their prompts' lists (lib/harvest.mts), every night:
//   node --env-file=.env.local scripts/generate/harvest.mts [--dry-run]
//
// A Deezer-backed verdict joins after one ask, a model's after two. Prompts in deals up to tomorrow
// are left alone. Rerunning is safe: answers already on a list are skipped, so a weekly Deezer
// rebuild that drops them gets them back the same night. Writes out/harvest.md for the run summary.

import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import type { Check, Prompt } from "../../src/data/types.ts";
import { normalize } from "../../src/lib/match.ts";
import { locked, openDb } from "./lib/db.mts";
import { harvest, type Verdict } from "./lib/harvest.mts";
import { problems } from "./lib/validate.mts";

const { values: opt } = parseArgs({ options: { "dry-run": { type: "boolean" } } });
const sql = await openDb();
if (!sql) {
  console.error("Set DATABASE_URL in .env.local.");
  process.exit(1);
}

const rows = await sql`
  select p.id, p.text, p.rule, p.answers, p.check_spec, p.tail,
    jsonb_agg(jsonb_build_object('name', v.name, 'tier', v.tier, 'aliases', v.aliases, 'source', v.source, 'hits', v.hits)) as verdicts
  from verdicts v join prompts p on p.id = v.prompt_id
  where v.verdict = 'correct' and v.name is not null and p.status = 'queued'
  group by p.id`;
const hold = await locked(sql);

const lines: string[] = [];
let total = 0;
for (const r of rows) {
  if (hold.has(r.id)) continue;
  const prompt: Prompt = { id: r.id, text: r.text, ...(r.rule ? { rule: r.rule } : {}), ...(r.check_spec ? { check: r.check_spec as Check } : {}), answers: r.answers };
  const { prompt: next, added } = harvest(prompt, r.verdicts as Verdict[]);
  if (!added.length) continue;
  const issues = problems(next);
  if (issues.length) {
    lines.push(`- ${r.id}: skipped, ${issues.join("; ")}`);
    continue;
  }
  // A harvested answer leaves the tail, where it would score White Label whatever its tier.
  const gone = new Set(added.map((a) => normalize(a.name)));
  const tail = Array.isArray(r.tail) ? (r.tail as string[]).filter((n) => !gone.has(normalize(n))) : null;
  if (!opt["dry-run"]) await sql`update prompts set answers = ${JSON.stringify(next.answers)}::jsonb, tail = ${tail === null ? null : JSON.stringify(tail)}::jsonb where id = ${r.id}`;
  total += added.length;
  lines.push(`- ${r.id}: ${added.map((a) => `${a.name} (${a.tier})`).join(", ")}`);
}

const report = `## Harvested answers\n\n${total} added${opt["dry-run"] ? " (dry run, nothing written)" : ""}.\n\n${lines.join("\n")}\n`;
const outDir = path.join(import.meta.dirname, "out");
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, "harvest.md"), report);
console.error(report);
