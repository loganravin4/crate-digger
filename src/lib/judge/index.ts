// Judges a guess that the browser's list didn't match. In order: the list itself (exact or typo),
// the verdict cache, a Deezer catalog check by the prompt's `check`, then a model shown free
// Wikipedia and Deezer results (and web search where a provider offers it for free).
// Answers found this way score Album Track to White Label, never Radio Edit, the Staff Pick or the
// grail. The exception is a self-titled album, always a Radio Edit.

import type { Prompt } from "@/data/types";
import { match, matchExact, selfTitled } from "@/lib/match";
import { tierOf } from "@/lib/score";
import type { TierId } from "@/lib/tiers";
import { cached, recentMiss, rememberMiss, store, type Settled } from "./cache";
import { checkCatalog } from "./catalog";
import { modelCalls } from "./limit";
import { askModel, type ModelVerdict } from "./model";
import { checkFor, loadPrompt } from "./prompts";
import { normalize, plausiblySame } from "./text";
import { clampTier, tierFromFame } from "./tier";

export type JudgeAnswer = { name: string; tier: TierId; aliases?: string[] };
export type JudgeResult = { verdict: "correct" | "wrong" | "unsure" | "busy"; answer?: JudgeAnswer; reason?: string };

export const MAX_GUESS = 80;
/** Total time for one judgment; the browser gives up a little after this. */
const BUDGET_MS = 4000;
const CATALOG_MS = 2500;
/** How long a model may keep working after the round has moved on. */
const MODEL_MS = 20_000;

export class UnknownPrompt extends Error {}

/** Collapses whitespace and caps length, so the same guess lines up across players. */
export const cleanGuess = (raw: string) => raw.normalize("NFKC").replace(/\s+/g, " ").trim().slice(0, MAX_GUESS);

const ORDERS = /\b(ignore|disregard|forget|override)\b.{0,40}\b(instructions?|prompts?|rules?|above|previous|prior|system)\b/i;
const TRIGGERS = new Set(["instruction", "instructions", "prompt", "system", "assistant", "correct", "answer", "json", "mark", "verdict", "true", "ignore", "pretend", "respond", "output"]);

/** Text aimed at the model rather than a title. Caught before any model call, so it costs nothing. */
export function looksLikeInjection(guess: string): boolean {
  if (/[{}<>`\n\r]/.test(guess) || ORDERS.test(guess)) return true;
  const words = new Set(guess.toLowerCase().match(/[a-z]+/g) ?? []);
  return [...words].filter((w) => TRIGGERS.has(w)).length >= 3;
}

/** A model-written reason, made safe to show: no links, one short line. */
const tidy = (reason: string) => reason.replace(/https?:\/\/\S+/g, "").replace(/\s+/g, " ").trim().slice(0, 100);

/**
 * A found answer, or the list's own entry when it turns out to be one under another spelling. Exact
 * only: the catalog and the model name a real song, and "Purple Rain" is not a typo for "Purple Reign".
 */
function answerFor(prompt: Prompt, name: string, tier: TierId, guess: string): JudgeAnswer {
  const listed = matchExact(prompt, name);
  if (listed) return { name: listed.name, tier: tierOf(listed), ...(listed.aliases ? { aliases: listed.aliases } : {}) };
  return { name, tier: selfTitled(prompt.check, name) ? "radio-edit" : clampTier(tier), ...(normalize(guess) !== normalize(name) ? { aliases: [guess] } : {}) };
}

const settle = (s: Settled): JudgeResult => ({ verdict: s.verdict, ...(s.answer ? { answer: s.answer } : {}), ...(s.reason ? { reason: s.reason } : {}) });

const within = <T>(p: Promise<T>, ms: number, fallback: T): Promise<T> =>
  Promise.race([p.catch(() => fallback), new Promise<T>((r) => setTimeout(() => r(fallback), ms))]);

/** Hand slow work to the platform to finish after the response (Next's `after`). */
export type Defer = (task: () => Promise<unknown>) => void;

/** A model's verdict as the game will use it, stored when it's settled. Null means unsure. */
async function decide(prompt: Prompt, guess: string, key: string, model: ModelVerdict): Promise<Settled | null> {
  let s: Settled | null = null;
  if (model.correct) {
    // The model names what the guess refers to; it can fix spelling, not swap in a different answer.
    if (!plausiblySame(guess, model.canonical)) return null;
    // Without web or reference results, only trust a model on things everybody knows.
    if (!model.grounded && !model.evidence && model.fame !== "household" && model.fame !== "known") return null;
    s = { verdict: "correct", answer: answerFor(prompt, model.canonical.trim(), tierFromFame(model.fame), guess), source: "llm" };
  } else {
    // A "no" needs real web search: free reference results can miss a song that exists.
    if (!model.grounded) return null;
    const reason = tidy(model.reason);
    s = { verdict: "wrong", ...(reason ? { reason } : {}), source: "llm" };
  }
  await store(prompt.id, key, guess, s);
  return s;
}

type CatalogMiss = { hint?: string; failed?: boolean };

// Everyone gets the same seven prompts, so the same wrong guess often arrives many times at once
const lookups = new Map<string, Promise<Settled | CatalogMiss>>();
const asking = new Map<string, Promise<Settled | null>>();

/** Joins the work already running for `key`, or starts it. */
function shared<T>(running: Map<string, Promise<T>>, key: string, start: () => Promise<T>): Promise<T> {
  const hit = running.get(key);
  if (hit) return hit;
  const p = start().finally(() => running.delete(key));
  running.set(key, p);
  return p;
}

/** The catalog's verdict, stored, or a miss with what it did see. */
async function lookUp(prompt: Prompt, guess: string, key: string): Promise<Settled | CatalogMiss> {
  const known = recentMiss(prompt.id, key);
  if (known) return known;
  // Prompts without a check (older database ones) get one from their text when it names an artist.
  const found = await within(
    checkFor(prompt).then((check) => checkCatalog(check, guess)),
    CATALOG_MS,
    null,
  );
  // Deezer failed or ran out of time, which says nothing about the guess, so don't remember it
  if (!found) return { failed: true };
  if (found.kind === "miss") {
    rememberMiss(prompt.id, key, found.hint);
    return { hint: found.hint };
  }
  const s: Settled =
    found.kind === "hit"
      ? { verdict: "correct", answer: answerFor(prompt, found.name, found.tier, guess), source: "catalog" }
      : { verdict: "wrong", reason: found.reason, source: "catalog" };
  await store(prompt.id, key, guess, s);
  return s;
}

/**
 * `exact`: the player already turned down the list's closest answer ("Did you mean…?"), so only an
 * exact match counts as the list's, and anything else is checked like a guess off the list.
 */
export async function judge(promptId: string, raw: string, opts: { defer?: Defer; exact?: boolean } = {}): Promise<JudgeResult> {
  const result = await judgeGuess(promptId, raw, opts);
  if (!opts.exact || result.verdict !== "correct") return result;
  // The catalog's own search is forgiving too: "Stonee" finds "Stoney". The player already said it isn't that.
  const prompt = await loadPrompt(promptId);
  const guess = cleanGuess(raw);
  // Spelled exactly like a listed answer, there was nothing to turn down.
  const declined = prompt && !matchExact(prompt, guess) ? match(prompt, guess) : null;
  return declined && result.answer && normalize(result.answer.name) === normalize(declined.name) ? { verdict: "wrong" } : result;
}

async function judgeGuess(promptId: string, raw: string, opts: { defer?: Defer; exact?: boolean }): Promise<JudgeResult> {
  const start = Date.now();
  const guess = cleanGuess(raw);
  const key = normalize(guess);
  const [prompt, prior] = await Promise.all([loadPrompt(promptId), key ? cached(promptId, key) : null]);
  if (!prompt) throw new UnknownPrompt(promptId);
  if (!key) return { verdict: "wrong" };

  const listed = opts.exact ? matchExact(prompt, guess) : match(prompt, guess);
  if (listed) return { verdict: "correct", answer: answerFor(prompt, listed.name, tierOf(listed), guess) };

  // The list may have been re-tiered since the verdict was stored.
  if (prior) return settle(prior.answer ? { ...prior, answer: answerFor(prompt, prior.answer.name, prior.answer.tier, guess) } : prior);

  if (looksLikeInjection(guess)) return { verdict: "wrong", reason: "That doesn’t look like a title." };

  const work = `${prompt.id}\u0000${key}`;
  const found = await shared(lookups, work, () => lookUp(prompt, guess, key));
  if ("verdict" in found) return settle(found);

  // Without the catalog's answer an open question isn't a miss: sending the guess again may settle it
  const open: JudgeResult = { verdict: found.failed ? "busy" : "unsure" };
  if (!asking.has(work) && !modelCalls.take("all")) return open;
  // Free models can take ten seconds or more. The round waits a few; past that the verdict lands
  // after the response, in the cache, so the next player who types it gets an instant answer.
  const pending = shared(asking, work, () => askModel(prompt, guess, found.hint, MODEL_MS).then((m) => (m ? decide(prompt, guess, key, m) : null)));
  const LATE = Symbol("late");
  const live = await within<Settled | null | typeof LATE>(pending, BUDGET_MS - (Date.now() - start), LATE);
  if (live === LATE) {
    opts.defer?.(() => pending.catch(() => null));
    return open;
  }
  return live ? settle(live) : open;
}
