-- Daily deals: every pack's seven prompts for a date. Applied by scripts/generate/publish.mjs on
-- every run, so each statement is safe to repeat.
--
-- Players never connect to the database. The site's /api/deal route reads one deal at a time and
-- only for dates that have started somewhere in the world, so future deals and the queue stay private.

create table if not exists prompts (
  id text primary key,
  pack text not null check (pack in ('general', 'hiphop', 'pop')),
  source text not null check (source in ('curated', 'generated')),
  template text,
  subject text,
  text text not null,
  rule text,
  -- The game's Answer[] as-is: matching runs in the browser, so a prompt ships in one row.
  answers jsonb not null check (jsonb_typeof(answers) = 'array'),
  status text not null default 'queued' check (status in ('queued', 'retired')),
  created_at timestamptz not null default now()
);

create table if not exists deals (
  pack text not null check (pack in ('general', 'hiphop', 'pop')),
  date date not null,
  prompt_ids text[] not null check (cardinality(prompt_ids) = 7),
  created_at timestamptz not null default now(),
  primary key (pack, date)
);

create index if not exists prompts_pack_status_idx on prompts (pack, status);

-- When a prompt was retired by player reports, so /api/report can cap automatic retirements per day.
alter table prompts add column if not exists retired_at timestamptz;

-- Generated prompts that failed a gate. The nightly generator skips these subjects.
create table if not exists rejects (
  id text primary key,
  reason text not null,
  created_at timestamptz not null default now()
);

-- "Report this prompt" from the results screen, one per device. Three retire the prompt,
-- and the next publish replaces it in any deal that hasn't locked yet.
create table if not exists reports (
  prompt_id text not null references prompts (id) on delete cascade,
  device text not null check (length(device) between 8 and 64),
  created_at timestamptz not null default now(),
  primary key (prompt_id, device)
);

-- One row per round played on the daily set: the answer the player landed (null for a pass or a
-- timeout) and the guesses that weren't in the list. Find rates re-tier answers; common misses
-- point at answers the list is missing. Keyed by device and day, so a replay can't count twice.
create table if not exists guesses (
  prompt_id text not null references prompts (id) on delete cascade,
  device text not null check (length(device) between 8 and 64),
  day date not null,
  matched text,
  misses text[] not null default '{}',
  created_at timestamptz not null default now(),
  primary key (prompt_id, device, day)
);

-- How /api/judge checks guesses outside the list (the game's Check, null for "open"). Read through
-- to_jsonb(p) so the site works before this column exists.
alter table prompts add column if not exists check_spec jsonb;

-- /api/judge verdicts for guesses outside a prompt's list, one per normalized guess. Correct rows
-- are answers the list is missing: harvest name and tier (source says who vouched) into the packs.
-- No foreign key: a verdict outlives a prompt that gets rebuilt under the same id.
create table if not exists verdicts (
  prompt_id text not null,
  guess text not null,
  verdict text not null check (verdict in ('correct', 'wrong')),
  name text,
  tier text,
  aliases text[] not null default '{}',
  reason text,
  source text not null check (source in ('list', 'catalog', 'llm')),
  example text,
  hits int not null default 1,
  created_at timestamptz not null default now(),
  primary key (prompt_id, guess)
);

create index if not exists verdicts_correct_idx on verdicts (prompt_id) where verdict = 'correct';

-- A curated prompt's long tail: correct answers past its list, all White Label. Served by /api/tail
-- when a round starts, so the page doesn't carry them.
alter table prompts add column if not exists tail jsonb;

-- Hand fixes for where the data misleads, applied by scripts/generate/deezer.mts on every rebuild:
-- a tier, aliases players type, an answer the sources miss, or one they wrongly include. A fix for
-- prompt '*' adds its aliases wherever that answer appears. Add them with scripts/generate/fix.mts.
create table if not exists answer_fixes (
  prompt_id text not null default '*',
  answer text not null,
  tier text check (tier in ('radio-edit', 'staff-pick', 'album-track', 'b-side', 'white-label', 'holy-grail')),
  aliases text[] not null default '{}',
  remove boolean not null default false,
  note text,
  created_at timestamptz not null default now(),
  primary key (prompt_id, answer)
);
