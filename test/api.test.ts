import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { addDeal, addPrompt, freshDb, utcDay, type Sql } from "./db";

// The routes call neon(DATABASE_URL); hand them the in-memory Postgres instead.
let sql: Sql;
vi.mock("@neondatabase/serverless", () => ({ neon: () => sql }));

const { GET: getDeal } = await import("@/app/api/deal/[pack]/route");
const { POST: postGuess } = await import("@/app/api/guess/route");
const { POST: postReport } = await import("@/app/api/report/route");
const { GET: getHealth } = await import("@/app/api/health/route");

beforeEach(async () => {
  process.env.DATABASE_URL = "postgres://test";
  ({ sql } = await freshDb());
});

const deal = (pack: string, date: string) =>
  getDeal(new NextRequest(`http://test/api/deal/${pack}?date=${date}`), { params: Promise.resolve({ pack }) } as never);
const post = (handler: (r: NextRequest) => Promise<Response>, body: unknown) =>
  handler(new NextRequest("http://test/api", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } }));

describe("GET /api/deal/[pack]", () => {
  it("serves a deal up to tomorrow (UTC), in deal order", async () => {
    await addPrompt(sql, { id: "first" });
    await addDeal(sql, utcDay(1), "first");
    const res = await deal("general", utcDay(1));
    expect(res.status).toBe(200);
    const prompts = await res.json();
    expect(prompts).toHaveLength(7);
    expect(prompts[0]).toMatchObject({ id: "first", text: "Prompt first", answers: [{ name: "Right Answer" }] });
    expect(prompts.map((p: { id: string }) => p.id).slice(1)).toEqual([1, 2, 3, 4, 5, 6].map((i) => `filler-general-${utcDay(1)}-${i}`));
  });

  it("keeps future deals private", async () => {
    await addPrompt(sql, { id: "first" });
    await addDeal(sql, utcDay(2), "first");
    const res = await deal("general", utcDay(2));
    expect(res.status).toBe(404);
    expect(await res.json()).toBeNull();
  });

  it("404s an unknown pack, a malformed date, a missing deal, and no database", async () => {
    expect((await deal("metal", utcDay(0))).status).toBe(404);
    expect((await deal("general", "tomorrow")).status).toBe(404);
    expect((await deal("general", utcDay(0))).status).toBe(404);
    delete process.env.DATABASE_URL;
    expect((await deal("general", utcDay(0))).status).toBe(404);
  });
});

describe("POST /api/guess", () => {
  const guess = (over: Record<string, unknown> = {}) =>
    post(postGuess, { promptId: "curated-1", device: "device-0001", day: utcDay(0), matched: "Right Answer", misses: [], ...over });

  beforeEach(async () => {
    await addPrompt(sql, { id: "curated-1", source: "curated" });
  });

  it("logs a round with misses normalized and deduped", async () => {
    const res = await guess({ misses: ["  Some   WRONG guess ", "some wrong guess", "Other"] });
    expect(res.status).toBe(200);
    expect(await sql`select matched, misses, to_char(day, 'YYYY-MM-DD') as day from guesses`).toEqual([
      { matched: "Right Answer", misses: ["some wrong guess", "other"], day: utcDay(0) },
    ]);
  });

  it("logs a pass, and counts a device once per prompt and day", async () => {
    expect((await guess({ matched: null, misses: ["nope"] })).status).toBe(200);
    expect((await guess()).status).toBe(200);
    expect(await sql`select matched, misses from guesses`).toEqual([{ matched: null, misses: ["nope"] }]);
  });

  it("rejects an answer that isn't on the prompt", async () => {
    expect((await guess({ matched: "Not An Answer" })).status).toBe(404);
    expect(await sql`select count(*)::int as n from guesses`).toEqual([{ n: 0 }]);
  });

  it("accepts an answer the judge confirmed for this prompt", async () => {
    await sql`insert into verdicts (prompt_id, guess, verdict, name, tier, source) values ('curated-1', 'hugme', 'correct', 'Hug Me', 'b-side', 'catalog')`;
    expect((await guess({ matched: "Hug Me" })).status).toBe(200);
    await sql`insert into verdicts (prompt_id, guess, verdict, reason, source) values ('curated-1', 'folklore', 'wrong', 'Album', 'catalog')`;
    expect((await guess({ matched: "folklore", device: "device-0002" })).status).toBe(404);
  });

  it("accepts an answer from the prompt's long tail", async () => {
    await sql`update prompts set tail = '["Deep Cut"]'::jsonb where id = 'curated-1'`;
    expect((await guess({ matched: "Deep Cut" })).status).toBe(200);
    expect(await sql`select matched from guesses`).toEqual([{ matched: "Deep Cut" }]);
  });

  it("won't confirm answers for prompts that aren't public yet", async () => {
    await addPrompt(sql, { id: "queued" });
    await addPrompt(sql, { id: "dealt-later" });
    await addDeal(sql, utcDay(2), "dealt-later");
    await addPrompt(sql, { id: "dealt-today" });
    await addDeal(sql, utcDay(0), "dealt-today", "pop");
    expect((await guess({ promptId: "queued" })).status).toBe(404);
    expect((await guess({ promptId: "dealt-later" })).status).toBe(404);
    expect((await guess({ promptId: "dealt-today" })).status).toBe(200);
  });

  it("400s malformed input", async () => {
    for (const bad of [
      { promptId: "Bad Id!" },
      { device: "short" },
      { day: utcDay(-3) },
      { day: utcDay(3) },
      { day: "12/04/2026" },
      { misses: [1] },
      { misses: Array.from({ length: 16 }, (_, i) => `m${i}`) },
      { matched: "x".repeat(201) },
    ])
      expect((await guess(bad)).status, JSON.stringify(bad)).toBe(400);
    expect((await post(postGuess, "not json")).status).toBe(400);
  });

  it("503s without a database", async () => {
    delete process.env.DATABASE_URL;
    expect((await guess()).status).toBe(503);
  });
});

describe("POST /api/report", () => {
  const report = (promptId: string, device: string) => post(postReport, { promptId, device });
  const status = async (id: string) => (await sql`select status from prompts where id = ${id}`)[0]?.status;

  it("only accepts prompts that have been dealt", async () => {
    await addPrompt(sql, { id: "queued" });
    await addPrompt(sql, { id: "dealt-later" });
    await addDeal(sql, utcDay(2), "dealt-later");
    expect((await report("queued", "device-0001")).status).toBe(404);
    expect((await report("dealt-later", "device-0001")).status).toBe(404);
    expect((await report("nope", "device-0001")).status).toBe(404);
  });

  it("retires a generated prompt after three devices, counting each device once", async () => {
    await addPrompt(sql, { id: "bad" });
    await addDeal(sql, utcDay(0), "bad");
    for (const d of ["device-0001", "device-0001", "device-0002"]) expect((await report("bad", d)).status).toBe(200);
    expect(await status("bad")).toBe("queued");
    await report("bad", "device-0003");
    expect(await status("bad")).toBe("retired");
  });

  it("never retires a curated prompt automatically", async () => {
    await addPrompt(sql, { id: "classic", source: "curated" });
    await addDeal(sql, utcDay(0), "classic");
    for (let i = 1; i <= 5; i++) await report("classic", `device-000${i}`);
    expect(await status("classic")).toBe("queued");
    expect(await sql`select count(*)::int as n from reports`).toEqual([{ n: 5 }]);
  });

  it("stops retiring after five in a day, but still records reports", async () => {
    for (let i = 1; i <= 5; i++) {
      await addPrompt(sql, { id: `gone-${i}` });
      await sql`update prompts set status = 'retired', retired_at = now() where id = ${`gone-${i}`}`;
    }
    await addPrompt(sql, { id: "sixth" });
    await addDeal(sql, utcDay(0), "sixth");
    for (let i = 1; i <= 3; i++) await report("sixth", `device-000${i}`);
    expect(await status("sixth")).toBe("queued");
    expect(await sql`select count(*)::int as n from reports where prompt_id = 'sixth'`).toEqual([{ n: 3 }]);
  });

  it("400s malformed input", async () => {
    expect((await report("Bad Id!", "device-0001")).status).toBe(400);
    expect((await report("ok", "short")).status).toBe(400);
    expect((await post(postReport, "not json")).status).toBe(400);
  });
});

describe("GET /api/health", () => {
  // Seven live curated prompts per pack, and a deal today and tomorrow.
  async function stock(skip?: { pack: string; day: number }) {
    for (const pack of ["general", "hiphop", "pop"]) {
      for (let i = 0; i < 7; i++) await addPrompt(sql, { id: `${pack}-c-${i}`, pack, source: "curated" });
      for (const d of [0, 1]) if (!(skip?.pack === pack && skip.day === d)) await addDeal(sql, utcDay(d), `${pack}-c-0`, pack);
    }
  }

  it("is healthy when every pack can deal today and tomorrow", async () => {
    await stock();
    const res = await getHealth();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, problems: [], packs: { pop: { prompts: 7, today: true, tomorrow: true } } });
  });

  it("names a missing deal", async () => {
    await stock({ pack: "hiphop", day: 1 });
    const res = await getHealth();
    expect(res.status).toBe(503);
    expect((await res.json()).problems).toEqual(["hiphop: no deal tomorrow"]);
  });

  it("names a pack too thin to deal", async () => {
    await stock();
    await sql`update prompts set status = 'retired' where id = 'pop-c-6'`;
    expect((await (await getHealth()).json()).problems).toEqual(["pop: only 6 live prompts"]);
  });

  it("fails without a database", async () => {
    delete process.env.DATABASE_URL;
    expect((await getHealth()).status).toBe(503);
  });
});
