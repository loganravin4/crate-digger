import { describe, expect, it } from "vitest";
import type { Prompt } from "@/data/types";
import { PACKS } from "@/data/packs";
import { dailyPrompts } from "@/lib/daily";
import { match, matchDetailed, normalize } from "@/lib/match";
import { bandFor, MAX_TOTAL, pointsFor, ROUNDS, tierOf } from "@/lib/score";
import { isTier } from "@/lib/tiers";
import general from "@/data/packs/general.json";
import hiphop from "@/data/packs/hiphop.json";
import pop from "@/data/packs/pop.json";

const prompt: Prompt = {
  id: "t",
  text: "Name a song",
  answers: [
    { name: "Umbrella", tier: "radio-edit" },
    { name: "Crazy in Love", tier: "album-track" },
    { name: "Pharrell Williams", aliases: ["Pharrell"], tier: "b-side" },
    { name: "Beyoncé", tier: "staff-pick" },
    { name: "Rock & Roll", tier: "white-label" },
    { name: "Deep Cut", tier: "holy-grail" },
    { name: "Long Tail Song", tier: "white-label", tail: true },
    { name: "Love", tier: "radio-edit" },
  ],
} as Prompt;

describe("normalize", () => {
  it("ignores case, accents, punctuation, a leading 'the', and spells out & and $", () => {
    expect(normalize("  The Beyoncé! ")).toBe("beyonce");
    expect(normalize("Rock & Roll")).toBe(normalize("rock and roll"));
    expect(normalize("Ke$ha")).toBe("kesha");
  });
});

describe("matchDetailed", () => {
  it("accepts exact answers without asking", () => {
    expect(matchDetailed(prompt, "umbrella")).toEqual({ answer: prompt.answers[0], corrected: false });
    expect(matchDetailed(prompt, "BEYONCE")?.corrected).toBe(false);
    expect(matchDetailed(prompt, "rock and roll")?.answer.name).toBe("Rock & Roll");
  });

  it("drops feat. credits and parentheticals", () => {
    expect(matchDetailed(prompt, "Umbrella (feat. Jay-Z)")?.answer.name).toBe("Umbrella");
    expect(matchDetailed(prompt, "Umbrella ft. Jay-Z")?.corrected).toBe(false);
  });

  it("confirms aliases and typos before taking them", () => {
    expect(matchDetailed(prompt, "pharrell")).toEqual({ answer: prompt.answers[2], corrected: true });
    expect(matchDetailed(prompt, "Umbrela")).toEqual({ answer: prompt.answers[0], corrected: true });
    expect(matchDetailed(prompt, "Crazy in Lvoe")?.answer.name).toBe("Crazy in Love");
  });

  it("allows no typos in short words, and none against the long tail", () => {
    expect(match(prompt, "Lova")).toBeNull();
    expect(match(prompt, "Long Tail Song")?.name).toBe("Long Tail Song");
    expect(match(prompt, "Long Tail Sonk")).toBeNull();
  });

  it("rejects wrong and empty guesses", () => {
    expect(matchDetailed(prompt, "Halo")).toBeNull();
    expect(matchDetailed(prompt, "   ")).toBeNull();
    expect(matchDetailed(prompt, "!!!")).toBeNull();
  });
});

describe("scoring", () => {
  it("scores by tier, nothing for a miss, and falls back on a bad tier", () => {
    expect(pointsFor("radio-edit")).toBe(10);
    expect(pointsFor("holy-grail")).toBe(100);
    expect(pointsFor(null)).toBe(0);
    expect(tierOf({ name: "x", tier: "nonsense" } as never)).toBe("white-label");
    expect(MAX_TOTAL).toBe(700);
  });

  it("bands a total from shallow to deep", () => {
    expect(bandFor(0).label).toBe("Browsing");
    expect(bandFor(139).label).toBe("Browsing");
    expect(bandFor(140).label).toBe("Regular");
    expect(bandFor(MAX_TOTAL).label).toBe("Vault Keeper");
  });
});

// The curated packs ship in the bundle and are the fallback when the database is down.
describe.each([
  ["general", general],
  ["hiphop", hiphop],
  ["pop", pop],
])("%s pack", (id, pack) => {
  const prompts = (pack as { prompts: Prompt[] }).prompts;

  it("has unique ids and enough prompts for a day", () => {
    expect(new Set(prompts.map((p) => p.id)).size).toBe(prompts.length);
    expect(prompts.length).toBeGreaterThanOrEqual(ROUNDS);
    expect(PACKS.some((p) => p.id === id)).toBe(true);
  });

  it.each(prompts.map((p) => [p.id, p] as const))("%s has valid tiers, one holy grail, and no answers that collide", (_, p) => {
    expect(p.answers.every((a) => isTier(a.tier))).toBe(true);
    expect(p.answers.filter((a) => a.tier === "holy-grail")).toHaveLength(1);
    const keys = p.answers.map((a) => normalize(a.name));
    expect(keys.filter((k, i) => keys.indexOf(k) !== i)).toEqual([]);
  });

  it.each(prompts.map((p) => [p.id, p] as const))("%s says how a guess off the list is checked", (_, p) => {
    expect(["artist-track", "artist-album", "year-track", "open"]).toContain(p.check?.kind);
    if (p.check?.kind === "artist-track" || p.check?.kind === "artist-album") expect(p.check.artistId).toBeGreaterThan(0);
  });

  it("deals seven different prompts, the same ones all day", () => {
    const today = dailyPrompts(id, prompts, "2026-12-04");
    expect(new Set(today.map((p) => p.id)).size).toBe(ROUNDS);
    expect(dailyPrompts(id, prompts, "2026-12-04").map((p) => p.id)).toEqual(today.map((p) => p.id));
  });
});
