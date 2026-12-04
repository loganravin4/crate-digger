// The language pass's model call, behind one function so the provider can change.
//
//   CRATE_LLM=gemini (default)  needs GEMINI_API_KEY; model from GEMINI_MODEL, GEMINI_FALLBACK_MODEL when busy
//   CRATE_LLM=claude            needs ANTHROPIC_API_KEY (or `ant auth login`) and `npm i -D @anthropic-ai/sdk`
//   CRATE_LLM=mock              no network: a canned answer that exercises validation and merging

const PROVIDER = process.env.CRATE_LLM ?? "gemini";
const GEMINI_MODEL = process.env.GEMINI_MODEL ?? "gemini-3.8-flash";
const GEMINI_FALLBACK = process.env.GEMINI_FALLBACK_MODEL ?? "gemini-3.5-flash-lite";
const CLAUDE_MODEL = process.env.CLAUDE_MODEL ?? "claude-opus-5-5";
// Free tiers allow only a few requests a minute; space them out.
const GAP_MS = Number(process.env.CRATE_LLM_GAP_MS ?? (PROVIDER === "gemini" ? 7000 : 0));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let last = 0;
let fellBack = false;
let stuck = false;
const MAX_WAIT_S = 120;

/** The provider won't take more requests for now. Retrying the next prompt won't help. */
export class QuotaError extends Error {}

/** Whether the last call was answered by the fallback model. */
export const usedFallback = () => fellBack;

export const providerName = () => (PROVIDER === "gemini" ? `gemini (${GEMINI_MODEL})` : PROVIDER === "claude" ? `claude (${CLAUDE_MODEL})` : PROVIDER);

type Request = { system: string; user: string; schema: object; mock: () => unknown };

/** Sends one request and returns the parsed JSON object the model produced. The caller validates it. */
export async function complete({ system, user, schema, mock }: Request): Promise<unknown> {
  if (PROVIDER === "mock") return mock();
  const wait = last + GAP_MS - Date.now();
  if (wait > 0) await sleep(wait);
  last = Date.now();
  if (PROVIDER === "gemini") return gemini(system, user, schema);
  if (PROVIDER === "claude") return claude(system, user, schema);
  throw new Error(`Unknown CRATE_LLM "${PROVIDER}" (gemini, claude, or mock)`);
}

/** Pulls the generated text out of an Interactions response, whichever shape it arrives in. */
function textOf(data: Record<string, unknown>): string {
  if (typeof data.output_text === "string") return data.output_text;
  const found: string[] = [];
  const walk = (v: unknown): void => {
    if (!v || typeof v !== "object") return;
    if (Array.isArray(v)) return v.forEach(walk);
    const o = v as Record<string, unknown>;
    if (o.type === "text" && typeof o.text === "string") found.push(o.text);
    for (const k of ["outputs", "output", "content", "parts", "steps"]) walk(o[k]);
  };
  walk(data);
  if (!found.length) throw new Error(`No text in Gemini response: ${JSON.stringify(data).slice(0, 400)}`);
  return found.join("");
}

async function gemini(system: string, user: string, schema: object): Promise<unknown> {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new Error("GEMINI_API_KEY is not set");
  // Once the main model has been busy this run, go straight to the fallback rather than wait on it again.
  let model = stuck ? GEMINI_FALLBACK : GEMINI_MODEL;
  fellBack = stuck;
  for (let attempt = 0; attempt < 6; attempt++) {
    const res = await fetch("https://generativelanguage.googleapis.com/v1beta/interactions", {
      method: "POST",
      headers: { "x-goog-api-key": key, "Content-Type": "application/json", "Api-Revision": "2026-05-20" },
      body: JSON.stringify({
        model,
        system_instruction: system,
        input: user,
        response_format: { type: "text", mime_type: "application/json", schema },
      }),
      signal: AbortSignal.timeout(120000),
    });
    if (res.ok) return JSON.parse(textOf(await res.json()));
    const body = await res.text();
    if (res.status !== 429 && res.status < 500) throw new Error(`Gemini ${res.status}: ${body.slice(0, 400)}`);
    // A busy model ("high demand") can stay busy for hours: after two tries, use the lighter one.
    if (res.status === 503 && attempt >= 1 && GEMINI_FALLBACK && model !== GEMINI_FALLBACK) {
      model = GEMINI_FALLBACK;
      fellBack = true;
      stuck = true;
      process.stderr.write(` [${GEMINI_MODEL} busy, using ${model} for the rest of the run]`);
      continue;
    }
    const retry = Number(res.headers.get("retry-after")) || 30 * (attempt + 1);
    // A long wait means a used-up quota (often daily), not a blip: stop rather than sleep through the job.
    if (retry > MAX_WAIT_S) throw new QuotaError(`Gemini ${res.status}, asked to wait ${retry}s: ${body.slice(0, 200)}`);
    process.stderr.write(` [gemini ${res.status} ${retry}s]`);
    await sleep(retry * 1000);
  }
  throw new QuotaError("Gemini kept refusing");
}

// The SDK is optional (only for CRATE_LLM=claude), so this is the slice of it used here.
type ClaudeReply = { stop_reason: string; stop_details?: { explanation?: string }; content: { type: string; text?: string }[] };
type ClaudeClient = { beta: { messages: { create(params: object): Promise<ClaudeReply> } } };
let anthropic: ClaudeClient | undefined;
async function claude(system: string, user: string, schema: object): Promise<unknown> {
  if (!anthropic) {
    let Anthropic: new () => ClaudeClient;
    try {
      const sdk = "@anthropic-ai/sdk"; // a variable, so the type check doesn't need the package installed
      ({ default: Anthropic } = await import(sdk));
    } catch {
      throw new Error("CRATE_LLM=claude needs the SDK: npm i -D @anthropic-ai/sdk");
    }
    anthropic = new Anthropic();
  }
  const response = await anthropic.beta.messages.create({
    model: CLAUDE_MODEL,
    max_tokens: 16000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort: "medium", format: { type: "json_schema", schema } },
    system,
    messages: [{ role: "user", content: user }],
  });
  if (response.stop_reason === "refusal") throw new Error(`Claude declined: ${response.stop_details?.explanation ?? "no reason given"}`);
  if (response.stop_reason === "max_tokens") throw new Error("Claude ran out of output tokens");
  const text = response.content.filter((b) => b.type === "text").map((b) => b.text).join("");
  return JSON.parse(text);
}
