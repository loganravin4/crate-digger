// What a curated prompt must be before it's written to the database: the game deals and scores
// whatever is there, so a broken prompt is caught here, not by a player.
import type { Prompt } from "../../../src/data/types.ts";
import { normalize } from "../../../src/lib/match.ts";
import { isTier } from "../../../src/lib/tiers.ts";

const CHECKS = ["artist-track", "artist-album", "year-track", "word-track", "theme-track", "open"];

/** Every reason a prompt can't ship. Empty means it can. */
export function problems(p: Prompt): string[] {
  const out: string[] = [];
  if (!/^[a-z0-9-]{1,80}$/.test(p.id)) out.push(`bad id "${p.id}"`);
  if (!p.text.trim()) out.push("no text");
  if (!p.answers.length) out.push("no answers");
  const bad = p.answers.filter((a) => !isTier(a.tier)).map((a) => a.name);
  if (bad.length) out.push(`unknown tier on ${bad.join(", ")}`);
  const grails = p.answers.filter((a) => a.tier === "holy-grail").length;
  if (grails !== 1) out.push(`${grails} Holy Grails`);
  const staff = p.answers.filter((a) => a.tier === "staff-pick").length;
  if (staff > 1) out.push(`${staff} Staff Picks`);
  // Two answers that read the same to the matcher can't both be found.
  const keys = p.answers.map((a) => normalize(a.name));
  const twice = [...new Set(keys.filter((k, i) => keys.indexOf(k) !== i))];
  if (twice.length) out.push(`answers collide: ${twice.join(", ")}`);
  // /api/judge needs to know how to check a guess that isn't on the list.
  if (!p.check || !CHECKS.includes(p.check.kind)) out.push("no check");
  else if ((p.check.kind === "artist-track" || p.check.kind === "artist-album") && !(p.check.artistId > 0)) out.push("check has no artist id");
  else if (p.check.kind === "theme-track" && !p.check.words.length) out.push("theme check has no words");
  return out;
}

/** Problems across a pack's prompts, ids included. */
export function packProblems(prompts: Prompt[]): string[] {
  const ids = prompts.map((p) => p.id);
  const dupes = [...new Set(ids.filter((id, i) => ids.indexOf(id) !== i))];
  return [...(dupes.length ? [`duplicate ids: ${dupes.join(", ")}`] : []), ...prompts.flatMap((p) => problems(p).map((m) => `${p.id}: ${m}`))];
}
