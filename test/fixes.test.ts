import { describe, expect, it } from "vitest";
import type { Prompt } from "@/data/types";
import { cleanTitle, editionless, firstYear, parseNumberOnes } from "../scripts/generate/lib/catalog.mts";
import { applyFixes, type Fix } from "../scripts/generate/lib/fixes.mts";
import { creditChunks, smallListTiers, titleWords } from "../scripts/generate/lib/select.mts";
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
const fix = (f: Partial<Fix> & { answer: string }): Fix => ({ prompt_id: gaga.id, tier: null, aliases: [], remove: false, ...f });
const tier = (p: Prompt, name: string) => p.answers.find((a) => a.name === name)?.tier;

describe("hand fixes", () => {
  it("moves the Holy Grail and keeps exactly one", () => {
    const { prompt } = applyFixes(gaga, [fix({ answer: "The Fame", tier: "radio-edit" }), fix({ answer: "Harlequin", tier: "holy-grail" })]);
    expect(tier(prompt, "The Fame")).toBe("radio-edit");
    expect(tier(prompt, "Harlequin")).toBe("holy-grail");
    expect(problems(prompt)).toEqual([]);
  });

  it("demotes the old grail when only the new one is named", () => {
    const { prompt } = applyFixes(gaga, [fix({ answer: "Harlequin", tier: "holy-grail" })]);
    expect(tier(prompt, "The Fame")).toBe("album-track");
  });

  it("moves the Staff Pick and keeps exactly one", () => {
    const { prompt } = applyFixes(gaga, [fix({ answer: "Chromatica", tier: "staff-pick" }), fix({ answer: "Harlequin", tier: "staff-pick" })]);
    expect(tier(prompt, "Harlequin")).toBe("staff-pick");
    expect(tier(prompt, "Chromatica")).toBe("album-track");
  });

  it("adds an answer the data misses, and removes one it wrongly has", () => {
    const { prompt } = applyFixes(gaga, [fix({ answer: "Mayhem", tier: "radio-edit" }), fix({ answer: "Chromatica", remove: true })]);
    expect(prompt.answers.map((a) => a.name)).toEqual(["Harlequin", "The Fame", "Mayhem"]);
  });

  it("gives the grail to the last answer when the fix removes it", () => {
    const { prompt } = applyFixes(gaga, [fix({ answer: "The Fame", remove: true })]);
    expect(tier(prompt, "Harlequin")).toBe("holy-grail");
    expect(problems(prompt)).toEqual([]);
  });

  it("adds '*' aliases wherever the answer is, and nothing where it isn't", () => {
    const fame = fix({ prompt_id: "*", answer: "the fame", aliases: ["Gaga Fame", "The Fame"] });
    const { prompt, unused } = applyFixes(gaga, [fame, fix({ prompt_id: "*", answer: "Thriller", aliases: ["Thrill"] })]);
    expect(prompt.answers.find((a) => a.name === "The Fame")?.aliases).toEqual(["Gaga Fame"]);
    expect(prompt.answers).toHaveLength(3);
    expect(unused).toEqual([]);
  });

  it("reports fixes that found nothing, and leaves other prompts and the input alone", () => {
    const stale = fix({ answer: "Born This Way", aliases: ["BTW"] });
    expect(applyFixes(gaga, [stale]).unused).toEqual([stale]);
    const other = { ...gaga, id: "pop-c-albums-someone" };
    expect(applyFixes(other, [fix({ answer: "Harlequin", tier: "holy-grail" })]).prompt).toBe(other);
    expect(gaga.answers[2].tier).toBe("holy-grail");
  });
});

describe("selection helpers", () => {
  it("splits featured credits for sure and lists only as a fallback", () => {
    expect(creditChunks("Missy Elliott featuring Nas, Eve and Q-Tip")).toEqual({
      whole: ["Missy Elliott", "Nas, Eve and Q-Tip"],
      parts: [["Missy Elliott"], ["Nas", "Eve", "Q-Tip"]],
    });
    expect(creditChunks("Macklemore & Ryan Lewis").whole).toEqual(["Macklemore & Ryan Lewis"]);
  });

  it("keeps the title words that carry meaning", () => {
    expect(titleWords("Shake It Off")).toEqual(["shake"]);
    expect(titleWords("I Knew You Were Trouble (Taylor's Version)")).toEqual(["knew", "trouble"]);
  });

  it("tiers a short member list with one grail", () => {
    expect(smallListTiers(3)).toEqual(["radio-edit", "staff-pick", "holy-grail"]);
    const five = smallListTiers(5);
    expect(five.filter((t) => t === "holy-grail")).toHaveLength(1);
    expect(five[0]).toBe("radio-edit");
    for (let n = 3; n <= 10; n++) expect(smallListTiers(n).filter((t) => t === "staff-pick")).toHaveLength(1);
  });
});

describe("number-one albums", () => {
  const page = `{| class="wikitable"
|+Key
|}
{| class="wikitable sortable plainrowheaders"
! scope=col| Issue date
! scope=col| Album
! scope=col| Artist(s)
! scope=col| Units
|-
! scope="row" | {{dts|January 2}}
|bgcolor=#FFFF99 rowspan="2"|''[[25 (Adele album)|25]]'' {{dagger}}
| rowspan="2"|[[Adele]]
| 825,000
|<ref>{{cite web|url=https://www.example.com}}</ref>
|-
! scope="row" | {{dts|January 9}}
| 1,160,000
|-
! scope="row" | {{dts|January 16}}
|style="text-align: center;"|''[[Up! (album)|Up!]]''
|style="text-align: center;"|{{Sortname|Shania|Twain}}
| 459,000
|-
! scope="row" | {{dts|January 23}}
| ''[[8 Mile: Music from and Inspired by the Motion Picture|8 Mile]]''
| Soundtrack
| 313,000
|}`;

  it("reads one entry per album, through rowspans, sort names and cell styles", () => {
    expect(parseNumberOnes(page)).toEqual([
      { name: "25", artists: "Adele" },
      { name: "Up!", artists: "Shania Twain" },
      { name: "8 Mile", artists: "Soundtrack" },
    ]);
  });

  it("is empty without the table", () => {
    expect(parseNumberOnes("no table here")).toEqual([]);
  });
});

describe("a song's first year", () => {
  const album = (title: string, release_date: string, record_type = "album") => ({ id: 1, title, release_date, record_type });

  it("is the earliest of its versions", () => {
    expect(firstYear([{ tags: "", album: album("Deluxe", "2016-05-01") }, { tags: "", album: album("Lemonade", "2016-04-23") }, { tags: "", album: album("Single", "2015-12-01", "single") }])).toBe(2015);
  });

  it("ignores compilations, which date the collection", () => {
    expect(firstYear([{ tags: "", album: album("Greatest Hits", "2004-01-01") }, { tags: "", album: album("Hits", "2010-01-01", "compile") }])).toBeNull();
    expect(firstYear([{ tags: "", album: album("The Very Best Of", "2002-01-01") }, { tags: "", album: album("Moondance", "2001-03-01") }])).toBe(2001);
  });

  it("ignores remasters, which date the reissue", () => {
    expect(firstYear([{ tags: " (2013 Remaster)", album: album("Hotel California", "2013-01-01") }])).toBeNull();
    expect(firstYear([{ tags: "", album: album("Fallen (20th Anniversary Edition)", "2023-01-01") }, { tags: "", album: album("Fallen", "2003-03-04") }])).toBe(2003);
  });
});

describe("album editions", () => {
  it("strips an edition tag, trailing period and all", () => {
    expect(editionless("DAMN. COLLECTORS EDITION.")).toBe("DAMN.");
    expect(editionless("1989 Deluxe")).toBe("1989");
    expect(editionless("Lemonade")).toBe("Lemonade");
  });
});

describe("song titles", () => {
  it("strips a dash-suffixed performance tag so the variant filter sees it", () => {
    expect(cleanTitle("God Is Fair, Sexy Nasty (feat. Kendrick Lamar) - Live")).toBe("God Is Fair, Sexy Nasty");
    expect(cleanTitle("Yellow - Live at Glastonbury")).toBe("Yellow");
    expect(cleanTitle("Stay - Acoustic")).toBe("Stay");
    expect(cleanTitle("Mr. Brightside - Demo")).toBe("Mr. Brightside");
  });

  it("leaves titles that only contain the words alone", () => {
    expect(cleanTitle("Live While We're Young")).toBe("Live While We're Young");
    expect(cleanTitle("Hold On, We're Going Home")).toBe("Hold On, We're Going Home");
    expect(cleanTitle("Live Your Life")).toBe("Live Your Life");
  });
});
