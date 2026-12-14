import { describe, expect, it } from "vitest";
import { ANY_NUMBER, findWord, hasWord } from "@/lib/words";
import { THEMES } from "../scripts/generate/lib/select.mts";

describe("title words", () => {
  it("matches whole words only, case and accents aside", () => {
    expect(hasWord("Heartless", "heart")).toBe(false);
    expect(hasWord("Cold Heart", "heart")).toBe(true);
    expect(hasWord("BLUE", "blue")).toBe(true);
  });

  it("matches a place of more than one word", () => {
    expect(hasWord("Empire State of Mind (New York)", "new york")).toBe(true);
    expect(hasWord("A New Day Has Come", "new york")).toBe(false);
  });

  it("takes # as any number in digits", () => {
    expect(hasWord("7 Rings", ANY_NUMBER)).toBe(true);
    expect(hasWord("24/7", ANY_NUMBER)).toBe(true);
    expect(hasWord("Blink-182 Live", ANY_NUMBER)).toBe(true);
    expect(hasWord("Seven Nation Army", ANY_NUMBER)).toBe(false);
  });

  it("finds the first word a title has", () => {
    expect(findWord("Lavender Haze", THEMES.color.words)).toBe("lavender");
    expect(findWord("Rain on Me", THEMES.weather.words)).toBe("rain");
    expect(findWord("Seven Nation Army", THEMES.number.words)).toBe("seven");
    expect(findWord("Party in the U.S.A.", THEMES.place.words)).toBeNull();
    expect(findWord("Redneck Woman", THEMES.color.words)).toBeNull();
  });

  it("keeps every theme's words lowercase and unique, so the judge and the build agree", () => {
    for (const [id, t] of Object.entries(THEMES)) {
      expect(t.words.length, id).toBeGreaterThan(5);
      expect(new Set(t.words).size, id).toBe(t.words.length);
      for (const w of t.words) expect(w, id).toBe(w.toLowerCase());
    }
  });
});
