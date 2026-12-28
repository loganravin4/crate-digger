import { afterEach, expect, it, vi } from "vitest";
import { judgeGuess } from "@/lib/judge-client";

afterEach(() => vi.unstubAllGlobals());

const ask = (reply: () => Promise<Response>) => {
  vi.stubGlobal("fetch", vi.fn(reply));
  return judgeGuess("p", "guess");
};

it.each([429, 500, 503])("is busy on a %i, so the guess can be sent again", async (status) => {
  expect(await ask(async () => new Response("{}", { status }))).toEqual({ verdict: "busy" });
});

it("is busy when the server says so or can't be reached", async () => {
  expect(await ask(async () => Response.json({ verdict: "busy" }))).toEqual({ verdict: "busy" });
  expect(await ask(async () => Promise.reject(new TypeError("offline")))).toEqual({ verdict: "busy" });
});

it("stays unsure when resending wouldn't help", async () => {
  expect(await ask(async () => Response.json({ verdict: "unsure" }))).toEqual({ verdict: "unsure" });
  expect(await ask(async () => new Response("{}", { status: 404 }))).toEqual({ verdict: "unsure" });
});
