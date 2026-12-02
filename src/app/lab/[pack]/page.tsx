import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { getPack, PACKS } from "@/data/packs";
import { LabGame } from "./LabGame";

// Local-only: plays prompts from the generator (scripts/generate) before they go anywhere near players.
export function generateStaticParams() {
  return PACKS.map((p) => ({ pack: p.id }));
}

export const metadata: Metadata = { title: "Generator lab", robots: { index: false, follow: false } };

export default function LabPage({ params }: PageProps<"/lab/[pack]">) {
  if (process.env.NODE_ENV === "production") notFound();
  return (
    <Suspense fallback={null}>
      <Lab params={params} />
    </Suspense>
  );
}

async function Lab({ params }: { params: PageProps<"/lab/[pack]">["params"] }) {
  const { pack } = await params;
  const found = getPack(pack);
  if (!found) notFound();
  return <LabGame meta={found.meta} />;
}
