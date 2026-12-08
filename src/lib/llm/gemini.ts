// Gemini through the Interactions API. GEMINI_MODEL first, GEMINI_FALLBACK_MODEL when it's busy.
// Grounding adds the Google Search tool; Gemini 3 and later can combine it with a JSON schema.

import { LlmError, parseJson, post, QuotaError, type Provider, type Request } from "./types.ts";

const URL = "https://generativelanguage.googleapis.com/v1beta/interactions";
const REVISION = "2026-05-20";
const MAX_WAIT_S = 120;

const model = () => process.env.GEMINI_MODEL || "gemini-3.8-flash";
const fallback = () => process.env.GEMINI_FALLBACK_MODEL || "gemini-3.5-flash-lite";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Once the main model has been busy in a patient run, go straight to the fallback rather than wait on it again.
let stuck = false;
// Quick requests skip a rate-limited main model for a minute and go straight to the fallback.
let mainCoolUntil = 0;

/** The model's answer text, skipping search and thought steps, whichever response shape arrives. */
export function textOf(data: Record<string, unknown>): string {
  if (typeof data.output_text === "string") return data.output_text;
  const found: string[] = [];
  const skip = new Set(["thought", "google_search_call", "google_search_result", "user_input", "function_call", "function_result"]);
  const walk = (v: unknown): void => {
    if (!v || typeof v !== "object") return;
    if (Array.isArray(v)) return v.forEach(walk);
    const o = v as Record<string, unknown>;
    if (typeof o.type === "string" && skip.has(o.type)) return;
    if (o.type === "text" && typeof o.text === "string") found.push(o.text);
    for (const k of ["steps", "outputs", "output", "content", "parts"]) walk(o[k]);
  };
  walk(data);
  if (!found.length) throw new LlmError(`No text in Gemini response: ${JSON.stringify(data).slice(0, 300)}`);
  return found.join("");
}

async function once(req: Request, name: string, key: string): Promise<unknown> {
  const body: Record<string, unknown> = {
    model: name,
    system_instruction: req.system,
    input: req.user,
    response_format: { type: "text", mime_type: "application/json", schema: req.schema },
  };
  if (req.grounded) body.tools = [{ type: "google_search" }];
  // Quick calls (the judge) don't need long reasoning; the generator keeps the model's default.
  if (!req.patient) body.generation_config = { thinking_level: "low" };
  const { data } = await post(URL, { "x-goog-api-key": key, "Api-Revision": REVISION }, body, req.timeoutMs ?? 120_000, `Gemini ${name}`);
  return parseJson(textOf(data));
}

export const resetGemini = () => {
  stuck = false;
  mainCoolUntil = 0;
};

export const gemini: Provider = {
  name: "gemini",
  grounding: true,
  configured: () => !!process.env.GEMINI_API_KEY,
  async call(req) {
    const key = process.env.GEMINI_API_KEY ?? "";
    if (!req.patient) {
      const deadline = Date.now() + (req.timeoutMs ?? 30_000);
      const skipMain = mainCoolUntil > Date.now() && !!fallback();
      try {
        if (skipMain) throw new LlmError("main model cooling down", 429);
        return { data: await once(req, model(), key), model: model() };
      } catch (err) {
        if (err instanceof LlmError && err.status === 429 && !skipMain) mainCoolUntil = Date.now() + 60_000;
        const left = deadline - Date.now();
        if (!(err instanceof LlmError) || !err.retryable || !fallback() || fallback() === model() || left < 500) throw err;
        return { data: await once({ ...req, timeoutMs: left }, fallback(), key), model: fallback() };
      }
    }
    let name = stuck ? fallback() : model();
    for (let attempt = 0; attempt < 6; attempt++) {
      try {
        return { data: await once(req, name, key), model: name };
      } catch (err) {
        if (!(err instanceof LlmError) || !err.retryable || err.status === 0) throw err;
        // A busy model ("high demand") can stay busy for hours: after two tries, use the lighter one.
        if (err.status === 503 && attempt >= 1 && fallback() && name !== fallback()) {
          name = fallback();
          stuck = true;
          process.stderr.write(` [${model()} busy, using ${name} for the rest of the run]`);
          continue;
        }
        const retry = err.retryAfter || 30 * (attempt + 1);
        // A long wait means a used-up quota (often daily), not a blip: stop rather than sleep through the job.
        if (retry > MAX_WAIT_S) throw new QuotaError(`Gemini ${err.status}, asked to wait ${retry}s`);
        process.stderr.write(` [gemini ${err.status} ${retry}s]`);
        await sleep(retry * 1000);
      }
    }
    throw new QuotaError("Gemini kept refusing");
  },
};
