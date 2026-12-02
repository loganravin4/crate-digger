// Turns ranked answers into the game's fixed tiers, and decides whether a prompt is fit to publish.

/** Seeded so a rerun picks the same Holy Grail. */
function seeded(str) {
  let h = 2166136261;
  for (const c of str) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return () => ((h = Math.imul(h ^ (h >>> 15), 2246822507) >>> 0) / 2 ** 32);
}

export const KNOWN_VIEWS = 15000; // 60-day views (~250 a day): a casual fan has likely heard of it

/**
 * answers: [{ name, views, aliases }] sorted by views, most first.
 * Radio Edit is the obvious handful, then bands by rank. One Holy Grail from the bottom quarter.
 * known: the views that make an answer well-known for this template; the grail floor scales with it.
 */
export function assignTiers(id, answers, known = KNOWN_VIEWS) {
  const n = answers.length;
  const radio = Math.max(3, Math.min(8, Math.round(n * 0.06)));
  const staff = radio + Math.max(4, Math.min(14, Math.round(n * 0.1)));
  const album = Math.max(staff, Math.round(n * 0.45));
  const bside = Math.max(album, Math.round(n * 0.8));
  const tiered = answers.map((a, i) => ({
    ...a,
    tier: i < radio ? "radio-edit" : i < staff ? "staff-pick" : i < album ? "album-track" : i < bside ? "b-side" : "white-label",
  }));

  // Grail candidates: bottom quarter, but a real article people do visit, and a name worth typing.
  const floor = Math.floor(n * 0.75);
  const grailFloor = Math.max(50, Math.round(known / 50));
  const pool = tiered.slice(floor).filter((a) => a.fits !== false && a.views >= grailFloor && a.name.length >= 3 && !/^\d+$/.test(a.name));
  const rand = seeded(id);
  const candidates = [];
  for (let i = 0; i < 5 && pool.length; i++) candidates.push(pool.splice(Math.floor(rand() * pool.length), 1)[0]);
  if (candidates[0]) candidates[0].tier = "holy-grail";
  return { answers: tiered, grailCandidates: candidates.map((c) => c.name) };
}

/** Every reason a prompt shouldn't ship. Empty means it passes. */
export function gate(prompt) {
  const fails = [];
  const n = prompt.answers.length;
  if (n < 40) fails.push(`only ${n} answers`);
  const known = prompt.answers.filter((a) => a.views >= (prompt.known ?? KNOWN_VIEWS) && !a.misfit).length;
  if (known < 6) fails.push(`only ${known} well-known answers`);
  if (!prompt.answers.some((a) => a.tier === "holy-grail")) fails.push("no Holy Grail candidate");
  return fails;
}
