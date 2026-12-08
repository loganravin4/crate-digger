import { HomeShop, type TierExample } from "@/components/HomeShop";
import { PACKS } from "@/data/packs";
import { tierOf } from "@/lib/score";
import { packPoolOrEmpty } from "@/lib/store";
import { TIER_IDS } from "@/lib/tiers";

const EXAMPLE = "general-c-songs-taylor-swift";

/** One real answer per tier from the General pack's Taylor Swift prompt, for the scroll dive. */
async function examples(): Promise<{ prompt: string; rows: TierExample[] }> {
  const prompts = await packPoolOrEmpty("general");
  const prompt = prompts.find((p) => p.id === EXAMPLE) ?? prompts[0];
  if (!prompt) return { prompt: "Name a song by Taylor Swift", rows: [] };
  const rows = TIER_IDS.map((tier) => {
    const a = prompt.answers.find((x) => tierOf(x) === tier);
    return a ? { tier, name: a.name } : null;
  }).filter((r): r is TierExample => r !== null);
  return { prompt: prompt.text, rows };
}

export default async function Home() {
  const ex = await examples();
  return <HomeShop packs={PACKS} examples={ex.rows} examplePrompt={ex.prompt} />;
}
