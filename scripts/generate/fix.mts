#!/usr/bin/env node
// Adds or changes a hand fix in the answer_fixes table; the next rebuild (deezer.mts) applies it.
// .env.local is the dev database; a fix for the live game needs production's (README).
//
//   node --env-file=.env.local scripts/generate/fix.mts pop-c-albums-lady-gaga "Harlequin" --tier holy-grail --note "plays filed under the reissue"
//   node --env-file=.env.local scripts/generate/fix.mts "*" "Mr. Brightside" --alias "Mister Brightside"
//   node --env-file=.env.local scripts/generate/fix.mts general-c-members-paramore "Josh Freese" --remove
//   node --env-file=.env.local scripts/generate/fix.mts --list
//   node --env-file=.env.local scripts/generate/fix.mts --drop pop-c-albums-lady-gaga "Harlequin"

import { parseArgs } from "node:util";
import { isTier } from "../../src/lib/tiers.ts";
import { openDb } from "./lib/db.mts";

const { values: opt, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    tier: { type: "string" },
    alias: { type: "string", multiple: true },
    remove: { type: "boolean" },
    note: { type: "string" },
    list: { type: "boolean" },
    drop: { type: "boolean" },
  },
});

const sql = await openDb();
if (!sql) {
  console.error("Set DATABASE_URL in .env.local.");
  process.exit(1);
}

if (opt.list) {
  const rows = await sql`select prompt_id, answer, tier, aliases, remove, note from answer_fixes order by prompt_id, answer`;
  for (const r of rows)
    console.log(`${r.prompt_id}  ${r.answer}${r.remove ? "  remove" : ""}${r.tier ? `  ${r.tier}` : ""}${r.aliases.length ? `  aka ${r.aliases.join(", ")}` : ""}${r.note ? `  (${r.note})` : ""}`);
  process.exit(0);
}

const [promptId, answer] = positionals;
if (!promptId || !answer) {
  console.error('Usage: fix.mts <prompt id or "*"> <answer> [--tier t] [--alias a ...] [--remove] [--note n] | --list | --drop <id> <answer>');
  process.exit(1);
}
if (opt.drop) {
  const gone = await sql`delete from answer_fixes where prompt_id = ${promptId} and answer = ${answer} returning 1`;
  console.log(gone.length ? "Dropped." : "No such fix.");
  process.exit(0);
}
if (opt.tier && !isTier(opt.tier)) {
  console.error(`Unknown tier "${opt.tier}".`);
  process.exit(1);
}
if (promptId === "*" && (opt.tier || opt.remove)) {
  console.error('A fix for every prompt ("*") can only add aliases.');
  process.exit(1);
}
if (promptId !== "*" && !(await sql`select 1 from prompts where id = ${promptId}`).length) console.error(`Note: no prompt ${promptId} yet.`);
await sql`
  insert into answer_fixes (prompt_id, answer, tier, aliases, remove, note)
  values (${promptId}, ${answer}, ${opt.tier ?? null}, ${opt.alias ?? []}, ${!!opt.remove}, ${opt.note ?? null})
  on conflict (prompt_id, answer) do update set tier = excluded.tier, aliases = excluded.aliases, remove = excluded.remove, note = excluded.note`;
console.log("Saved. The next rebuild applies it.");
