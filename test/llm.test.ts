import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { completeWith, providers, QuotaError, resetCooldowns } from "@/lib/llm";
import { textOf } from "@/lib/llm/gemini";

// The router against a stubbed fetch: which provider gets called, in what order, and what it sends.
const KEYS = ["GEMINI_API_KEY", "GEMINI_MODEL", "GEMINI_FALLBACK_MODEL", "OPENROUTER_API_KEY", "OPENROUTER_MODEL", "CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_API_TOKEN", "LLM_PROVIDERS", "LLM_ALLOW_UNGROUNDED", "LLM_FREE_ONLY"];
const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));

type Call = { url: string; body: Record<string, unknown>; headers: Record<string, string> };
let calls: Call[];
let reply: (url: string, body: Record<string, unknown>) => Response;

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
const geminiOk = (data: unknown) => json({ steps: [{ type: "thought" }, { type: "google_search_result", content: [{ type: "text", text: "noise" }] }, { type: "model_output", content: [{ type: "text", text: JSON.stringify(data) }] }] });
const chatOk = (data: unknown) => json({ choices: [{ message: { content: JSON.stringify(data) } }] });
const req = { system: "sys", user: "user", schema: { type: "object" }, timeoutMs: 1000 };

beforeEach(() => {
  for (const k of KEYS) delete process.env[k];
  process.env.GEMINI_API_KEY = "test-gemini";
  process.env.OPENROUTER_API_KEY = "test-openrouter";
  process.env.CLOUDFLARE_ACCOUNT_ID = "acct";
  process.env.CLOUDFLARE_API_TOKEN = "test-cf";
  resetCooldowns();
  calls = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    calls.push({ url, body, headers: init.headers as Record<string, string> });
    return reply(url, body);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  for (const k of KEYS) if (saved[k] === undefined) delete process.env[k];
  else process.env[k] = saved[k];
});

describe("llm router", () => {
  it("uses Gemini first, with Google Search grounding and a JSON schema", async () => {
    reply = () => geminiOk({ ok: true });
    const out = await completeWith({ ...req, grounded: true });
    expect(out).toMatchObject({ data: { ok: true }, provider: "gemini", fellBack: false });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toContain("/v1beta/interactions");
    expect(calls[0].headers["Api-Revision"]).toBe("2026-05-20");
    expect(calls[0].body).toMatchObject({ tools: [{ type: "google_search" }], response_format: { mime_type: "application/json", schema: req.schema } });
  });

  it("falls over to Gemini's lighter model, then OpenRouter (with Exa web search), on rate limits", async () => {
    process.env.LLM_FREE_ONLY = "0";
    reply = (url) => (url.includes("openrouter") ? chatOk({ ok: 2 }) : json({ error: "busy" }, 429));
    const out = await completeWith({ ...req, grounded: true });
    expect(out).toMatchObject({ data: { ok: 2 }, provider: "openrouter", fellBack: true });
    expect(calls.map((c) => c.body.model)).toEqual(["gemini-3.8-flash", "gemini-3.5-flash-lite", "openai/gpt-6-luna"]);
    expect(calls[2].body).toMatchObject({ plugins: [{ id: "web", engine: "exa" }], response_format: { type: "json_schema" } });

    // Gemini is cooling down now: the next call goes straight to OpenRouter.
    calls = [];
    await completeWith({ ...req, grounded: true });
    expect(calls.map((c) => c.body.model)).toEqual(["openai/gpt-6-luna"]);
  });

  it("keeps grounded requests off Workers AI unless allowed, and uses it for plain ones", async () => {
    process.env.LLM_PROVIDERS = "workers-ai";
    reply = () => chatOk({ ok: 3 });
    await expect(completeWith({ ...req, grounded: true })).rejects.toThrow(/No language model/);
    const out = await completeWith(req);
    expect(out.provider).toBe("workers-ai");
    expect(calls[0].url).toBe("https://api.cloudflare.com/client/v4/accounts/acct/ai/v1/chat/completions");
    process.env.LLM_ALLOW_UNGROUNDED = "1";
    expect((await completeWith({ ...req, grounded: true })).provider).toBe("workers-ai");
  });

  it("skips unconfigured providers and honors LLM_PROVIDERS order", () => {
    delete process.env.GEMINI_API_KEY;
    expect(providers().map((p) => p.name)).toEqual(["openrouter", "workers-ai"]);
    process.env.LLM_PROVIDERS = "workers-ai, openrouter, nonsense";
    expect(providers().map((p) => p.name)).toEqual(["workers-ai", "openrouter"]);
  });

  it("moves on from a timeout or unparseable output, and throws QuotaError when everyone is rate limited", async () => {
    reply = (url) => {
      if (url.includes("googleapis")) throw Object.assign(new Error("t"), { name: "TimeoutError" });
      if (url.includes("openrouter")) return json({ choices: [{ message: { content: "not json at all" } }] });
      return chatOk({ ok: 4 });
    };
    expect((await completeWith(req)).provider).toBe("workers-ai");

    resetCooldowns();
    reply = () => json({ error: "slow down" }, 429);
    await expect(completeWith(req)).rejects.toBeInstanceOf(QuotaError);
  });

  it("doesn't fall over a 400 into Gemini's fallback model, but does into the next provider", async () => {
    reply = (url) => (url.includes("googleapis") ? json({ error: "bad" }, 400) : chatOk({ ok: 5 }));
    const out = await completeWith(req);
    expect(out.provider).toBe("openrouter");
    expect(calls.filter((c) => c.url.includes("googleapis"))).toHaveLength(1);
  });
});

describe("free-only mode (the default)", () => {
  it("sends only free OpenRouter models, with a $0 price cap and no paid web search", async () => {
    process.env.LLM_PROVIDERS = "openrouter";
    process.env.OPENROUTER_MODEL = "openai/gpt-6-luna, vendor/model-a:free, vendor/model-b:free";
    reply = () => chatOk({ ok: 6 });
    // Without web search OpenRouter can't take a grounded request at all.
    await expect(completeWith({ ...req, grounded: true })).rejects.toThrow(/No language model/);
    await completeWith(req);
    expect(calls[0].body).toMatchObject({ models: ["vendor/model-a:free", "vendor/model-b:free"], provider: { max_price: { prompt: 0, completion: 0 } }, response_format: { type: "json_object" } });
    expect(calls[0].body.model).toBeUndefined();
    expect(calls[0].body.plugins).toBeUndefined();
  });

  it("leaves OpenRouter out when only paid models are configured", () => {
    process.env.OPENROUTER_MODEL = "openai/gpt-6-luna";
    expect(providers().map((p) => p.name)).toEqual(["gemini", "workers-ai"]);
  });

  it("sets a provider aside until UTC midnight once its daily free allowance is used up", async () => {
    process.env.LLM_PROVIDERS = "openrouter,workers-ai";
    reply = (url) => (url.includes("openrouter") ? json({ error: { message: "Rate limit exceeded: free-models-per-day" } }, 429) : chatOk({ ok: 7 }));
    // A fixed clock, so the run's time of day can't put the second call past midnight.
    vi.useFakeTimers({ now: new Date("2026-06-15T10:00:00Z"), toFake: ["Date"] });
    try {
      expect((await completeWith(req)).provider).toBe("workers-ai");
      vi.setSystemTime(new Date("2026-06-15T22:00:00Z"));
      calls = [];
      await completeWith(req);
      expect(calls.some((c) => c.url.includes("openrouter"))).toBe(false);
      vi.setSystemTime(new Date("2026-06-16T00:01:00Z"));
      calls = [];
      await completeWith(req);
      expect(calls.some((c) => c.url.includes("openrouter"))).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("gemini textOf", () => {
  it("reads output_text or the model_output step, skipping search results", () => {
    expect(textOf({ output_text: "{}" })).toBe("{}");
    expect(textOf({ steps: [{ type: "google_search_result", content: [{ type: "text", text: "x" }] }, { type: "model_output", content: [{ type: "text", text: "y" }] }] })).toBe("y");
    expect(() => textOf({ steps: [] })).toThrow();
  });
});
