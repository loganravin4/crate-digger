#!/usr/bin/env node
// Builds the curated packs from Deezer and writes them to the prompts table in Neon: song and album
// prompts about mainstream acts from 2000 on, ranked by plays, plus hand-made member lists and
// year-end hits. Answers past each prompt's curated list are its tail (they score White Label).
//
//   node --env-file=.env.local scripts/generate/deezer.mts              rebuild every pack
//   node --env-file=.env.local scripts/generate/deezer.mts --pack pop   one pack
//   node --env-file=.env.local scripts/generate/deezer.mts --kind albums  only album prompts, in place
//   node scripts/generate/deezer.mts --only "Taylor Swift"              spot check, writes nothing
//   node scripts/generate/deezer.mts --dry-run                          to scripts/generate/out/curated-<pack>.json
//
// A full pack rebuild retires the pack's curated prompts it no longer makes. Prompts in deals up to
// tomorrow are never changed. Deezer replies are cached in scripts/generate/.cache/deezer for two weeks.

import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import type { Answer, Check, Prompt } from "../../src/data/types.ts";
import { artistReleases, type Release, artistSongs, autoAliases, cleanTitle, deezerStats, resolveArtist, yearEndHits } from "./lib/catalog.mts";
import { openDb, writeCurated } from "./lib/db.mts";
import { packProblems } from "./lib/validate.mts";
import { applyOverrides } from "./lib/overrides.mts";
import { normalize } from "./lib/wiki.mts";
import { assignTiers } from "./tier.mts";
import { PACK_IDS, type Pack, type TierId } from "./lib/types.mts";

const { values: opt } = parseArgs({ options: { pack: { type: "string" }, only: { type: "string" }, kind: { type: "string" }, "dry-run": { type: "boolean" } } });
const root = path.resolve(import.meta.dirname, "../..");
const outDir = path.join(import.meta.dirname, "out");
const log = (...a: unknown[]) => console.error(...a);

const CAP = 250; // curated answers per prompt; the rest ship as a tail, fetched only when needed
const ALIASES_FOR = 80;
const SONG_GRAIL_FLOOR = 100_000; // Deezer rank: a deep cut people still play
const SONG_RULE = "Lead or featured artist";
const ALBUM_RULE = "Albums, EPs, and mixtapes count";
const YEAR_RULE = "A big song released or charting that year";

type Member = [name: string, tier: TierId, aliases?: string[]];
type Spec =
  | { kind: "songs"; artist: string }
  | { kind: "albums"; artist: string }
  | { kind: "members"; group: string; members: Member[] }
  | { kind: "year"; year: number };

const songs = (...artists: string[]): Spec[] => artists.map((artist) => ({ kind: "songs", artist }));
const albums = (...artists: string[]): Spec[] => artists.map((artist) => ({ kind: "albums", artist }));
const years = (...ys: number[]): Spec[] => ys.map((year) => ({ kind: "year", year }));

const MEMBERS: Record<string, Member[]> = {
  BTS: [
    ["Jungkook", "radio-edit", ["Jeon Jungkook", "Jung Kook", "JK"]],
    ["V", "radio-edit", ["Kim Taehyung", "Taehyung", "Tae"]],
    ["Jimin", "radio-edit", ["Park Jimin"]],
    ["RM", "staff-pick", ["Kim Namjoon", "Namjoon", "Rap Monster"]],
    ["Suga", "album-track", ["Min Yoongi", "Yoongi", "Agust D"]],
    ["Jin", "album-track", ["Kim Seokjin", "Seokjin"]],
    ["J-Hope", "holy-grail", ["Jung Hoseok", "Hoseok"]],
  ],
  "One Direction": [
    ["Harry Styles", "radio-edit", ["Harry"]],
    ["Zayn Malik", "radio-edit", ["Zayn"]],
    ["Liam Payne", "radio-edit", ["Liam"]],
    ["Niall Horan", "album-track", ["Niall"]],
    ["Louis Tomlinson", "holy-grail", ["Louis"]],
  ],
  BLACKPINK: [
    ["Lisa", "radio-edit", ["Lalisa Manobal", "Lalisa"]],
    ["Jennie", "radio-edit", ["Jennie Kim", "Kim Jennie"]],
    ["Rosé", "staff-pick", ["Roseanne Park", "Park Chaeyoung", "Rosie"]],
    ["Jisoo", "holy-grail", ["Kim Jisoo"]],
  ],
  "Fifth Harmony": [
    ["Camila Cabello", "radio-edit", ["Camila"]],
    ["Normani", "staff-pick", ["Normani Kordei", "Normani Hamilton"]],
    ["Lauren Jauregui", "album-track", ["Lauren"]],
    ["Dinah Jane", "b-side", ["Dinah", "Dinah Jane Hansen"]],
    ["Ally Brooke", "holy-grail", ["Ally", "Allyson Brooke Hernandez"]],
  ],
  "Little Mix": [
    ["Perrie Edwards", "radio-edit", ["Perrie"]],
    ["Jesy Nelson", "staff-pick", ["Jesy"]],
    ["Jade Thirlwall", "album-track", ["Jade"]],
    ["Leigh-Anne Pinnock", "holy-grail", ["Leigh-Anne", "Leigh Anne"]],
  ],
  "the Jonas Brothers": [
    ["Nick Jonas", "radio-edit", ["Nick"]],
    ["Joe Jonas", "radio-edit", ["Joe"]],
    ["Kevin Jonas", "holy-grail", ["Kevin"]],
  ],
  "Destiny's Child": [
    ["Beyoncé", "radio-edit", ["Beyoncé Knowles", "Beyonce Knowles-Carter"]],
    ["Kelly Rowland", "radio-edit", ["Kelly"]],
    ["Michelle Williams", "staff-pick", ["Michelle"]],
    ["LeToya Luckett", "b-side", ["LeToya"]],
    ["LaTavia Roberson", "white-label", ["LaTavia"]],
    ["Farrah Franklin", "holy-grail", ["Farrah"]],
  ],
  Migos: [
    ["Offset", "radio-edit"],
    ["Quavo", "radio-edit"],
    ["Takeoff", "holy-grail"],
  ],
  "the Black Eyed Peas": [
    ["will.i.am", "radio-edit", ["Will I Am", "William Adams"]],
    ["Fergie", "radio-edit", ["Stacy Ferguson", "Fergie Ferguson"]],
    ["apl.de.ap", "staff-pick", ["Apl de Ap", "Allan Pineda"]],
    ["Taboo", "album-track", ["Jaime Gomez"]],
    ["J. Rey Soul", "b-side", ["J Rey Soul", "Jessica Reynoso"]],
    ["Kim Hill", "holy-grail"],
  ],
  "Linkin Park": [
    ["Chester Bennington", "radio-edit", ["Chester"]],
    ["Mike Shinoda", "radio-edit", ["Mike", "Shinoda"]],
    ["Joe Hahn", "staff-pick", ["Mr. Hahn"]],
    ["Brad Delson", "album-track", ["Brad"]],
    ["Rob Bourdon", "b-side", ["Rob"]],
    ["Dave Farrell", "b-side", ["Phoenix", "Dave \"Phoenix\" Farrell"]],
    ["Emily Armstrong", "staff-pick", ["Emily"]],
    ["Colin Brittain", "white-label", ["Colin"]],
    ["Mark Wakefield", "holy-grail"],
  ],
  Coldplay: [
    ["Chris Martin", "radio-edit", ["Chris"]],
    ["Jonny Buckland", "staff-pick", ["Jonny", "Johnny Buckland"]],
    ["Will Champion", "album-track", ["Will"]],
    ["Guy Berryman", "holy-grail", ["Guy"]],
    ["Phil Harvey", "white-label"],
  ],
};
const members = (...groups: string[]): Spec[] => groups.map((group) => ({ kind: "members", group, members: MEMBERS[group] }));

const SPECS: Record<Pack, Spec[]> = {
  general: [
    ...songs("Taylor Swift", "Drake", "Beyoncé", "Bruno Mars", "Ed Sheeran", "Coldplay", "Imagine Dragons", "Bad Bunny", "Adele", "Linkin Park", "The Killers",
      "Arctic Monkeys", "Morgan Wallen", "Daft Punk", "Paramore", "Fall Out Boy", "Avicii", "Calvin Harris"),
    ...albums("Coldplay", "Linkin Park", "Beyoncé"),
    ...members("the Black Eyed Peas", "Linkin Park", "Coldplay"),
    ...years(2003, 2008, 2011, 2014, 2017, 2020, 2023),
  ],
  hiphop: [
    ...songs("Drake", "Kendrick Lamar", "Kanye West", "Travis Scott", "J. Cole", "Lil Wayne", "Nicki Minaj", "Eminem", "50 Cent", "Missy Elliott", "Nelly",
      "Future", "Lil Baby", "Metro Boomin", "Megan Thee Stallion", "Childish Gambino", "Mac Miller", "Juice WRLD", "A$AP Rocky", "Tyler, The Creator",
      "Cardi B", "SZA", "Usher", "Pharrell Williams"),
    ...albums("Drake", "Kanye West", "Lil Wayne", "J. Cole"),
    ...members("Migos", "Destiny's Child"),
  ],
  pop: [
    ...songs("Taylor Swift", "Ariana Grande", "Billie Eilish", "The Weeknd", "Dua Lipa", "Olivia Rodrigo", "Lady Gaga", "Katy Perry", "Justin Bieber",
      "Harry Styles", "Sabrina Carpenter", "Miley Cyrus", "Selena Gomez", "Lana Del Rey", "Rihanna", "Post Malone", "Doja Cat", "Chappell Roan", "BTS",
      "BLACKPINK", "One Direction"),
    ...albums("Taylor Swift", "Lady Gaga", "Ariana Grande", "Katy Perry"),
    ...members("BTS", "One Direction", "BLACKPINK", "Fifth Harmony", "Little Mix", "the Jonas Brothers"),
  ],
};

// What players type for the big ones that normalize() and autoAliases() don't reach. Keyed by normalized answer.
const ALIASES: Record<string, string[]> = {
  weareneverevergettingbacktogether: ["Never Ever Getting Back Together"],
  realslimshady: ["Slim Shady"],
  msjackson: ["Miss Jackson"],
  mrbrightside: ["Mister Brightside"],
  thankunext: ["Thank You Next"],
  "24kmagic": ["24 Karat Magic"],
  goodkidmaadcity: ["Good Kid Mad City", "GKMC"],
  marshallmatherslp: ["MMLP"],
  marshallmatherslp2: ["MMLP2"],
  mybeautifuldarktwistedfantasy: ["MBDTF"],
  topimpabutterfly: ["TPAB"],
  ifyourereadingthisitstoolate: ["IYRTITL"],
  "2014foresthillsdrive": ["Forest Hills Drive"],
  wap: ["Wet Ass Pussy"],
};

// Curated ids carry "c-" so they never meet generated ids (<pack>-<template>-<slug>) or the retired general-01 style.
const slug = (s: string) =>
  s
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/\$/g, "s")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

type Ranked = { name: string; views: number; fits: boolean; aliases?: string[] };

/** Tiers over the whole ranked list, exactly one Holy Grail, then the curated part and the tail. */
function finish(id: string, ranked: Ranked[], grailFloor: number, tiers?: TierId[]): { answers: Answer[]; tail: string[]; grail: string; radio: string[] } {
  const answers = tiers ? ranked.map((a, i) => ({ ...a, tier: tiers[i] })) : assignTiers(id, ranked, undefined, { grailFloor }).answers;
  if (!answers.some((a) => a.tier === "holy-grail")) {
    // Nothing deep enough in the bottom quarter: take the deepest fitting answer from the bottom half.
    const half = answers.slice(Math.floor(answers.length / 2)).filter((a) => a.fits && a.views >= grailFloor && a.name.length >= 3);
    const pick = half.at(-1) ?? answers.filter((a) => a.fits).at(-1) ?? answers.at(-1);
    if (pick) pick.tier = "holy-grail";
  }
  const taken = new Set(answers.map((a) => normalize(a.name)));
  const curated: Answer[] = [];
  const tail: string[] = [];
  answers.forEach((a, i) => {
    const keep = a.tier === "holy-grail" || (a.tier !== "white-label" && curated.length < CAP);
    if (!keep) return void tail.push(a.name);
    const extra = i < ALIASES_FOR ? [...(a.aliases ?? []), ...autoAliases(a.name), ...(ALIASES[normalize(a.name)] ?? [])] : [];
    const aliases = extra.filter((x) => {
      const k = normalize(x);
      if (!k || taken.has(k)) return false;
      taken.add(k);
      return true;
    });
    curated.push({ name: a.name, ...(aliases.length ? { aliases } : {}), tier: a.tier });
  });
  return {
    answers: curated,
    tail,
    grail: answers.find((a) => a.tier === "holy-grail")?.name ?? "",
    radio: answers.filter((a) => a.tier === "radio-edit").map((a) => a.name),
  };
}

/**
 * An artist has a dozen or so albums, too few for percentile bands: the last few would land in White
 * Label though fans know them all ("folklore" did). Ranks by followers and by how known the songs
 * are together, keeps studio albums at B-Side or better, and drops side releases few people follow
 * (a 1,300-fan single collection made the Taylor Swift list).
 */
function albumTiers(releases: Release[]): { order: Release[]; tiers: TierId[] } {
  const studioFans = releases.filter((r) => r.studio).map((r) => r.fans).sort((a, b) => a - b);
  const median = studioFans[Math.floor(studioFans.length / 2)] ?? 0;
  const kept = releases.filter((r) => r.studio || r.fans >= median * 0.1);
  const place = (key: (r: Release) => number) => new Map([...kept].sort((a, b) => key(b) - key(a)).map((r, i) => [r, i]));
  const byFans = place((r) => r.fans);
  const bySongs = place((r) => r.score);
  const order = [...kept].sort((a, b) => byFans.get(a)! + bySongs.get(a)! - (byFans.get(b)! + bySongs.get(b)!) || b.score - a.score);
  const n = order.length;
  const staff = 3 + Math.ceil((n - 3) * 0.35);
  const album = 3 + Math.ceil((n - 3) * 0.7);
  const tiers = order.map((r, i): TierId => {
    if (i < 3) return "radio-edit";
    if (i < staff) return "staff-pick";
    if (i < album) return "album-track";
    return r.studio || r.fans >= median * 0.25 ? "b-side" : "white-label";
  });
  // The grail is the least known studio album in the bottom half: a real album few would think of.
  let grail = -1;
  order.forEach((r, i) => {
    if (r.studio && i >= n / 2) grail = i;
  });
  if (grail < 0) grail = n - 1;
  tiers[grail] = "holy-grail";
  return { order, tiers };
}

type Built = { prompt: Prompt; tail: string[]; note: string };

async function build(pack: Pack, spec: Spec): Promise<Built | null> {
  if (spec.kind === "members") {
    const id = `${pack}-c-members-${slug(spec.group)}`;
    const answers: Answer[] = spec.members.map(([name, tier, aliases]) => ({ name, ...(aliases?.length ? { aliases } : {}), tier }));
    const check: Check = { kind: "open" };
    return { prompt: { id, text: `Name a member of ${spec.group}`, rule: "Past or present members", check, answers }, tail: [], note: `${answers.length} members` };
  }

  if (spec.kind === "year") {
    const id = `${pack}-c-hits-${spec.year}`;
    const hits = await yearEndHits(spec.year);
    if (!hits.length) return log(`  ✗ ${spec.year}: year-end table didn't parse`), null;
    const seen = new Set<string>();
    const ranked: Ranked[] = [];
    for (const h of hits) {
      const name = cleanTitle(h.name);
      const k = normalize(name);
      if (!k || seen.has(k)) continue;
      seen.add(k);
      ranked.push({ name, views: 101 - h.position, fits: true });
    }
    const out = finish(id, ranked, 0);
    const check: Check = { kind: "year-track", year: spec.year };
    return {
      prompt: { id, text: `Name a hit song from ${spec.year}`, rule: YEAR_RULE, check, answers: out.answers },
      tail: out.tail,
      note: `${ranked.length} hits · Radio Edit: ${out.radio.join(", ")} · Holy Grail: ${out.grail}`,
    };
  }

  const artist = await resolveArtist(spec.artist);
  if (!artist) return log(`  ✗ ${spec.artist}: not on Deezer`), null;
  if (normalize(artist.name) !== normalize(spec.artist)) log(`  ! ${spec.artist} resolved to ${artist.name} (${artist.id})`);

  if (spec.kind === "albums") {
    const id = `${pack}-c-albums-${slug(spec.artist)}`;
    const all = (await artistReleases(artist)).filter((r) => r.fans >= 50 || r.studio);
    const studio = all.filter((r) => r.studio).length;
    if (studio < 5) return log(`  ✗ ${spec.artist}: only ${studio} albums`), null;
    const { order: releases, tiers } = albumTiers(all);
    const out = finish(id, releases.map((r) => ({ name: r.name, aliases: r.aliases, views: r.score, fits: r.studio })), 0, tiers);
    const check: Check = { kind: "artist-album", artistId: artist.id, artist: artist.name };
    return {
      prompt: { id, text: `Name an album by ${spec.artist}`, rule: ALBUM_RULE, check, answers: [...out.answers, ...out.tail.map((name) => ({ name, tier: "white-label" as const }))] },
      tail: [],
      note: `${releases.length} releases · Radio Edit: ${out.radio.join(", ")} · Holy Grail: ${out.grail}`,
    };
  }

  const id = `${pack}-c-songs-${slug(spec.artist)}`;
  const list = await artistSongs(artist);
  // A grail has to read as a song: no censored titles, openers or chants.
  const grailable = (s: { name: string; deep: boolean }) => s.deep && !s.name.includes("*") && !/\b(opening|chant|reprise)\b/i.test(s.name);
  const out = finish(id, list.map((s) => ({ name: s.name, views: s.rank, fits: grailable(s) })), SONG_GRAIL_FLOOR);
  const check: Check = { kind: "artist-track", artistId: artist.id, artist: artist.name };
  return {
    prompt: { id, text: `Name a song by ${spec.artist}`, rule: SONG_RULE, check, answers: out.answers },
    tail: out.tail,
    note: `${list.length} songs (${out.answers.length} curated) · Radio Edit: ${out.radio.join(", ")} · Holy Grail: ${out.grail}`,
  };
}

const DRY = opt["dry-run"] || !!opt.only;
const sql = DRY ? null : await openDb();
if (!DRY && !sql) {
  log("Set DATABASE_URL in .env.local, or pass --dry-run.");
  process.exit(1);
}

const packs = PACK_IDS.filter((p) => !opt.pack || p === opt.pack);
for (const pack of packs) {
  log(`\n${pack}`);
  const prompts: Prompt[] = [];
  const tails = new Map<string, string[]>();
  for (const spec of SPECS[pack]) {
    if (opt.only && !("artist" in spec && spec.artist === opt.only)) continue;
    if (opt.kind && spec.kind !== opt.kind) continue;
    const label = "artist" in spec ? `${spec.kind} ${spec.artist}` : spec.kind === "year" ? `year ${spec.year}` : `members ${spec.group}`;
    process.stderr.write(`  ${label}… `);
    const b = await build(pack, spec);
    if (!b) continue;
    log(b.note);
    prompts.push(applyOverrides(b.prompt));
    if (b.tail.length) tails.set(b.prompt.id, b.tail);
  }
  if (opt.only) continue; // a spot check writes nothing
  const issues = packProblems(prompts);
  if (issues.length) {
    log(`  ✗ not written, ${issues.length} problems:\n    ${issues.join("\n    ")}`);
    process.exitCode = 1;
    continue;
  }
  if (!sql) {
    fs.mkdirSync(outDir, { recursive: true });
    const file = path.join(outDir, `curated-${pack}.json`);
    fs.writeFileSync(file, JSON.stringify(prompts.map((p) => ({ ...p, tail: tails.get(p.id) ?? [] })), null, 1) + "\n");
    log(`  dry run: ${prompts.length} prompts in ${path.relative(root, file)}`);
    continue;
  }
  // --kind rebuilds one kind of prompt in place; a full rebuild retires what the pack no longer makes.
  const r = await writeCurated(sql, pack, prompts, tails, { retireOthers: !opt.kind });
  log(`  wrote ${r.written} prompts${r.held.length ? `, held ${r.held.length} in live deals (${r.held.join(", ")})` : ""}${r.retired ? `, retired ${r.retired}` : ""}`);
}
log(`\nDone. ${deezerStats.network} Deezer requests, ${deezerStats.cached} from cache.`);
