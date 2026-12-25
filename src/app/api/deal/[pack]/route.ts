import { neon } from "@neondatabase/serverless";
import { type NextRequest } from "next/server";
import { PACKS } from "@/data/packs";
import { oneStaffPick } from "@/lib/tiers";

// One pack's set for one date: GET /api/deal/pop?date=2026-12-04. A 404 tells the game to use its
// built-in pick. Only dates that have started somewhere in the world (UTC date + 1) are served, so
// nobody can read ahead.
export async function GET(req: NextRequest, ctx: RouteContext<"/api/deal/[pack]">) {
  const { pack } = await ctx.params;
  const date = req.nextUrl.searchParams.get("date") ?? "";
  if (!process.env.DATABASE_URL || !PACKS.some((p) => p.id === pack) || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return notFound();

  const sql = neon(process.env.DATABASE_URL);
  const rows = await sql`
    select p.id, p.text, p.rule, p.answers
    from deals d
    cross join lateral unnest(d.prompt_ids) with ordinality as u(id, n)
    join prompts p on p.id = u.id
    where d.pack = ${pack} and d.date = ${date}::date and d.date <= (now() at time zone 'utc')::date + 1
    order by u.n`;
  if (!rows.length) return notFound();

  const prompts = rows.map((r) => ({ id: r.id, text: r.text, ...(r.rule ? { rule: r.rule } : {}), answers: oneStaffPick(r.answers) }));
  // A deal never changes once it's served, so browsers and the CDN can keep it for the day.
  return Response.json(prompts, { headers: { "Cache-Control": "public, max-age=3600, s-maxage=86400" } });
}

// Short-lived, so a deal published a moment later is picked up.
const notFound = () => Response.json(null, { status: 404, headers: { "Cache-Control": "public, max-age=60" } });
