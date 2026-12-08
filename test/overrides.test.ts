import { describe, expect, it } from "vitest";
import type { Prompt } from "@/data/types";
import { applyOverrides, OVERRIDES } from "../scripts/generate/lib/overrides.mts";
import { problems } from "../scripts/generate/lib/validate.mts";

const gaga: Prompt = {
  id: "pop-c-albums-lady-gaga",
  text: "Name an album by Lady Gaga",
  check: { kind: "artist-album", artistId: 75491, artist: "Lady Gaga" },
  answers: [
    { name: "Chromatica", tier: "radio-edit" },
    { name: "Harlequin", tier: "album-track" },
    { name: "The Fame", tier: "holy-grail" },
  ],
};

describe("hand overrides", () => {
  it("moves the Holy Grail and keeps exactly one", () => {
    const out = applyOverrides(gaga);
    expect(out.answers.find((a) => a.name === "The Fame")?.tier).toBe("radio-edit");
    expect(out.answers.find((a) => a.name === "Harlequin")?.tier).toBe("holy-grail");
    expect(problems(out)).toEqual([]);
  });

  it("demotes the old grail when only the new one is named", () => {
    const out = applyOverrides(gaga, { Harlequin: "holy-grail" });
    expect(out.answers.find((a) => a.name === "The Fame")?.tier).toBe("album-track");
  });

  it("leaves other prompts and the input alone", () => {
    const other = { ...gaga, id: "pop-c-albums-someone" };
    expect(applyOverrides(other)).toBe(other);
    applyOverrides(gaga);
    expect(gaga.answers[2].tier).toBe("holy-grail");
  });

  it("fails loudly on an answer the prompt doesn't have", () => {
    expect(() => applyOverrides(gaga, { "Born This Way": "b-side" })).toThrow(/matches no answer/);
  });

  it("only names known prompts", () => {
    expect(Object.keys(OVERRIDES).every((id) => /^(general|hiphop|pop)-c-/.test(id))).toBe(true);
  });
});
