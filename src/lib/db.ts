import { neon } from "@neondatabase/serverless";

// The driver has no timeout of its own, so a hung database would hold requests until the platform kills them
const TIMEOUT_MS = 5000;

/** Neon over HTTP. Make one per request: its timeout starts here. */
export const connect = (url: string, timeoutMs = TIMEOUT_MS) => neon(url, { fetchOptions: { signal: AbortSignal.timeout(timeoutMs) } });
