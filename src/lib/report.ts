/**
 * "Report this prompt": one per device, sent to /api/report. A random device id is the only thing
 * stored about the player; it never leaves this site and isn't tied to anything else. The guess log
 * uses its own id that changes daily (guesses.ts).
 */
const DEVICE = "crate-digger:device";
const REPORTED = "crate-digger:reported";

export function deviceId(): string {
  try {
    let id = localStorage.getItem(DEVICE);
    if (!id) {
      id = crypto.randomUUID();
      localStorage.setItem(DEVICE, id);
    }
    return id;
  } catch {
    return crypto.randomUUID();
  }
}

export function hasReported(promptId: string): boolean {
  try {
    return (JSON.parse(localStorage.getItem(REPORTED) ?? "[]") as string[]).includes(promptId);
  } catch {
    return false;
  }
}

/** True when the report was recorded. */
export async function reportPrompt(promptId: string): Promise<boolean> {
  try {
    const res = await fetch("/api/report", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ promptId, device: deviceId() }),
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) return false;
    try {
      const list = JSON.parse(localStorage.getItem(REPORTED) ?? "[]") as string[];
      localStorage.setItem(REPORTED, JSON.stringify([...list, promptId].slice(-200)));
    } catch {
      // Storage blocked: the server still counts this device once.
    }
    return true;
  } catch {
    return false;
  }
}
