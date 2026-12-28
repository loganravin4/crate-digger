import { after, type NextRequest } from "next/server";
import { cleanGuess, judge, MAX_GUESS, UnknownPrompt } from "@/lib/judge";
import { perIp } from "@/lib/judge/limit";

// The browser stops waiting at about four and a half seconds; a slow model verdict finishes after the response
// (see judge), within this limit.
export const maxDuration = 30;

const NO_STORE = { "Cache-Control": "no-store" };

/** The client's address as the platform reports it (Vercel sets x-forwarded-for). */
function clientIp(req: NextRequest): string {
  return req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || req.headers.get("x-real-ip")?.trim() || "unknown";
}

// POST /api/judge { promptId, guess, exact? } -> { verdict: "correct" | "wrong" | "unsure" | "busy", answer?, reason? }
// `exact` after the player turned down a "Did you mean…?": no typo matching against the list.
// For guesses the in-browser list didn't match. The prompt is loaded here by id; nothing about it
// is taken from the client.
export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const promptId = typeof body?.promptId === "string" ? body.promptId : "";
  const raw = typeof body?.guess === "string" ? body.guess : "";
  if (!/^[a-z0-9-]{1,80}$/.test(promptId) || raw.length > MAX_GUESS || !cleanGuess(raw))
    return Response.json({ error: "bad request" }, { status: 400, headers: NO_STORE });
  if (!perIp.take(clientIp(req))) return Response.json({ verdict: "busy", error: "slow down" }, { status: 429, headers: { ...NO_STORE, "Retry-After": "10" } });

  try {
    return Response.json(await judge(promptId, raw, { defer: (task) => after(task), exact: body?.exact === true }), { headers: NO_STORE });
  } catch (err) {
    if (err instanceof UnknownPrompt) return Response.json({ error: "unknown prompt" }, { status: 404, headers: NO_STORE });
    return Response.json({ verdict: "busy" }, { headers: NO_STORE });
  }
}
