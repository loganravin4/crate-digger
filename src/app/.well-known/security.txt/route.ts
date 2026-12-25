import { connection } from "next/server";
import { CONTACT_EMAIL, HAS_CONTACT_EMAIL } from "@/lib/site";

export async function GET() {
  await connection();
  if (!HAS_CONTACT_EMAIL) return new Response(null, { status: 404 });
  // RFC 9116 wants an expiry under a year out; a rolling one can't go stale
  const expires = new Date(Date.now() + 180 * 86_400_000).toISOString();
  return new Response(`Contact: mailto:${CONTACT_EMAIL}\nExpires: ${expires}\nPreferred-Languages: en\n`, {
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "public, max-age=86400" },
  });
}
