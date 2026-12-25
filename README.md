# Crate Digger

A daily music trivia game: seven prompts a day, one typed answer each, and the rarer your correct answer, the more it scores. Packs: General, Hip-Hop, Pop.

```bash
npm install
npm run dev      # http://localhost:3000
npm run build && npm run lint
```

- Prompts and answers live in Neon, in the `prompts` table (`db/schema.sql`); the site reads them through `src/lib/store.ts`. `node --env-file=.env.local scripts/generate/deezer.mts` builds and writes them (`--select` to see what it picks, `--kind albums` for one kind, `--dry-run` to review in `scripts/generate/out`). Nothing about them is a typed list: `scripts/generate/lib/select.mts` takes the acts from the Billboard Year-End Hot 100 since 2000 (two hits and 250,000 Deezer fans) and from the Billboard 200 number-one albums (one, and a million fans, for acts radio missed), each act's pack from the genre Deezer files its releases under, title words from what those hits share, and band members (three or more, no duos) from Wikidata; only its `RULES` are set by hand. The answers come from Deezer, ranked by plays. Each prompt's long tail is its `tail` column, served by `/api/tail/[id]`. Register a new pack in `src/data/packs.ts` and map Deezer genres to it in `GENRE_PACK` (`select.mts`).
- Where the data gets an answer wrong (a tier, an alias players type, a member Wikidata misses or a session player it includes), add a hand fix to the `answer_fixes` table with `scripts/generate/fix.mts` (`--list` shows them); every rebuild applies them.
- `.env.local` points at Neon's `dev` branch, so nothing run locally touches the live game; Vercel Production and the GitHub `DATABASE_URL` secret hold production. For work meant for production (hand fixes, `publish.mts --reschedule`, reading real guesses), keep that URL in a file outside the repo and pass it with `--env-file` in place of `.env.local`. `dev` is a snapshot: when its deals run out, run `publish.mts` against it.
- Without a database there are no prompts. The smoke tests stand one in with `PROMPT_FIXTURE=e2e/prompts.json`.
- Each answer has a fixed `tier` (`src/lib/tiers.ts`): Radio Edit 10, Staff Pick 15 (one per prompt), Album Track 30, B-Side 60, White Label 85, Holy Grail 100 (one per prompt).
- The play scene is a three.js crate in `src/components/crate/`; sounds are synthesized in `src/lib/sound.ts`.
- Daily deal: `src/lib/daily.ts` (same seven prompts per pack per local date, no repeats within a cycle). Matching: `src/lib/match.ts`.
- Set `NEXT_PUBLIC_SITE_URL` in production for canonical, sitemap, and OG URLs, and `NEXT_PUBLIC_CONTACT_EMAIL` for the address the privacy and accessibility pages give players (a shared inbox or alias: it is public). Both are read in `src/lib/site.ts`. A Vercel production build stops without the contact address, and `/api/health` reports it missing.

## Answer judge and model keys

Guesses that aren't in a prompt's list go to `POST /api/judge`: a Deezer catalog check by the prompt's `check` (no key needed), then a model shown free Wikipedia and Deezer search results for the guess (`src/lib/judge/evidence.ts`). Accepted answers score Album Track to White Label and are saved in the `verdicts` table (`db/schema.sql`). Each night `scripts/generate/harvest.mts` adds them to their prompts' lists (a Deezer-backed one after one ask, a model's after two), so the next player is matched at once. On Mondays the Refresh packs workflow (`.github/workflows/refresh.yml`) rebuilds the curated packs from that week's Deezer plays (`DEEZER_CACHE_DAYS=6`); run it by hand from the Actions tab. After a rebuild grows the pool, `publish.mts --reschedule` redoes every deal after tomorrow so the new prompts spread through the coming month. Without any model key the judge still runs the catalog check and answers "unsure" otherwise.

Model providers (`src/lib/llm/`), tried in order and skipped when their keys are missing:

| Variable | Purpose |
| --- | --- |
| `GEMINI_API_KEY` | Gemini (Interactions API, Google Search grounding). `GEMINI_MODEL`, `GEMINI_FALLBACK_MODEL` override the models. |
| `OPENROUTER_API_KEY` | OpenRouter. `OPENROUTER_MODEL` takes a comma-separated list tried in order; the default is a pair of free models. |
| `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN` | Cloudflare Workers AI (no web search). `CF_AI_MODEL` overrides `@cf/meta/llama-3.3-70b-instruct-fp8-fast`. |
| `LLM_PROVIDERS` | Order to try, default `gemini,openrouter,workers-ai`. |
| `LLM_ALLOW_UNGROUNDED` | `1` lets grounded requests fall through to Workers AI. |
| `LLM_FREE_ONLY` | On unless set to `0`. See below. |

### Running at $0

Free-only mode is the default, and nothing in it can be billed:

- OpenRouter gets only `:free` models (paid ones in `OPENROUTER_MODEL` are dropped), every request carries a $0 `max_price` so OpenRouter refuses any paid endpoint, and its web search plugin (billed per search) is never sent. Keep the key's credit limit at $0 as a third lock.
- Gemini can't charge a project with no billing account. Don't link one. Its free tier includes some Google Search grounding.
- Workers AI on the free Workers plan stops at its daily allowance instead of charging.
- When a free allowance runs out, the router skips that provider (until UTC midnight for daily limits) and the judge falls back to "unsure", which the game shows as an ordinary miss.

Free models make mistakes without web search, so a model's "yes" is trusted when the free search results back it, and a "no" without real web search is treated as "unsure".

Locally, put them in `.env.local`. On Vercel, add them under Project Settings > Environment Variables (Production and Preview), then redeploy. Never prefix them with `NEXT_PUBLIC_`: they must stay server-side.
