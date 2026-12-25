import { describe, expect, it } from "vitest";
import type { Prompt } from "@/data/types";
import { dailyPrompts } from "@/lib/daily";
import { match, matchDetailed, normalize, spells } from "@/lib/match";
import { bandFor, MAX_TOTAL, pointsFor, ROUNDS, tierOf } from "@/lib/score";
import { oneStaffPick } from "@/lib/tiers";
import { assignTiers } from "../scripts/generate/tier.mts";
import { packProblems, problems } from "../scripts/generate/lib/validate.mts";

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

describe("spells", () => {
  it("is the same name, case, punctuation and credits aside, and nothing looser", () => {
    expect(spells("hey ya", "Hey Ya!")).toBe(true);
    expect(spells("Umbrella ft. Jay-Z", "Umbrella")).toBe(true);
    expect(spells("silly", "Billy")).toBe(false);
  });
});

describe("one Staff Pick per prompt", () => {
  it("is the first answer past the Radio Edits, however long the list", () => {
    for (const n of [40, 153, 400]) {
      const { answers } = assignTiers("x", Array.from({ length: n }, (_, i) => ({ name: `Song ${i}`, views: 1_000_000 - i })));
      expect(answers.filter((a) => a.tier === "staff-pick")).toHaveLength(1);
      expect(answers[answers.findIndex((a) => a.tier === "staff-pick") - 1].tier).toBe("radio-edit");
    }
  });

  it("keeps the first of several and scores the rest Album Track", () => {
    const tiers = (["radio-edit", "staff-pick", "staff-pick", "b-side"] as const).map((tier) => ({ tier }));
    expect(oneStaffPick(tiers).map((a) => a.tier)).toEqual(["radio-edit", "staff-pick", "album-track", "b-side"]);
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

// What the generator checks before a curated prompt goes in the database.
describe("prompt validation", () => {
  const good: Prompt = {
    id: "pop-c-songs-x",
    text: "Name a song by X",
    check: { kind: "artist-track", artistId: 1, artist: "X" },
    answers: [
      { name: "Hit", tier: "radio-edit" },
      { name: "Deep Cut", tier: "holy-grail" },
    ],
  };

  it("passes a sound prompt", () => {
    expect(problems(good)).toEqual([]);
  });

  it("wants exactly one Holy Grail, known tiers, and no answers that collide", () => {
    expect(problems({ ...good, answers: [{ name: "Hit", tier: "radio-edit" }] })).toContain("0 Holy Grails");
    expect(problems({ ...good, answers: [...good.answers, { name: "Odd", tier: "gold" as never }] })).toContain("unknown tier on Odd");
    expect(problems({ ...good, answers: [...good.answers, { name: "hit!", tier: "b-side" }] })).toContain("answers collide: hit");
  });

  it("wants no more than one Staff Pick", () => {
    expect(problems({ ...good, answers: [...good.answers, { name: "A", tier: "staff-pick" }, { name: "B", tier: "staff-pick" }] })).toContain("2 Staff Picks");
  });

  it("wants a check with an artist id", () => {
    expect(problems({ ...good, check: undefined })).toContain("no check");
    expect(problems({ ...good, check: { kind: "artist-album", artistId: 0, artist: "X" } })).toContain("check has no artist id");
  });

  it("catches duplicate ids across a pack", () => {
    expect(packProblems([good, good])).toContain("duplicate ids: pop-c-songs-x");
  });
});

describe("daily pick", () => {
  const pool: Prompt[] = Array.from({ length: 30 }, (_, i) => ({ id: `p${i}`, text: `Prompt ${i}`, answers: [{ name: "A", tier: "holy-grail" }] }));

  it("deals seven different prompts, the same ones all day", () => {
    const today = dailyPrompts("general", pool, "2026-12-04");
    expect(new Set(today.map((p) => p.id)).size).toBe(ROUNDS);
    expect(dailyPrompts("general", pool, "2026-12-04").map((p) => p.id)).toEqual(today.map((p) => p.id));
  });
});
