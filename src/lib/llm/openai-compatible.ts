// OpenRouter and Cloudflare Workers AI both speak OpenAI chat completions.

import { LlmError, parseJson, post, type Provider, type Request } from "./types.ts";

function messageText(data: Record<string, unknown>): string {
  const choice = (data.choices as { message?: { content?: unknown } }[] | undefined)?.[0];
  const content = choice?.message?.content;
  if (typeof content === "string") return content;
  // Some models return content parts.
  if (Array.isArray(content)) return content.map((p) => (typeof p?.text === "string" ? p.text : "")).join("");
  // Workers AI's native shape, in case the compatible route passes it through.
  const result = (data.result as { response?: unknown } | undefined)?.response;
  if (typeof result === "string") return result;
  if (result && typeof result === "object") return JSON.stringify(result);
  throw new LlmError(`No message in reply: ${JSON.stringify(data).slice(0, 300)}`);
}

function body(req: Request, model: string, extra: Record<string, unknown>) {
  return {
    model,
    temperature: 0,
    max_tokens: 1200,
    messages: [
      // The schema goes in the prompt too: JSON mode isn't guaranteed on every model.
      { role: "system", content: `${req.system}\n\nReply with one JSON object matching this schema, nothing else:\n${JSON.stringify(req.schema)}` },
      { role: "user", content: req.user },
    ],
    response_format: { type: "json_schema", json_schema: { name: "reply", strict: true, schema: req.schema } },
    ...extra,
  };
}

/** On unless LLM_FREE_ONLY=0: free OpenRouter models only, a $0 price cap, and no paid web search. */
export const freeOnly = () => process.env.LLM_FREE_ONLY !== "0";

const FREE_MODELS = ["nvidia/nemotron-3.5-super-vl:free", "particle-ai/particle-1:free"];

/** OPENROUTER_MODEL may list several, comma-separated, tried in order. In free-only mode paid ones are dropped. */
export function openrouterModels(): string[] {
  const set = process.env.OPENROUTER_MODEL?.split(",").map((m) => m.trim()).filter(Boolean);
  const list = set?.length ? set : freeOnly() ? FREE_MODELS : ["openai/gpt-6-luna"];
  return freeOnly() ? list.filter((m) => m.endsWith(":free")) : list;
}

export const openrouter: Provider = {
  name: "openrouter",
  // The web plugin is billed per search even on free models, so free-only mode never uses it.
  get grounding() {
    return !freeOnly();
  },
  configured: () => !!process.env.OPENROUTER_API_KEY && openrouterModels().length > 0,
  async call(req) {
    const models = openrouterModels();
    if (!models.length) throw new LlmError("OpenRouter: no free model configured", 0, false);
    const free = freeOnly();
    const extra: Record<string, unknown> = models.length > 1 ? { model: undefined, models } : {};
    if (free) {
      // OpenRouter refuses any endpoint that would cost money, whatever the model list says.
      extra.provider = { max_price: { prompt: 0, completion: 0 } };
      // Free models often return empty content under a strict schema; JSON mode plus the schema in the prompt works.
      extra.response_format = { type: "json_object" };
    } else if (req.grounded) {
      extra.plugins = [{ id: "web", engine: "exa", max_results: 3 }];
    }
    const { data } = await post(
      "https://openrouter.ai/api/v1/chat/completions",
      { Authorization: `Bearer ${process.env.OPENROUTER_API_KEY}`, "X-Title": "Crate Digger" },
      body(req, models[0], extra),
      req.timeoutMs ?? 60_000,
      `OpenRouter ${models[0]}`,
    );
    return { data: parseJson(messageText(data)), model: typeof data.model === "string" ? data.model : models[0] };
  },
};

export const workersAi: Provider = {
  name: "workers-ai",
  // No web search: a grounded request only reaches it with LLM_ALLOW_UNGROUNDED=1.
  grounding: false,
  configured: () => !!process.env.CLOUDFLARE_ACCOUNT_ID && !!process.env.CLOUDFLARE_API_TOKEN,
  async call(req) {
    const model = process.env.CF_AI_MODEL || "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
    const account = encodeURIComponent(process.env.CLOUDFLARE_ACCOUNT_ID ?? "");
    const { data } = await post(
      `https://api.cloudflare.com/client/v4/accounts/${account}/ai/v1/chat/completions`,
      { Authorization: `Bearer ${process.env.CLOUDFLARE_API_TOKEN}` },
      body(req, model, {}),
      req.timeoutMs ?? 60_000,
      `Workers AI ${model}`,
    );
    return { data: parseJson(messageText(data)), model };
  },
};
