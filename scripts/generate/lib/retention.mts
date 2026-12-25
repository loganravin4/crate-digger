type Sql = (strings: TemplateStringsArray, ...values: unknown[]) => Promise<Record<string, unknown>[]>;

/** Deletes player input past the 12 months stated on /privacy, and counts what went. */
export async function purgeOld(sql: Sql): Promise<{ guesses: number; reports: number; verdicts: number }> {
  // Correct verdicts stay: they're answers, and a rebuild adds them back to the lists from here.
  const [row] = await sql`
    with g as (delete from guesses where day < (now() at time zone 'utc')::date - interval '12 months' returning 1),
         r as (delete from reports where created_at < now() - interval '12 months' returning 1),
         v as (delete from verdicts where verdict = 'wrong' and created_at < now() - interval '12 months' returning 1)
    select (select count(*) from g)::int as guesses, (select count(*) from r)::int as reports, (select count(*) from v)::int as verdicts`;
  return row as { guesses: number; reports: number; verdicts: number };
}
