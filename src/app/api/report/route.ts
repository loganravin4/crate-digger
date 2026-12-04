import { neon } from "@neondatabase/serverless";
import { type NextRequest } from "next/server";

/** Reports from this many devices retire a prompt; the next publish swaps it out of upcoming deals. */
const PULL_AT = 3;
/** Curated prompts are never retired automatically. Device ids are free to forge, so automatic retirement stops after this many in a day; later reports still count for review. */
const MAX_PULLS_PER_DAY = 5;

// POST /api/report { promptId, device }. Only prompts that have been dealt can be reported,
// and each device counts once per prompt.
export async function POST(req: NextRequest) {
  if (!process.env.DATABASE_URL) return Response.json({ ok: false }, { status: 503 });
  const body = (await req.json().catch(() => null)) as { promptId?: unknown; device?: unknown } | null;
  const promptId = typeof body?.promptId === "string" ? body.promptId : "";
  const device = typeof body?.device === "string" ? body.device : "";
  if (!/^[a-z0-9-]{1,80}$/.test(promptId) || !/^[A-Za-z0-9-]{8,64}$/.test(device)) return Response.json({ ok: false }, { status: 400 });

  const sql = neon(process.env.DATABASE_URL);
  const [found] = await sql`
    with dealt as (
      select p.id from prompts p
      where p.id = ${promptId}
        and exists (select 1 from deals d where p.id = any (d.prompt_ids) and d.date <= (now() at time zone 'utc')::date + 1)
    ), added as (
      insert into reports (prompt_id, device) select id, ${device} from dealt
      on conflict do nothing returning prompt_id
    )
    select count(*)::int as n from dealt`;
  if (!found?.n) return Response.json({ ok: false }, { status: 404 });

  await sql`
    update prompts set status = 'retired', retired_at = now()
    where id = ${promptId} and status <> 'retired' and source <> 'curated'
      and (select count(*) from reports where prompt_id = ${promptId}) >= ${PULL_AT}
      and (select count(*) from prompts where retired_at > now() - interval '1 day') < ${MAX_PULLS_PER_DAY}`;
  return Response.json({ ok: true });
}
