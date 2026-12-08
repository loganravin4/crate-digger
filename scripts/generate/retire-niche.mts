#!/usr/bin/env node
// Prints SQL that retires the niche prompts the old pipeline published. Connects to nothing:
// review the output, then run it against the database yourself.
//
//   node scripts/generate/retire-niche.mts > retire.sql
//
// Retires: the old numbered curated prompts (general-01 style), generated label, producer and city
// prompts, and generated "songs by" prompts for acts outside lib/artists.mts. The next publish
// pulls retired prompts out of every deal that hasn't locked and refills those days.
import { ACTS } from "./lib/artists.mts";

const quote = (s: string) => `'${s.replace(/'/g, "''")}'`;
const acts = ACTS.map((a) => quote(a.name)).join(", ");

console.log(`begin;

update prompts set status = 'retired', retired_at = now()
where status <> 'retired' and (
  (source = 'curated' and id ~ '^(general|hiphop|pop)-[0-9]+$')
  or (source = 'generated' and template in ('signed-to', 'produced-by', 'rappers-from'))
  or (source = 'generated' and template = 'songs-by' and subject not in (${acts}))
)
returning id, text;

commit;`);
