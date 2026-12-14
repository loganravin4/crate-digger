import { describe, expect, it } from "vitest";
import { day, lockedIds, schedule, shortestGap, type Dealable } from "../scripts/generate/lib/schedule.mts";

const base = new Date("2026-12-04T15:00:00Z");
const prompts = (n: number, over: (i: number) => Partial<Dealable> = () => ({})): Dealable[] =>
  Array.from({ length: n }, (_, i) => ({ id: `p${i}`, pack: "general", ...over(i) }));

describe("schedule", () => {
  it("fills from the day after tomorrow through the horizon, seven prompts a day", () => {
    const created = schedule({ deals: [], pool: prompts(20), packs: ["general"], days: 5, base });
    expect(created.map((d) => d.date)).toEqual(["2026-12-06", "2026-12-07", "2026-12-08", "2026-12-09"]);
    for (const d of created) expect(new Set(d.prompt_ids).size).toBe(7);
  });

  it("never replaces an existing deal, locked or not", () => {
    const deals = [
      { pack: "general", date: "2026-12-05", prompt_ids: ["x0", "x1", "x2", "x3", "x4", "x5", "x6"] },
      { pack: "general", date: "2026-12-07", prompt_ids: ["y0", "y1", "y2", "y3", "y4", "y5", "y6"] },
    ];
    const created = schedule({ deals, pool: prompts(20), packs: ["general"], days: 4, base });
    expect(created.map((d) => d.date)).toEqual(["2026-12-06", "2026-12-08"]);
  });

  it("deals never-used prompts first, then the least recently used", () => {
    const deals = [{ pack: "general", date: "2026-12-04", prompt_ids: ["p0", "p1", "p2", "p3", "p4", "p5", "p6"] }];
    const [next] = schedule({ deals, pool: prompts(14), packs: ["general"], days: 2, base });
    expect(next.prompt_ids.sort()).toEqual(["p10", "p11", "p12", "p13", "p7", "p8", "p9"]);
  });

  it("keeps subjects unique and at most two of a template in a day when the pool allows", () => {
    // Four templates and ten subjects: every day can meet both rules.
    const pool = prompts(40, (i) => ({ template: `t${i % 4}`, subject: `s${i % 10}` }));
    for (const d of schedule({ deals: [], pool, packs: ["general"], days: 10, base })) {
      const picked = d.prompt_ids.map((id) => pool.find((p) => p.id === id)!);
      const perTemplate = Object.values(Object.groupBy(picked, (p) => p.template ?? ""));
      expect(Math.max(...perTemplate.map((g) => g!.length))).toBeLessThanOrEqual(2);
      expect(new Set(picked.map((p) => p.subject)).size).toBe(7);
    }
  });

  it("tops a day up rather than skipping it when the rules can't all be met", () => {
    const pool = prompts(7, () => ({ template: "same", subject: "same" }));
    const [d] = schedule({ deals: [], pool, packs: ["general"], days: 2, base });
    expect(d.prompt_ids).toHaveLength(7);
  });

  it("skips a pack with fewer than seven prompts, and keeps packs apart", () => {
    const pool = [...prompts(6), ...prompts(7).map((p) => ({ ...p, id: `pop-${p.id}`, pack: "pop" }))];
    const created = schedule({ deals: [], pool, packs: ["general", "pop"], days: 2, base });
    expect(created).toEqual([{ pack: "pop", date: "2026-12-06", prompt_ids: expect.any(Array) }]);
    expect(created[0].prompt_ids.every((id) => id.startsWith("pop-"))).toBe(true);
  });
});

describe("locks", () => {
  it("locks prompts in deals through tomorrow (UTC) only", () => {
    const deals = [
      { pack: "general", date: day(1, base), prompt_ids: ["tomorrow"] },
      { pack: "general", date: day(2, base), prompt_ids: ["later"] },
    ];
    expect([...lockedIds(deals, base)]).toEqual(["tomorrow"]);
  });
});

describe("shortestGap", () => {
  const deal = (date: string, ids: string[], pack = "pop") => ({ pack, date, prompt_ids: ids });

  it("finds the closest repeat of any prompt", () => {
    expect(shortestGap([deal("2026-12-01", ["a", "b"]), deal("2026-12-04", ["b"]), deal("2026-12-20", ["a"])], "pop")).toBe(3);
  });

  it("is null when nothing repeats, and keeps packs apart", () => {
    expect(shortestGap([deal("2026-12-01", ["a"]), deal("2026-12-02", ["a"], "general")], "pop")).toBeNull();
  });

  it("spreads a big pool: 100 prompts come back no sooner than every 14 days", () => {
    const pool: Dealable[] = Array.from({ length: 100 }, (_, i) => ({ id: `p${i}`, pack: "pop" }));
    const made = schedule({ deals: [], pool, packs: ["pop"], days: 60, base: new Date("2026-12-08T12:00:00Z") });
    expect(shortestGap(made, "pop")).toBeGreaterThanOrEqual(14);
  });
});
