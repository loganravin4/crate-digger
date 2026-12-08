#!/usr/bin/env node
// Phase 1 prompt generator: templates over Deezer and Billboard year-end charts (or Wikipedia
// categories ranked by pageviews), tiered, gated.
//
//   node scripts/generate/generate.mts [--per 4] [--pack hiphop] [--template songs-by]
//
// Writes scripts/generate/out/<pack>.json (game Prompt shape plus review fields) and out/review.md.
// Responses are cached in scripts/generate/.cache for two weeks, so reruns are fast.

import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { stats } from "./lib/http.mts";
import { autoAliases, deezerStats } from "./lib/catalog.mts";
import { articleSignals, display, normalize, subjectFacts } from "./lib/wiki.mts";
import { TEMPLATES } from "./templates.mts";
import { assignTiers, gate, KNOWN_VIEWS } from "./tier.mts";
import type { Facts } from "./lib/wiki.mts";
import { PACK_IDS, type GenPrompt, type Pack, type Subject, type Template } from "./lib/types.mts";

const { values: opt } = parseArgs({ options: { per: { type: "string", default: "4" }, pack: { type: "string" }, template: { type: "string" } } });
const PER = Number(opt.per);
const PACKS = PACK_IDS.filter((p) => !opt.pack || p === opt.pack);
const ALIASES_FOR = 60; // only the answers people actually type need alternate spellings
const MAX_ALIASES = 5;

const root = path.resolve(import.meta.dirname, "../..");
const outDir = path.join(import.meta.dirname, "out");
fs.mkdirSync(outDir, { recursive: true });

// Curated prompts already cover these (filled in from the database below); don't generate them again.
const curated = new Set<string>();

const slug = (s: string) => normalize(s).slice(0, 40);
const log = (...a: unknown[]) => console.error(...a);

// With a database, skip subjects already published or already rejected, so each night's run makes new prompts.
const seen = new Set<string>();
if (process.env.DATABASE_URL) {
  const { neon } = await import("@neondatabase/serverless");
  const sql = neon(process.env.DATABASE_URL);
  for (const r of await sql`select id from prompts union select id from rejects`) seen.add(r.id as string);
  for (const r of await sql`select text from prompts where source = 'curated' and status = 'queued'`) curated.add(normalize(r.text as string));
  log(`${seen.size} prompts already published or rejected`);
}
const promptId = (pack: Pack, tpl: Template, subject: Subject) => `${pack}-${tpl.id}-${slug(subject.name)}`;

function seededPick<T>(list: T[], n: number, seed: string): T[] {
  const pool = [...list];
  let h = [...seed].reduce((a, c) => Math.imul(a ^ c.charCodeAt(0), 16777619), 2166136261) >>> 0;
  const out: T[] = [];
  while (out.length < n && pool.length) {
    h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
    out.push(pool.splice(h % pool.length, 1)[0]);
  }
  return out;
}

/** Which packs a subject belongs in. General takes anything widely covered; genre packs need the genre. */
function packsFor(tpl: Template, subject: Subject, facts: Map<string, Facts>): Pack[] {
  if (subject.packs) return subject.packs;
  if (tpl.packs?.length === 1) return tpl.packs;
  const f = facts.get(subject.article ?? subject.name);
  if (!f) return [];
  const out: Pack[] = [];
  if (f.sitelinks >= 60) out.push("general");
  for (const p of ["hiphop", "pop"] as const) if (f.packs.has(p) && f.sitelinks >= 25) out.push(p);
  return out.filter((p) => !tpl.packs || tpl.packs.includes(p));
}

// Hate and slurs never appear in a generated answer list (the reveal shows every answer). The
// language pass is the second check; this one doesn't depend on a model.
const OFFENSIVE = /\bhitler\b|\bnazi|\bnigg|\bfagg?ot|\bkike\b|\bchink\b|\bspic\b|\bretard/i;

const RELEASE =/\b(vol\.?|volume|best of|greatest hits|b-sides|oldies|tour|live|ep|album|mixtape|remix(es)?|collection|anthology|discography|songs)\b/i;
const FILLER = new Set(["lil", "little", "the", "dj", "mc", "young", "big", "mr", "ms", "miss", "of", "and", "a", "da", "tha", "song"]);
const words = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter((w) => w.length >= 3 && !FILLER.has(w));
const bigrams = (s: string) => new Set([...Array(Math.max(0, s.length - 1))].map((_, i) => s.slice(i, i + 2)));
function dice(x: string, y: string): number {
  const a = bigrams(x);
  const b = bigrams(y);
  if (!a.size || !b.size) return 0;
  let n = 0;
  for (const g of a) if (b.has(g)) n++;
  return (2 * n) / (a.size + b.size);
}

/** Whether a redirect is plausibly the same name: a shared real word, or a close spelling of the name or one of its words. */
function sameName(alias: string, name: string): boolean {
  if (RELEASE.test(alias)) return false;
  const aw = words(alias);
  // "Pitbull rapper", "The Best of Mac Dre": the name plus extra words is a qualifier or a release, not a spelling.
  if (normalize(alias).includes(normalize(name)) && alias.split(/\s+/).length > name.split(/\s+/).length) return false;
  const nw = new Set(words(name));
  if (aw.some((w) => nw.has(w))) return true;
  const ak = normalize(alias);
  return [normalize(name), ...nw].some((k) => dice(ak, k) >= 0.5);
}

type Ranked = { name: string; title: string; views: number; score: number; fits: boolean; aliases?: string[] };

/** A catalog template's answers come ranked already: tier them, add obvious spellings, gate. */
async function buildRanked(tpl: Template, subject: Subject, pack: Pack): Promise<GenPrompt> {
  const subjectKey = normalize(subject.name);
  const list = (await tpl.ranked!(subject)).filter((a) => normalize(a.name) && normalize(a.name) !== subjectKey && !OFFENSIVE.test(a.name));
  const id = promptId(pack, tpl, subject);
  const known = tpl.known ?? KNOWN_VIEWS;
  const { answers, grailCandidates } = assignTiers(id, list, known, { grailFloor: tpl.grailFloor });
  const taken = new Set(answers.map((a) => normalize(a.name)));
  const prompt: GenPrompt = {
    id,
    pack,
    template: tpl.id,
    subject: subject.name,
    text: tpl.text(subject, pack),
    known,
    ...(tpl.rule ? { rule: tpl.rule } : {}),
    ...(tpl.check ? { check: tpl.check(subject) } : {}),
    answers: answers.map((a, i) => {
      const aliases = (i < ALIASES_FOR ? autoAliases(a.name) : []).filter((x) => !taken.has(normalize(x)) && taken.add(normalize(x)));
      return {
        name: a.name,
        ...(aliases.length ? { aliases } : {}),
        tier: a.tier,
        ...(a.tier === "white-label" ? { tail: true } : {}),
        views: a.views,
      };
    }),
    grailCandidates,
    fails: [],
  };
  prompt.fails = gate(prompt);
  return prompt;
}

async function build(tpl: Template, subject: Subject, pack: Pack): Promise<GenPrompt> {
  if (tpl.ranked) return buildRanked(tpl, subject, pack);
  if (!tpl.answers) throw new Error(`${tpl.id} has no answers()`);
  let titles = [...new Set(await tpl.answers(subject))];
  if (tpl.genreOnly && pack !== "general") {
    const facts = await subjectFacts(titles);
    titles = titles.filter((t) => facts.get(t)?.packs.has(pack));
  }
  const signals = await articleSignals(titles, { redirects: false });
  const byKey = new Map<string, Ranked>();
  const subjectKey = normalize(subject.name);
  for (const s of signals.values()) {
    const name = display(s.title);
    if (!name) continue;
    const key = normalize(name);
    if (!key || key === subjectKey || OFFENSIVE.test(name)) continue;
    // Wikidata genre tags are generous (Bowie is tagged hip-hop); the short description has to agree.
    if (tpl.genreOnly && pack === "hiphop" && !/\brap|hip.?hop/i.test(s.description ?? "")) continue;
    // A wrestler with one rap album is a valid answer, not a Radio Edit: rank misfits as if far less
    // viewed, and never above a quarter of the well-known bar, however famous (Andy Taylor, 626k views).
    const fits = !tpl.fits || !s.description || tpl.fits.test(s.description);
    const score = fits ? s.views : Math.min(Math.round(s.views / 20), Math.round((tpl.known ?? KNOWN_VIEWS) / 4));
    const prev = byKey.get(key);
    if (!prev || score > prev.score) byKey.set(key, { name, title: s.title, views: s.views, score, fits });
  }
  const ranked = [...byKey.values()].sort((a, b) => b.score - a.score);

  // Redirects to the top answers become aliases, but only ones that look like the same name
  // ("Flo Rider", "2Pac"). Songs and albums folded into an artist's page ("Birthday") don't.
  const top = ranked.slice(0, ALIASES_FOR);
  const redirects = await articleSignals(top.map((a) => a.title));
  for (const a of top) {
    const r = redirects.get(a.title);
    const own = normalize(a.name);
    const seen = new Set([own]);
    a.aliases = (r?.redirects ?? [])
      .map(display)
      .filter((x): x is string => !!x && x.length <= 45 && !x.includes(":") && sameName(x, a.name))
      .filter((x) => {
        const k = normalize(x);
        if (!k || seen.has(k) || byKey.has(k)) return false;
        seen.add(k);
        return true;
      })
      .sort((x, y) => x.length - y.length)
      .slice(0, MAX_ALIASES);
  }

  const id = promptId(pack, tpl, subject);
  const known = tpl.known ?? KNOWN_VIEWS;
  const { answers, grailCandidates } = assignTiers(id, ranked, known);
  const prompt: GenPrompt = {
    id,
    pack,
    template: tpl.id,
    subject: subject.name,
    text: tpl.text(subject, pack),
    known,
    ...(tpl.rule ? { rule: tpl.rule } : {}),
    answers: answers.map((a) => ({
      name: a.name,
      ...(a.aliases?.length ? { aliases: a.aliases } : {}),
      tier: a.tier,
      ...(a.tier === "white-label" ? { tail: true } : {}),
      views: a.views,
      ...(a.fits ? {} : { misfit: true }),
    })),
    grailCandidates,
    fails: [],
  };
  prompt.fails = gate(prompt);
  return prompt;
}

const results = Object.fromEntries(PACKS.map((p) => [p, [] as GenPrompt[]])) as Record<Pack, GenPrompt[]>;
for (const tpl of TEMPLATES) {
  if (opt.template && tpl.id !== opt.template) continue;
  log(`\n${tpl.id}: finding subjects`);
  const subjects = (await tpl.subjects()).filter((s) => s.size >= tpl.minSize && !curated.has(normalize(tpl.text(s, "general"))));
  const needFacts = subjects.filter((s) => !s.packs && !(tpl.packs?.length === 1));
  const facts = needFacts.length ? await subjectFacts(needFacts.map((s) => s.article ?? s.name)) : new Map<string, Facts>();
  log(`  ${subjects.length} subjects with ${tpl.minSize}+ answers`);

  for (const pack of PACKS) {
    const eligible = subjects.filter((s) => packsFor(tpl, s, facts).includes(pack) && !seen.has(promptId(pack, tpl, s)));
    if (!eligible.length) continue;
    // Prefer subjects people know: rank by how many wikis cover them, then sample from the top.
    const known = eligible.sort((a, b) => (facts.get(b.article ?? b.name)?.sitelinks ?? 0) - (facts.get(a.article ?? a.name)?.sitelinks ?? 0)).slice(0, 150);
    log(`  ${pack}: ${eligible.length} eligible`);
    for (const s of seededPick(known, PER, `${pack}:${tpl.id}`)) {
      process.stderr.write(`    ${s.name}…`);
      const p = await build(tpl, s, pack);
      results[pack].push(p);
      log(` ${p.answers.length} answers ${p.fails.length ? "✗ " + p.fails.join(", ") : "✓"}`);
    }
  }
}

// Passing prompts also go to public/lab for the local /lab/<pack> page (gitignored, 404 in production).
const labDir = path.join(root, "public/lab");
fs.mkdirSync(labDir, { recursive: true });
for (const [pack, list] of Object.entries(results)) {
  fs.writeFileSync(path.join(outDir, `${pack}.json`), JSON.stringify(list, null, 1) + "\n");
  const playable = list.filter((p) => !p.fails.length).map(({ id, text, rule, check, answers }) => ({ id, text, ...(rule ? { rule } : {}), ...(check ? { check } : {}), answers }));
  fs.writeFileSync(path.join(labDir, `${pack}.json`), JSON.stringify(playable) + "\n");
}

// A page to read by eye: what a player would see, and why anything was rejected.
const fmt = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n));
const lines = ["# Generated prompts", "", "Numbers are each template's popularity scale: Deezer rank for songs, chart score (101 minus position) for year-end hits.", ""];
for (const [pack, list] of Object.entries(results)) {
  lines.push(`## ${pack} (${list.filter((p) => !p.fails.length).length} pass / ${list.length})`, "");
  for (const p of list) {
    const by = (t: string) => p.answers.filter((a) => a.tier === t);
    const show = (t: string, n: number) => by(t).slice(0, n).map((a) => `${a.name}${a.aliases ? ` _(${a.aliases.join(", ")})_` : ""} ${fmt(a.views)}`).join(" · ");
    lines.push(`### ${p.fails.length ? "✗" : "✓"} ${p.text}${p.rule ? ` — ${p.rule}` : ""}`);
    lines.push(`${p.answers.length} answers · \`${p.id}\`${p.fails.length ? ` · **rejected: ${p.fails.join(", ")}**` : ""}`, "");
    lines.push(`- **Radio Edit:** ${show("radio-edit", 8)}`);
    lines.push(`- **Staff Pick:** ${show("staff-pick", 6)}`);
    lines.push(`- **Album Track:** ${show("album-track", 5)}`);
    lines.push(`- **B-Side:** ${show("b-side", 5)}`);
    lines.push(`- **White Label:** ${show("white-label", 5)}`);
    lines.push(`- **Holy Grail:** ${show("holy-grail", 1)} (other candidates: ${p.grailCandidates.slice(1).join(", ")})`, "");
  }
}
fs.writeFileSync(path.join(outDir, "review.md"), lines.join("\n"));
log(`\nDone. ${stats.network} Wikipedia and ${deezerStats.network} Deezer requests (${stats.cached + deezerStats.cached} cached). See scripts/generate/out/review.md`);
