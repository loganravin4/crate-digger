import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { Game } from "@/components/Game";
import { ShopShut } from "@/components/ShopShut";
import { packMeta, PACKS } from "@/data/packs";
import { ROUNDS } from "@/lib/score";
import { packPoolOrEmpty } from "@/lib/store";

export function generateStaticParams() {
  return PACKS.map((p) => ({ pack: p.id }));
}

export async function generateMetadata({ params }: PageProps<"/play/[pack]/practice">): Promise<Metadata> {
  const { pack } = await params;
  const meta = packMeta(pack);
  if (!meta) return {};
  return {
    title: `${meta.name} practice`,
    description: `Random ${meta.name} prompts, as many rounds as you like. Nothing is saved.`,
    alternates: { canonical: `/play/${pack}/practice` },
    robots: { index: false },
  };
}

// The pack comes from the URL, so it's read behind Suspense; the rest of the page shell stays static.
export default function PracticePage({ params }: PageProps<"/play/[pack]/practice">) {
  return (
    <Suspense fallback={null}>
      <PackGame params={params} />
    </Suspense>
  );
}

async function PackGame({ params }: { params: PageProps<"/play/[pack]/practice">["params"] }) {
  const { pack } = await params;
  const meta = packMeta(pack);
  if (!meta) notFound();
  const pool = await packPoolOrEmpty(pack);
  if (pool.length < ROUNDS) return <ShopShut />;
  return <Game meta={meta} pool={pool} practice />;
}
