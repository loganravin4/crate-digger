import { publicTail } from "@/lib/store";

// A prompt's long tail: GET /api/tail/pop-c-songs-taylor-swift. Fetched once a round starts, so the
// curated list loads with the page and the tail only when it's needed.
export async function GET(_req: Request, ctx: RouteContext<"/api/tail/[id]">) {
  const { id } = await ctx.params;
  const tail = /^[a-z0-9-]{1,80}$/.test(id) ? await publicTail(id).catch(() => null) : null;
  if (!tail) return Response.json([], { status: 404, headers: { "Cache-Control": "public, max-age=60" } });
  return Response.json(tail, { headers: { "Cache-Control": "public, max-age=3600, s-maxage=86400" } });
}
