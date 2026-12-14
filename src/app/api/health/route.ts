import { neon } from "@neondatabase/serverless";
import { PACKS } from "@/data/packs";
import { ROUNDS } from "@/lib/score";
import { HAS_CONTACT_EMAIL } from "@/lib/site";

// GET /api/health: 200 when every pack has enough live prompts to deal and a deal for today and
// tomorrow (UTC), and production has a contact address, 503 otherwise. The hourly health workflow
// calls it. Counts only, nothing private.
export async function GET() {
  const headers = { "Cache-Control": "no-store" };
  if (!process.env.DATABASE_URL) return Response.json({ ok: false, problems: ["no database configured"] }, { status: 503, headers });
  try {
    const sql = neon(process.env.DATABASE_URL);
    const rows = await sql`
      select k.pack,
        (select count(*) from prompts p where p.pack = k.pack and p.source = 'curated' and p.status = 'queued')::int as prompts,
        exists (select 1 from deals d where d.pack = k.pack and d.date = (now() at time zone 'utc')::date) as today,
        exists (select 1 from deals d where d.pack = k.pack and d.date = (now() at time zone 'utc')::date + 1) as tomorrow
      from unnest(${PACKS.map((p) => p.id)}::text[]) as k(pack)`;
    const problems: string[] = [];
    if (process.env.VERCEL_ENV === "production" && !HAS_CONTACT_EMAIL) problems.push("no contact email (NEXT_PUBLIC_CONTACT_EMAIL)");
    const packs = Object.fromEntries(
      PACKS.map(({ id }) => {
        const r = rows.find((x) => x.pack === id);
        const s = { prompts: r?.prompts ?? 0, today: !!r?.today, tomorrow: !!r?.tomorrow };
        if (s.prompts < ROUNDS) problems.push(`${id}: only ${s.prompts} live prompts`);
        if (!s.today) problems.push(`${id}: no deal today`);
        if (!s.tomorrow) problems.push(`${id}: no deal tomorrow`);
        return [id, s];
      }),
    );
    return Response.json({ ok: !problems.length, problems, packs }, { status: problems.length ? 503 : 200, headers });
  } catch {
    return Response.json({ ok: false, problems: ["database unreachable"] }, { status: 503, headers });
  }
}
