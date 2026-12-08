#!/usr/bin/env node
// Phase 2 language pass: one model call per generated prompt, then strict validation before
// anything it says touches the prompt. The model can reword, flag wrong answers, promote the
// obvious ones, add aliases, choose the Holy Grail from our candidates, and write quips.
// It can't invent answers or change tiers beyond that.
//
//   CRATE_LLM=mock node scripts/generate/polish.mts          dry run, no network
//   node --env-file=.env.local scripts/generate/polish.mts   real run (GEMINI_API_KEY in .env.local)
//   ... --pack hiphop --limit 3 --minutes 45
//
// Reads scripts/generate/out/<pack>.json, writes out/<pack>.polished.json, out/polish-review.md,
// and refreshes public/lab/<pack>.json for the local /lab page.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { complete, providerName, QuotaError, usedFallback } from "./lib/llm.mts";
import { normalize } from "./lib/wiki.mts";
import { gate } from "./tier.mts";
import { PACK_IDS, type GenAnswer, type GenPrompt, type Pack, type TierId } from "./lib/types.mts";

const { values: opt } = parseArgs({ options: { pack: { type: "string" }, limit: { type: "string" }, minutes: { type: "string", default: "45" } } });
// The nightly job has to leave time to publish: past this, unfinished prompts wait for the next night.
const deadline = Date.now() + Number(opt.minutes) * 60_000;
const outDir = path.join(import.meta.dirname, "out");
const cacheDir = path.join(import.meta.dirname, ".cache/llm");
const labDir = path.resolve(import.meta.dirname, "../../public/lab");
fs.mkdirSync(cacheDir, { recursive: true });

const TOP = 60; // answers the model sees in full, with aliases
const CHECK = 140; // answers it checks for ones that don't belong

const SYSTEM = `You edit prompts for Crate Digger, a daily music trivia game. Players type answers to a prompt like "Name a song by Rihanna". Every correct answer scores, and rarer answers score more. Answers come from Deezer's catalog and Billboard charts and are ranked by how familiar they are. Prompts stay mainstream and 2000 onward.

Return JSON only, following the schema. Use American English.

- ok: false if the prompt is unfit to publish: ambiguous, a subject too obscure to be fun, a category that clearly doesn't match the prompt, or anything offensive. Say why in reason. Otherwise true, with reason "".
- text: the prompt in the form "Name a ..." or "Name an ...", at most 60 characters, no final period. Keep the subject's name as given unless it reads awkwardly (drop a leading "the" only where natural).
- rule: a short clarifier of what counts (at most 50 characters), or "".
- wrong: names from the list that are not correct answers to the prompt (not a song, wrong artist, not a rapper, a list or event page). Only names you are sure about, copied exactly.
- promote: up to 4 names ranked below Radio Edit that a casual fan would name first. Copied exactly.
- aliases: for answers in the top section only, up to 3 other ways players commonly type them (stage-name shorthand, a well-known nickname, a title without its parenthetical). Not misspellings; typos are handled separately. Skip answers that need none.
- grail: the most satisfying Holy Grail from the candidates: correct, obscure, but something a real fan could know. Copied exactly.
- quips: one line each for the grail and up to 3 of the top answers, at most 110 characters, in the dry voice of a record-shop clerk. Only facts you are certain are true. No exclamation marks. Leave a name out rather than guess.`;

/** What the schema below asks for. Model output is checked field by field in apply(), never trusted as-is. */
type Reply = {
  ok: boolean;
  reason: string;
  text: string;
  rule: string;
  wrong: string[];
  promote: string[];
  aliases: { name: string; add: string[] }[];
  grail: string;
  quips: { name: string; quip: string }[];
};

const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["ok", "reason", "text", "rule", "wrong", "promote", "aliases", "grail", "quips"],
  properties: {
    ok: { type: "boolean" },
    reason: { type: "string" },
    text: { type: "string" },
    rule: { type: "string" },
    wrong: { type: "array", items: { type: "string" }, maxItems: 25 },
    promote: { type: "array", items: { type: "string" }, maxItems: 4 },
    aliases: {
      type: "array",
      maxItems: 40,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["name", "add"],
        properties: { name: { type: "string" }, add: { type: "array", items: { type: "string" }, maxItems: 3 } },
      },
    },
    grail: { type: "string" },
    quips: {
      type: "array",
      maxItems: 4,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["name", "quip"],
        properties: { name: { type: "string" }, quip: { type: "string" } },
      },
    },
  },
};

function request(p: GenPrompt): string {
  const line = (a: GenAnswer, i: number) => `${i + 1}. ${a.name} [${a.tier}]${a.aliases?.length ? ` (also: ${a.aliases.join(", ")})` : ""}`;
  return [
    `Draft prompt: ${p.text}${p.rule ? ` (rule: ${p.rule})` : ""}`,
    `Template: ${p.template}; subject: ${p.subject}; ${p.answers.length} answers in total.`,
    "",
    `Top ${Math.min(TOP, p.answers.length)} answers, most familiar first:`,
    ...p.answers.slice(0, TOP).map(line),
    "",
    `Next answers (check these for ones that don't belong):`,
    p.answers.slice(TOP, CHECK).map((a) => a.name).join(" · "),
    "",
    `Holy Grail candidates: ${p.grailCandidates.join(" · ")}`,
  ].join("\n");
}

/** A canned reply for CRATE_LLM=mock, shaped to hit every branch of apply(). */
function mockFor(p: GenPrompt): () => Reply {
  return () => ({
    ok: true,
    reason: "",
    text: p.text,
    rule: p.rule ?? "",
    wrong: [p.answers.at(-1)!.name, "Not On The List"],
    promote: [p.answers[10]?.name].filter((n): n is string => !!n),
    aliases: [{ name: p.answers[0].name, add: ["Mock Alias", p.answers[1]?.name ?? ""] }],
    grail: p.grailCandidates.at(-1) ?? "",
    quips: [{ name: p.answers[0].name, quip: "Mock quip, for testing the merge." }],
  });
}

/** Promoted answers get typo help again: tail answers only match exactly. */
const untail = (a: GenAnswer): GenAnswer => {
  delete a.tail;
  return a;
};
const baseTier = (i: number, n: number): TierId => (i >= Math.round(n * 0.8) ? "white-label" : "b-side");

// Catalog and Wikipedia text reaches the model, so model text that looks like a link or handle never publishes.
const LINKISH = /https?:|www\.|@|\b[a-z0-9-]+\.(com|net|org|io|co|ly|gg|xyz|app|dev)\b/i;

/** Applies a validated reply. Returns the new prompt and a list of what changed, for review. */
function apply(p: GenPrompt, r: Partial<Reply>): { prompt: GenPrompt; changes: string[] } {
  const changes: string[] = [];
  const index = new Map(p.answers.map((a, i) => [normalize(a.name), i]));
  const find = (name: string | undefined) => index.get(normalize(name ?? ""));
  let answers: GenAnswer[] = p.answers.map((a) => ({ ...a, aliases: a.aliases ? [...a.aliases] : undefined }));

  if (r.text && /^Name (a|an|any|the|one)\b/i.test(r.text) && r.text.length <= 80 && r.text !== p.text) changes.push(`text: "${p.text}" → "${r.text}"`);
  const text = r.text && /^Name (a|an|any|the|one)\b/i.test(r.text) && r.text.length <= 80 ? r.text.replace(/\.$/, "") : p.text;
  const rule = typeof r.rule === "string" && r.rule.length <= 60 && !LINKISH.test(r.rule) ? r.rule.trim() : p.rule ?? "";

  // Grail: only one of our own candidates.
  const grail = p.grailCandidates.find((c) => normalize(c) === normalize(r.grail ?? ""));
  if (grail) {
    const was = answers.findIndex((a) => a.tier === "holy-grail");
    const now = find(grail);
    if (now !== undefined && now !== was) {
      if (was >= 0) answers[was] = { ...answers[was], tier: baseTier(was, answers.length), ...(baseTier(was, answers.length) === "white-label" ? { tail: true } : {}) };
      answers[now] = untail({ ...answers[now], tier: "holy-grail" });
      changes.push(`grail: ${was >= 0 ? answers[was].name : "none"} → ${grail}`);
    }
  } else if (r.grail) changes.push(`grail ignored (not a candidate): ${r.grail}`);

  for (const name of r.promote ?? []) {
    const i = find(name);
    if (i === undefined || answers[i].tier === "holy-grail" || answers[i].tier === "radio-edit") continue;
    answers[i] = untail({ ...answers[i], tier: "radio-edit" });
    changes.push(`promoted: ${answers[i].name}`);
  }

  // Aliases may not collide with any answer or alias already in the prompt.
  const taken = new Set(answers.flatMap((a) => [a.name, ...(a.aliases ?? [])].map(normalize)));
  for (const { name, add } of r.aliases ?? []) {
    const i = find(name);
    if (i === undefined || i >= TOP) continue;
    for (const alias of add ?? []) {
      const k = normalize(alias);
      if (!k || alias.length > 45 || taken.has(k)) continue;
      taken.add(k);
      answers[i].aliases = [...(answers[i].aliases ?? []), alias.trim()];
      changes.push(`alias: ${answers[i].name} += ${alias.trim()}`);
    }
  }

  for (const { name, quip } of r.quips ?? []) {
    const i = find(name);
    const q = quip?.trim();
    if (i === undefined || !q || q.length > 140 || q.includes("!") || LINKISH.test(q)) continue;
    answers[i].quip = q;
    changes.push(`quip: ${answers[i].name}: ${q}`);
  }

  // Removals last, so indexes above stay valid. A long removal list means the model misread the prompt.
  const drop = new Set((r.wrong ?? []).map(find).filter((i): i is number => i !== undefined && answers[i].tier !== "holy-grail"));
  const fails: string[] = [];
  if (drop.size > answers.length * 0.25) fails.push(`language pass flagged ${drop.size} wrong answers (${[...drop].map((i) => answers[i].name).join(", ")})`);
  else if (drop.size) {
    changes.push(`removed: ${[...drop].map((i) => answers[i].name).join(", ")}`);
    answers = answers.filter((_, i) => !drop.has(i));
  }
  for (const a of answers) if (!a.aliases?.length) delete a.aliases;

  const out: GenPrompt = { ...p, text, ...(rule ? { rule } : { rule: undefined }), answers, polished: true };
  if (!rule) delete out.rule;
  if (!r.ok) fails.push(`language pass: ${r.reason || "unfit"}`);
  out.fails = [...gate(out), ...fails];
  return { prompt: out, changes };
}

const packs = PACK_IDS.filter((p) => !opt.pack || p === opt.pack);
const review = [`# Language pass (${providerName()})`, ""];
let calls = 0;
let stop = "";

/** Saved after every prompt, so a timeout or a used-up quota keeps the work already done. */
function save(pack: Pack, done: GenPrompt[]) {
  fs.writeFileSync(path.join(outDir, `${pack}.polished.json`), JSON.stringify(done, null, 1) + "\n");
  const playable = done.filter((p) => !p.fails.length).map(({ id, text, rule, answers }) => ({ id, text, ...(rule ? { rule } : {}), answers }));
  if (playable.length) {
    fs.mkdirSync(labDir, { recursive: true });
    fs.writeFileSync(path.join(labDir, `${pack}.json`), JSON.stringify(playable) + "\n");
  }
  fs.writeFileSync(path.join(outDir, "polish-review.md"), review.join("\n"));
}

for (const pack of packs) {
  const file = path.join(outDir, `${pack}.json`);
  if (!fs.existsSync(file)) continue;
  const list = JSON.parse(fs.readFileSync(file, "utf8")) as GenPrompt[];
  const todo = list.filter((p) => !p.fails.length).slice(0, opt.limit ? Number(opt.limit) : undefined);
  const done: GenPrompt[] = [];
  review.push(`## ${pack}`, "");
  for (const p of todo) {
    if (!stop && Date.now() > deadline) stop = `out of time (${opt.minutes} minutes)`;
    if (stop) break;
    const user = request(p);
    const key = crypto.createHash("sha1").update(`${providerName()}\n${SYSTEM}\n${user}`).digest("hex");
    const cached = path.join(cacheDir, `${key}.json`);
    let reply: Partial<Reply>;
    // A full line first: CI logs only show finished lines, so a stuck call still says which prompt it was on.
    console.error(`${p.id}…`);
    try {
      if (process.env.CRATE_LLM !== "mock" && fs.existsSync(cached)) reply = JSON.parse(fs.readFileSync(cached, "utf8"));
      else {
        reply = (await complete({ system: SYSTEM, user, schema: SCHEMA, mock: mockFor(p) })) as Partial<Reply>;
        // The lighter model states guesses as facts; its quips don't publish unreviewed.
        if (usedFallback()) reply.quips = [];
        calls++;
        if (process.env.CRATE_LLM !== "mock") fs.writeFileSync(cached, JSON.stringify(reply));
      }
    } catch (e) {
      const message = (e as Error).message;
      console.error(`  ✗ ${message}`);
      if (e instanceof QuotaError) stop = message;
      review.push(`### ✗ ${p.text}`, `Call failed: ${message}`, "");
      continue;
    }
    const { prompt, changes } = apply(p, reply);
    done.push(prompt);
    console.error(`  ${prompt.fails.length ? "✗ " + prompt.fails.join(", ") : "✓"} (${changes.length} changes)`);
    review.push(`### ${prompt.fails.length ? "✗" : "✓"} ${prompt.text}${prompt.rule ? ` — ${prompt.rule}` : ""}`);
    if (prompt.fails.length) review.push(`**Rejected:** ${prompt.fails.join("; ")}`);
    review.push(...changes.map((c) => `- ${c}`), "");
    save(pack, done);
  }
  save(pack, done);
}
if (stop) review.push(`Stopped early: ${stop}. The rest wait for the next run.`);
fs.writeFileSync(path.join(outDir, "polish-review.md"), review.join("\n"));
console.error(`\nDone. ${calls} model calls.${stop ? ` Stopped early: ${stop}.` : ""} See scripts/generate/out/polish-review.md`);
