import { neon } from "@neondatabase/serverless";
import { type NextRequest } from "next/server";

const MAX_MISSES = 15;
const MAX_LENGTH = 60;

/** Lowercase, single-spaced and capped, so the same guess from different players lines up. */
const norm = (s: string) => s.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim().slice(0, MAX_LENGTH);

const shift = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

// POST /api/guess { promptId, device, day, matched, misses }, once per round of a daily set.
// The landed answer must be one of the prompt's, and the day the player's local date (so within a
// day of UTC). Each device logs a prompt once per day; later sends are ignored.
export async function POST(req: NextRequest) {
  if (!process.env.DATABASE_URL) return Response.json({ ok: false }, { status: 503 });
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const promptId = typeof body?.promptId === "string" ? body.promptId : "";
  const device = typeof body?.device === "string" ? body.device : "";
  const day = typeof body?.day === "string" ? body.day : "";
  const matched = typeof body?.matched === "string" ? body.matched : null;
  const raw = Array.isArray(body?.misses) ? body.misses : [];
  if (
    !/^[a-z0-9-]{1,80}$/.test(promptId) ||
    !/^[A-Za-z0-9-]{8,64}$/.test(device) ||
    !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
    day < shift(-1) ||
    day > shift(1) ||
    (matched !== null && matched.length > 200) ||
    raw.length > MAX_MISSES ||
    !raw.every((m) => typeof m === "string")
  )
    return Response.json({ ok: false }, { status: 400 });
  const misses = [...new Set((raw as string[]).map(norm).filter(Boolean))];

  const sql = neon(process.env.DATABASE_URL);
  const [row] = await sql`
    with prompt as (
      select p.id from prompts p
      where p.id = ${promptId}
        -- Only prompts whose answers are already public (curated, or dealt up to tomorrow), so this
        -- can't be used to test answers against queued prompts.
        and (p.source = 'curated' or exists (select 1 from deals d where p.id = any (d.prompt_ids) and d.date <= (now() at time zone 'utc')::date + 1))
        -- A landed answer is on the list, in its long tail, or one /api/judge accepted for this prompt.
        and (${matched}::text is null or p.answers @> jsonb_build_array(jsonb_build_object('name', ${matched}::text))
          or p.tail @> to_jsonb(${matched}::text)
          or exists (select 1 from verdicts v where v.prompt_id = p.id and v.verdict = 'correct' and v.name = ${matched}::text))
    ), added as (
      insert into guesses (prompt_id, device, day, matched, misses)
      select id, ${device}, ${day}::date, ${matched}, ${misses}::text[] from prompt
      on conflict do nothing
    )
    select count(*)::int as n from prompt`;
  if (!row?.n) return Response.json({ ok: false }, { status: 404 });
  return Response.json({ ok: true });
}
