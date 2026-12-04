import { describe, expect, it } from "vitest";
import { freshDb } from "./db";

// The fake driver has to behave like Neon's for the route tests to mean anything.
describe("test database", () => {
  it("applies the schema and passes arrays and json like the Neon driver", async () => {
    const { sql } = await freshDb();
    const tags = ["a", "b"];
    const [row] = await sql`select ${tags}::text[] as tags, ${JSON.stringify({ x: 1 })}::jsonb as doc, 1::int as n`;
    expect(row).toEqual({ tags: ["a", "b"], doc: { x: 1 }, n: 1 });
    expect(await sql`select count(*)::int as n from guesses`).toEqual([{ n: 0 }]);
  });
});
