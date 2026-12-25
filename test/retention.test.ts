import { expect, it } from "vitest";
import { purgeOld } from "../scripts/generate/lib/retention.mts";
import { addPrompt, freshDb } from "./db";

it("deletes guesses, reports, and wrong verdicts after 12 months, and keeps confirmed answers", async () => {
  const { sql } = await freshDb();
  await addPrompt(sql, { id: "p" });
  for (const [name, age] of [["old", "13 months"], ["new", "11 months"]]) {
    await sql.query(`insert into guesses (prompt_id, device, day) values ('p', $1, (now() - $2::interval)::date)`, [`device-${name}`, age]);
    await sql.query(`insert into reports (prompt_id, device, created_at) values ('p', $1, now() - $2::interval)`, [`device-${name}`, age]);
    for (const verdict of ["wrong", "correct"])
      await sql.query(`insert into verdicts (prompt_id, guess, verdict, source, created_at) values ('p', $1, $2, 'llm', now() - $3::interval)`, [`${name} ${verdict}`, verdict, age]);
  }

  expect(await purgeOld(sql)).toEqual({ guesses: 1, reports: 1, verdicts: 1 });
  expect((await sql`select guess from verdicts order by guess`).map((r) => r.guess)).toEqual(["new correct", "new wrong", "old correct"]);
});
