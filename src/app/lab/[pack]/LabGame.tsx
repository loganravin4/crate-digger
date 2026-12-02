"use client";

import { useEffect, useState } from "react";
import { Game } from "@/components/Game";
import type { PackMeta } from "@/data/packs";
import type { Prompt } from "@/data/types";

/** Practice mode over public/lab/<pack>.json, which the generator writes and git ignores. */
export function LabGame({ meta }: { meta: PackMeta }) {
  const [pool, setPool] = useState<Prompt[] | null>(null);
  const [missing, setMissing] = useState(false);

  useEffect(() => {
    fetch(`/lab/${meta.id}.json`)
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then((list: Prompt[]) => (list.length ? setPool(list) : setMissing(true)))
      .catch(() => setMissing(true));
  }, [meta.id]);

  if (missing)
    return (
      <main className="mx-auto max-w-xl p-8">
        <p>
          No generated {meta.name} prompts yet. Run <code>node scripts/generate/generate.mjs</code>.
        </p>
      </main>
    );
  return pool ? <Game meta={meta} pool={pool} practice /> : null;
}
