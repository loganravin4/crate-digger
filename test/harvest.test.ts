import { describe, expect, it } from "vitest";
import type { Prompt } from "@/data/types";
import { harvest, type Verdict } from "../scripts/generate/lib/harvest.mts";
import { problems } from "../scripts/generate/lib/validate.mts";

const prompt: Prompt = {
  id: "pop-c-songs-taylor-swift",
  text: "Name a song by Taylor Swift",
  check: { kind: "artist-track", artistId: 12246, artist: "Taylor Swift" },
  answers: [
    { name: "Shake It Off", tier: "radio-edit" },
    { name: "cardigan", aliases: ["Cardigan Song"], tier: "staff-pick" },
    { name: "the lakes", tier: "holy-grail" },
  ],
};

const v = (name: string, over: Partial<Verdict> = {}): Verdict => ({ name, tier: "b-side", aliases: [], source: "catalog", hits: 1, ...over });

describe("harvesting confirmed answers", () => {
  it("adds a Deezer-backed answer after one ask, at the judge's tier", () => {
    const { prompt: next, added } = harvest(prompt, [v("Hits Different", { tier: "album-track" })]);
    expect(added).toEqual([{ name: "Hits Different", tier: "album-track" }]);
    expect(next.answers).toHaveLength(4);
    expect(problems(next)).toEqual([]);
  });

  it("waits for a model's answer to be asked twice", () => {
    expect(harvest(prompt, [v("Long Live", { source: "llm" })]).added).toEqual([]);
    expect(harvest(prompt, [v("Long Live", { source: "llm", hits: 2 })]).added).toHaveLength(1);
  });

  it("adds up asks across spellings of one answer", () => {
    const { added } = harvest(prompt, [v("Long Live", { source: "llm" }), v("long live!", { source: "llm", aliases: ["LL"] })]);
    expect(added).toEqual([{ name: "Long Live", aliases: ["LL"], tier: "b-side" }]);
  });

  it("skips answers the list already has, by name or alias", () => {
    expect(harvest(prompt, [v("Shake it off"), v("cardigan song")]).added).toEqual([]);
  });

  it("keeps a harvested answer out of Radio Edit and Holy Grail", () => {
    const { added } = harvest(prompt, [v("Mine", { tier: "radio-edit" }), v("Ours", { tier: "holy-grail" })]);
    expect(added.map((a) => a.tier)).toEqual(["album-track", "white-label"]);
  });

  it("leaves one Staff Pick on a list that had several", () => {
    const old: Prompt = { ...prompt, answers: [...prompt.answers, { name: "august", tier: "staff-pick" }] };
    const { prompt: next } = harvest(old, [v("Hits Different")]);
    expect(next.answers.filter((x) => x.tier === "staff-pick").map((x) => x.name)).toEqual(["cardigan"]);
    expect(problems(next)).toEqual([]);
  });

  it("ignores rows with an unknown tier", () => {
    expect(harvest(prompt, [v("Mine", { tier: "gold" })]).added).toEqual([]);
  });
});
