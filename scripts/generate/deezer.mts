#!/usr/bin/env node
// Builds the curated packs and writes them to the prompts table in Neon. What they're about comes
// from data (lib/select.mts: Billboard year-end charts, Deezer genres and fans, Wikidata members);
// the answers come from Deezer, ranked by plays. Answers past each prompt's curated list are its tail
// (they score White Label). Hand fixes come from the answer_fixes table (fix.mts).
//
//   node --env-file=.env.local scripts/generate/deezer.mts              rebuild every pack
//   node --env-file=.env.local scripts/generate/deezer.mts --pack pop   one pack
//   node --env-file=.env.local scripts/generate/deezer.mts --kind albums  only album prompts, in place
//   node scripts/generate/deezer.mts --only "Taylor Swift"              spot check, writes nothing
//   node scripts/generate/deezer.mts --select                           print what the data picks, build nothing
//   node scripts/generate/deezer.mts --dry-run                          to scripts/generate/out/curated-<pack>.json
//
// A full pack rebuild retires the pack's curated prompts it no longer makes. Prompts in deals up to
// tomorrow are never changed. Deezer replies are cached in scripts/generate/.cache/deezer for two weeks.

import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import type { Answer, Check, Prompt } from "../../src/data/types.ts";
import { actWordSongs, OFFENSIVE, releasedBefore, artistById, artistReleases, type Release, artistSongs, autoAliases, chartHits, cleanTitle, deezerStats, findWord, wordSongs, yearEndHits } from "./lib/catalog.mts";
import { locked, openDb, writeCurated } from "./lib/db.mts";
import { packProblems } from "./lib/validate.mts";
import { applyFixes, loadFixes } from "./lib/fixes.mts";
import { type Act, type Member, select, SINCE, THEMES, type ThemeId } from "./lib/select.mts";
import { normalize } from "./lib/wiki.mts";
import { assignTiers } from "./tier.mts";
import { PACK_IDS, type Pack, type TierId } from "./lib/types.mts";

const { values: opt } = parseArgs({ options: { pack: { type: "string" }, only: { type: "string" }, kind: { type: "string" }, "dry-run": { type: "boolean" }, select: { type: "boolean" } } });
const root = path.resolve(import.meta.dirname, "../..");
const outDir = path.join(import.meta.dirname, "out");
const log = (...a: unknown[]) => console.error(...a);

const CAP = 250; // curated answers per prompt; the rest ship as a tail, fetched only when needed
const ALIASES_FOR = 80;
const SONG_GRAIL_FLOOR = 100_000; // Deezer rank: a deep cut people still play
const SONG_RULE = "Lead or featured artist";
const ALBUM_RULE = "Albums, EPs, and mixtapes count";
const YEAR_RULE = "A big song released or charting that year";
const WORD_RULE = `The whole word, in a song from ${SINCE} on`;
const WORD_MIN = 40; // fewer dated titles than this makes too thin a crate

type Spec =
  | { kind: "songs"; act: Act }
  | { kind: "albums"; act: Act }
  | { kind: "members"; act: Act; members: Member[] }
  | { kind: "year"; year: number }
  | { kind: "word"; word: string; acts: number[] }
  | { kind: "theme"; theme: ThemeId; acts: number[] };

/** Every pack's prompts, as the data picks them. Each word and year belongs to one pack, so no two packs deal the same prompt. */
async function specs(): Promise<Record<Pack, Spec[]>> {
  const s = await select(log);
  const out = {} as Record<Pack, Spec[]>;
  // Every act with a song prompt: their own catalogs are the word crates' long tail.
  const acts = [...new Set(PACK_IDS.flatMap((p) => s.songs[p].map((a) => a.id)))];
  for (const pack of PACK_IDS)
    out[pack] = [
      ...s.songs[pack].map((act): Spec => ({ kind: "songs", act })),
      ...s.albums[pack].map((act): Spec => ({ kind: "albums", act })),
      ...s.groups[pack].map((g): Spec => ({ kind: "members", act: g.act, members: g.members })),
      ...(pack === "general" ? s.years.map((year): Spec => ({ kind: "year", year })) : []),
      ...s.words[pack].map((word): Spec => ({ kind: "word", word, acts })),
      ...s.themes[pack].map((theme): Spec => ({ kind: "theme", theme, acts })),
    ];
  return out;
}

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
    const extra = i < ALIASES_FOR ? [...(a.aliases ?? []), ...autoAliases(a.name)] : [];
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
    const id = `${pack}-c-members-${slug(spec.act.name)}`;
    const answers: Answer[] = spec.members.map(([name, tier, aliases]) => ({ name, ...(aliases?.length ? { aliases } : {}), tier }));
    const check: Check = { kind: "open" };
    return { prompt: { id, text: `Name a member of ${spec.act.name}`, rule: "Past or present members", check, answers }, tail: [], note: `${answers.length} members` };
  }

  if (spec.kind === "word" || spec.kind === "theme") {
    // A word prompt is a theme of one word; a theme ("a color") is any of its words.
    const words: readonly string[] = spec.kind === "word" ? [spec.word] : THEMES[spec.theme].words;
    const what = spec.kind === "word" ? `"${spec.word}"` : spec.theme;
    const id = spec.kind === "word" ? `${pack}-c-word-${slug(spec.word)}` : `${pack}-c-theme-${spec.theme}`;
    // Year-end hits with the word lead, best placed first: Deezer's search ranks a lot of filler above them.
    const charting = (await chartHits())
      // The same titles every other prompt leaves out.
      .filter((h) => h.year >= SINCE && findWord(cleanTitle(h.name), words) && !OFFENSIVE.test(h.name))
      .sort((a, b) => a.position - b.position || b.year - a.year);
    // Charting since 2000 isn't coming out since 2000: "Last Christmas" is from 1984.
    const old = await Promise.all(charting.map((h) => releasedBefore(h.name, h.artists, SINCE)));
    const charted = charting.filter((_, i) => !old[i]);
    if (old.some(Boolean)) log(`    older than ${SINCE}: ${charting.filter((_, i) => old[i]).map((h) => h.name).join(", ")}`);
    const seen = new Set<string>();
    const ranked: Ranked[] = [];
    for (const h of charted) {
      const name = cleanTitle(h.name);
      if (seen.has(normalize(name))) continue;
      seen.add(normalize(name));
      ranked.push({ name, views: 10_000_000 - h.position, fits: true });
    }
    const chartedN = ranked.length;
    // Then the picked acts' own songs, dated by first release; then, for one word, Deezer's search for the rest.
    const searched = spec.kind === "word" ? await wordSongs(spec.word, SINCE) : [];
    for (const s of [...(await actWordSongs(words, SINCE, spec.acts)), ...searched]) {
      if (seen.has(normalize(s.name))) continue;
      seen.add(normalize(s.name));
      ranked.push({ name: s.name, views: s.rank, fits: true });
    }
    const list = ranked;
    // Deezer's long tail has posse cuts and filler, so the grail is the deepest year-end hit past the
    // Radio Edits (tier.mts gives those to the top 3 to 8): a real hit few remember.
    const radioN = Math.max(3, Math.min(8, Math.round(list.length * 0.06)));
    const deep = new Set(ranked.slice(radioN, chartedN).map((r) => r.name));
    if (deep.size) for (const r of ranked) r.fits = deep.has(r.name);
    if (list.length < WORD_MIN) return log(`  ✗ ${what}: only ${list.length} songs from ${SINCE} on`), null;
    const out = finish(id, list, SONG_GRAIL_FLOOR);
    if (spec.kind === "theme") {
      const t = THEMES[spec.theme];
      const check: Check = { kind: "theme-track", theme: t.label.replace(/^(a|an|something in the) /, ""), words: [...t.words], since: SINCE };
      const some = t.words.filter((w) => w !== "#").slice(0, 3).map((w) => w[0].toUpperCase() + w.slice(1));
      return {
        prompt: { id, text: `Name a song with ${t.label} in the title`, rule: `${some.join(", ")}… in a song from ${SINCE} on`, check, answers: out.answers },
        tail: out.tail,
        note: `${list.length} songs · Radio Edit: ${out.radio.join(", ")} · Holy Grail: ${out.grail}`,
      };
    }
    const check: Check = { kind: "word-track", word: spec.word, since: SINCE };
    return {
      prompt: { id, text: `Name a song with "${spec.word}" in the title`, rule: WORD_RULE, check, answers: out.answers },
      tail: out.tail,
      note: `${list.length} songs · Radio Edit: ${out.radio.join(", ")} · Holy Grail: ${out.grail}`,
    };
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

  const artist = await artistById(spec.act.id);
  if (!artist) return log(`  ✗ ${spec.act.name}: not on Deezer`), null;

  if (spec.kind === "albums") {
    const id = `${pack}-c-albums-${slug(artist.name)}`;
    const all = (await artistReleases(artist)).filter((r) => r.fans >= 50 || r.studio);
    const studio = all.filter((r) => r.studio).length;
    if (studio < 5) return log(`  ✗ ${artist.name}: only ${studio} albums`), null;
    const { order: releases, tiers } = albumTiers(all);
    const out = finish(id, releases.map((r) => ({ name: r.name, aliases: r.aliases, views: r.score, fits: r.studio })), 0, tiers);
    const check: Check = { kind: "artist-album", artistId: artist.id, artist: artist.name };
    return {
      prompt: { id, text: `Name an album by ${artist.name}`, rule: ALBUM_RULE, check, answers: [...out.answers, ...out.tail.map((name) => ({ name, tier: "white-label" as const }))] },
      tail: [],
      note: `${releases.length} releases · Radio Edit: ${out.radio.join(", ")} · Holy Grail: ${out.grail}`,
    };
  }

  const id = `${pack}-c-songs-${slug(artist.name)}`;
  const list = await artistSongs(artist);
  // A grail has to read as a song: no censored titles, openers or chants.
  const grailable = (s: { name: string; deep: boolean }) => s.deep && !s.name.includes("*") && !/\b(opening|chant|reprise)\b/i.test(s.name);
  const out = finish(id, list.map((s) => ({ name: s.name, views: s.rank, fits: grailable(s) })), SONG_GRAIL_FLOOR);
  const check: Check = { kind: "artist-track", artistId: artist.id, artist: artist.name };
  return {
    prompt: { id, text: `Name a song by ${artist.name}`, rule: SONG_RULE, check, answers: out.answers },
    tail: out.tail,
    note: `${list.length} songs (${out.answers.length} curated) · Radio Edit: ${out.radio.join(", ")} · Holy Grail: ${out.grail}`,
  };
}

const DRY = opt["dry-run"] || !!opt.only || !!opt.select;
const sql = DRY ? null : await openDb();
if (!DRY && !sql) {
  log("Set DATABASE_URL in .env.local, or pass --dry-run.");
  process.exit(1);
}

const SPECS = await specs();
if (opt.select) {
  for (const pack of PACK_IDS) {
    const by = (k: Spec["kind"]) => SPECS[pack].filter((s) => s.kind === k);
    log(`
${pack}`);
    for (const k of ["songs", "albums", "members"] as const) log(`  ${k}: ${by(k).map((s) => ("act" in s ? s.act.name : "")).join(", ")}`);
    log(`  words: ${by("word").map((s) => (s.kind === "word" ? s.word : "")).join(", ")}`);
    log(`  themes: ${by("theme").map((s) => (s.kind === "theme" ? s.theme : "")).join(", ")}`);
  }
  process.exit(0);
}
// A dry run still applies the fixes when it can read them, so the review shows what would be written.
const fixes = await loadFixes(sql ?? (await openDb().catch(() => null)));
const packs = PACK_IDS.filter((p) => !opt.pack || p === opt.pack);
for (const pack of packs) {
  log(`\n${pack}`);
  const prompts: Prompt[] = [];
  const tails = new Map<string, string[]>();
  for (const spec of SPECS[pack]) {
    if (opt.only && !("act" in spec && normalize(spec.act.name) === normalize(opt.only))) continue;
    if (opt.kind && spec.kind !== opt.kind) continue;
    const label = "act" in spec ? `${spec.kind} ${spec.act.name}` : spec.kind === "year" ? `year ${spec.year}` : spec.kind === "theme" ? `theme ${spec.theme}` : `word ${spec.word}`;
    process.stderr.write(`  ${label}… `);
    // One act Deezer can't serve skips its prompt; it doesn't sink the pack.
    const b = await build(pack, spec).catch((e: Error) => (log(`✗ ${e.message}`), null));
    if (!b) continue;
    log(b.note);
    const fixed = applyFixes(b.prompt, fixes);
    for (const f of fixed.unused) log(`  ! fix for "${f.answer}" in ${f.prompt_id} found nothing to change`);
    prompts.push(fixed.prompt);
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
if (sql) {
  // The nightly template generator is gone; whatever it queued retires, outside live deals.
  const hold = [...(await locked(sql))];
  const gone = await sql`update prompts set status = 'retired' where source = 'generated' and status = 'queued' and not (id = any (${hold}::text[])) returning id`;
  if (gone.length) log(`\nRetired ${gone.length} generated prompts`);
}

log(`\nDone. ${deezerStats.network} Deezer requests, ${deezerStats.cached} from cache.`);
