import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deezer, resetDeezer } from "@/lib/catalog/deezer";

const reply = (body: unknown) => new Response(JSON.stringify(body));
const fetchMock = vi.fn(async () => reply({ data: [] }));

beforeEach(() => {
  vi.useFakeTimers();
  resetDeezer();
  fetchMock.mockReset();
  fetchMock.mockImplementation(async () => reply({ data: [] }));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("deezer quota", () => {
  it("never sends more than 50 requests in any 5 seconds, however many are asked for", async () => {
    const sent: number[] = [];
    fetchMock.mockImplementation(async () => {
      sent.push(Date.now());
      return reply({ data: [] });
    });
    const asked: Promise<unknown>[] = [];
    for (let t = 0; t < 200; t++) {
      for (let i = 0; i < 3; i++) asked.push(deezer(i ? "/search" : "/album/1").catch(() => {}));
      await vi.advanceTimersByTimeAsync(100);
    }
    await vi.advanceTimersByTimeAsync(3000);
    await Promise.all(asked);
    const busiest = Math.max(...sent.map((t) => sent.filter((u) => u >= t && u < t + 5000).length));
    expect(busiest).toBeLessThanOrEqual(50);
    // Most of the quota is used, not wasted
    expect(sent.length).toBeGreaterThan(160);
  });

  it("turns a new search away while still taking a started check's next call", async () => {
    const line = Array.from({ length: 15 }, () => deezer("/album/1"));
    await expect(deezer("/search")).rejects.toThrow("busy");
    const next = deezer("/album/2");
    await vi.advanceTimersByTimeAsync(2000);
    await expect(next).resolves.toEqual({ data: [] });
    await Promise.all(line);
  });

  it("waits a second and retries when Deezer refuses a call", async () => {
    fetchMock.mockImplementationOnce(async () => reply({ error: { code: 4, message: "Quota limit exceeded" } }));
    const p = deezer("/search");
    await vi.advanceTimersByTimeAsync(900);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(200);
    await expect(p).resolves.toEqual({ data: [] });
  });
});
