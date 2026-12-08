// The language pass's model call, a thin wrapper over the site's provider router (src/lib/llm).
//
//   CRATE_LLM=router (default)  providers in LLM_PROVIDERS order (gemini, openrouter, workers-ai), each skipped
//                               without its keys; see src/lib/llm/index.ts for the variables
//   CRATE_LLM=gemini|openrouter|workers-ai   pin one provider
//   CRATE_LLM=claude            needs ANTHROPIC_API_KEY (or `ant auth login`) and `npm i -D @anthropic-ai/sdk`
//   CRATE_LLM=mock              no network: a canned answer that exercises validation and merging

import { completeWith, providers, QuotaError } from "../../../src/lib/llm/index.ts";

export { QuotaError };

const PROVIDER = process.env.CRATE_LLM ?? "router";
const CLAUDE_MODEL = process.env.CLAUDE_MODEL ?? "claude-opus-5-5";
const ROUTED = PROVIDER === "router" || PROVIDER === "gemini" || PROVIDER === "openrouter" || PROVIDER === "workers-ai";
// Free tiers allow only a few requests a minute; space them out.
const firstIsGemini = () => (PROVIDER === "router" ? providers()[0]?.name === "gemini" : PROVIDER === "gemini");
const GAP_MS = Number(process.env.CRATE_LLM_GAP_MS ?? (ROUTED && firstIsGemini() ? 7000 : 0));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let last = 0;
let fellBack = false;
let lastModel = "";

/** Whether the last call was answered by a fallback model or a later provider. */
export const usedFallback = () => fellBack;

export const providerName = () => {
  if (PROVIDER === "claude") return `claude (${CLAUDE_MODEL})`;
  if (!ROUTED) return PROVIDER;
  const chain = providers(PROVIDER === "router" ? undefined : PROVIDER).map((p) => p.name).join(" > ") || "none configured";
  return lastModel ? `${chain} (last: ${lastModel})` : chain;
};

type Request = { system: string; user: string; schema: object; mock: () => unknown };

/** Sends one request and returns the parsed JSON object the model produced. The caller validates it. */
export async function complete({ system, user, schema, mock }: Request): Promise<unknown> {
  if (PROVIDER === "mock") return mock();
  const wait = last + GAP_MS - Date.now();
  if (wait > 0) await sleep(wait);
  last = Date.now();
  if (PROVIDER === "claude") return claude(system, user, schema);
  if (!ROUTED) throw new Error(`Unknown CRATE_LLM "${PROVIDER}" (router, gemini, openrouter, workers-ai, claude, or mock)`);
  const out = await completeWith({ system, user, schema, patient: true, timeoutMs: 120_000 }, PROVIDER === "router" ? undefined : PROVIDER);
  fellBack = out.fellBack || out.model === (process.env.GEMINI_FALLBACK_MODEL || "gemini-3.5-flash-lite");
  lastModel = `${out.provider} ${out.model}`;
  return out.data;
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
