// One entry point for model calls, server and scripts only (it reads API keys from the environment).
//
//   LLM_PROVIDERS          order to try, default "gemini,openrouter,workers-ai"; unconfigured ones are skipped
//   GEMINI_API_KEY         GEMINI_MODEL, GEMINI_FALLBACK_MODEL
//   OPENROUTER_API_KEY     OPENROUTER_MODEL (comma-separated fallbacks)
//   LLM_FREE_ONLY=0        allows paid OpenRouter models and its paid web search; on by default, so nothing costs money
//   CLOUDFLARE_ACCOUNT_ID + CLOUDFLARE_API_TOKEN   CF_AI_MODEL
//   LLM_ALLOW_UNGROUNDED=1 lets a grounded request fall through to a provider without web search
//
// A provider that times out, is rate limited, errors, or returns unparseable output hands the
// request to the next one.

import { gemini, resetGemini } from "./gemini.ts";
import { openrouter, workersAi } from "./openai-compatible.ts";
import { LlmError, QuotaError, type Provider, type Request } from "./types.ts";

export { LlmError, QuotaError, type Provider, type Request } from "./types.ts";

/** Tests and CRATE_LLM=mock: answers from `req.mock`, or from a handler set with setMock. */
let mockHandler: ((req: Request) => unknown) | null = null;
export function setMock(handler: ((req: Request) => unknown) | null) {
  mockHandler = handler;
}
const mock: Provider = {
  name: "mock",
  grounding: true,
  configured: () => true,
  async call(req) {
    const data = mockHandler ? await mockHandler(req) : req.mock?.();
    if (data === undefined) throw new LlmError("mock: no reply configured", 0, false);
    return { data, model: "mock" };
  },
};

const ALL: Record<string, Provider> = { gemini, openrouter, "workers-ai": workersAi, mock };

/** Configured providers in LLM_PROVIDERS order (or `only`, to pin one). */
export function providers(only?: string): Provider[] {
  const order = (only ?? process.env.LLM_PROVIDERS ?? "gemini,openrouter,workers-ai").split(",").map((s) => s.trim()).filter(Boolean);
  return order.map((n) => ALL[n]).filter((p): p is Provider => !!p && p.configured());
}

/** Whether any provider could take a request of this kind. */
export function available(grounded = false): boolean {
  const ungrounded = process.env.LLM_ALLOW_UNGROUNDED === "1";
  return providers().some((p) => !grounded || p.grounding || ungrounded);
}

// After a 429, a quick (non-patient) request skips that provider for a while instead of paying the round trip.
const cooling = new Map<string, number>();
const coolKey = (p: Provider, req: Request) => `${p.name}:${req.grounded ? "grounded" : "plain"}`;
export const resetCooldowns = () => {
  cooling.clear();
  resetGemini();
};

/** When to try a rate-limited provider again: next UTC midnight for a used-up daily allowance, else a minute or more. */
function coolUntil(e: LlmError): number {
  if (/per.?day|daily/i.test(e.message)) {
    const midnight = new Date();
    midnight.setUTCHours(24, 0, 0, 0);
    return midnight.getTime();
  }
  return Date.now() + 1000 * Math.min(600, Math.max(60, e.retryAfter));
}

export type Completion = { data: unknown; provider: string; model: string; fellBack: boolean };

/** Sends one request down the provider chain and returns the parsed JSON object. The caller validates it. */
export async function completeWith(req: Request, only?: string): Promise<Completion> {
  const ungrounded = process.env.LLM_ALLOW_UNGROUNDED === "1";
  const all = providers(only).filter((p) => !req.grounded || p.grounding || ungrounded);
  if (!all.length) throw new LlmError("No language model is configured", 0, false);
  const chain = req.patient ? all : all.filter((p) => (cooling.get(coolKey(p, req)) ?? 0) <= Date.now());
  if (!chain.length) throw new QuotaError("Every provider is cooling down after a rate limit");
  const errors: LlmError[] = [];
  // A quick request's timeout covers the whole chain, not each provider.
  const deadline = Date.now() + (req.timeoutMs ?? 60_000);
  for (const [i, p] of chain.entries()) {
    const left = deadline - Date.now();
    if (!req.patient && left < 500) {
      errors.push(new LlmError("out of time", 0, true));
      break;
    }
    try {
      // A slow provider mustn't use up the whole budget while others wait: give it a share, unless it's the last.
      const share = i < chain.length - 1 ? Math.min(left, Math.max(2000, left * 0.55)) : left;
      const { data, model } = await p.call(req.patient ? req : { ...req, timeoutMs: share });
      if (!data || typeof data !== "object") throw new LlmError(`${p.name}: reply wasn't an object`);
      return { data, provider: p.name, model, fellBack: i > 0 };
    } catch (err) {
      const e = err instanceof LlmError ? err : new LlmError(`${p.name}: ${(err as Error)?.message ?? err}`);
      errors.push(e);
      if (e.status === 429 || e instanceof QuotaError) cooling.set(coolKey(p, req), coolUntil(e));
      // A mock with no reply is a test bug, not something to fall over from.
      if (p.name === "mock" && !e.retryable) throw e;
    }
  }
  const summary = errors.map((e) => e.message).join("; ");
  if (errors.every((e) => e instanceof QuotaError || e.status === 429)) throw new QuotaError(summary);
  throw new LlmError(summary, errors.at(-1)?.status ?? 0, false);
}

export async function complete(req: Request): Promise<unknown> {
  return (await completeWith(req)).data;
}
