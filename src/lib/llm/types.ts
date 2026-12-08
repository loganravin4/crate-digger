// Shared shapes for the model providers. Relative .ts imports throughout src/lib/llm, so the
// pipeline scripts can load it straight from Node (type stripping, no path aliases).

export type Request = {
  system: string;
  user: string;
  /** JSON Schema for the reply. Providers that support it enforce it; the caller validates either way. */
  schema: object;
  /** Answer from live web results (Google Search on Gemini, Exa on OpenRouter). */
  grounded?: boolean;
  /** Per-provider attempt budget. */
  timeoutMs?: number;
  /** Wait out short rate limits instead of moving on (the nightly generator, not the judge). */
  patient?: boolean;
  /** Canned reply for the mock provider. */
  mock?: () => unknown;
};

export type Provider = {
  name: string;
  /** Has the keys it needs. Unconfigured providers are skipped silently. */
  configured: () => boolean;
  /** Can search the web. A grounded request skips providers that can't, unless LLM_ALLOW_UNGROUNDED=1. */
  grounding: boolean;
  /** One request. Returns the parsed JSON reply and the model that produced it. */
  call: (req: Request) => Promise<{ data: unknown; model: string }>;
};

/** A failed provider call. `retryable` means the next provider may do better (429, 5xx, timeout, bad output). */
export class LlmError extends Error {
  status: number;
  retryable: boolean;
  /** Seconds from a Retry-After header, when there was one. */
  retryAfter = 0;
  constructor(message: string, status = 0, retryable = true) {
    super(message);
    this.status = status;
    this.retryable = retryable;
  }
}

/** Every provider is out of quota for now. Retrying right away won't help. */
export class QuotaError extends LlmError {
  constructor(message: string) {
    super(message, 429, false);
  }
}

/** The JSON object in a model's text, tolerating code fences or a sentence around it. */
export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(text.slice(start, end + 1));
      } catch {
        // fall through
      }
    }
    throw new LlmError(`Reply wasn't JSON: ${text.slice(0, 200)}`);
  }
}

/** Fetch with a timeout, mapping network failures and HTTP errors to LlmError. Returns the parsed body. */
export async function post(url: string, headers: Record<string, string>, body: object, timeoutMs: number, label: string): Promise<{ data: Record<string, unknown>; res: Response }> {
  let res: Response;
  try {
    res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
  } catch (err) {
    const timeout = (err as Error)?.name === "TimeoutError" || (err as Error)?.name === "AbortError";
    throw new LlmError(`${label} ${timeout ? "timed out" : "unreachable"}`, 0, true);
  }
  if (!res.ok) {
    // Error bodies can echo the request; keep them short and never include headers.
    const text = (await res.text().catch(() => "")).slice(0, 300);
    const err = new LlmError(`${label} ${res.status}: ${text}`, res.status, res.status === 429 || res.status >= 500 || res.status === 408);
    err.retryAfter = Number(res.headers.get("retry-after")) || 0;
    throw err;
  }
  return { data: (await res.json()) as Record<string, unknown>, res };
}
