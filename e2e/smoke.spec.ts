import { expect, test, type Page } from "@playwright/test";
import general from "../src/data/packs/general.json";

const PAGES = ["/", "/play/general", "/play/hiphop", "/play/pop", "/play/general/practice", "/privacy", "/accessibility"];

/**
 * Console errors on the page, minus network failures from /api (there's no database in this build)
 * and three.js reporting that WebGL is off (CI runs without it; the game falls back on its own).
 */
function watchErrors(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error" && !/Failed to load resource|WebGL context could not be created/.test(m.text())) errors.push(m.text());
  });
  return errors;
}

for (const path of PAGES) {
  test(`${path} loads without errors`, async ({ page }) => {
    const errors = watchErrors(page);
    const res = await page.goto(path);
    expect(res?.status()).toBe(200);
    await expect(page.locator("h1").first()).toBeVisible();
    expect(errors).toEqual([]);
  });
}

test("the generator lab isn't served in production", async ({ page }) => {
  expect((await page.goto("/lab/general"))?.status()).toBe(404);
});

test("a daily round: a miss, then a landed answer, logged once", async ({ page }) => {
  const errors = watchErrors(page);
  const logged: unknown[] = [];
  await page.route("**/api/guess", async (route) => {
    logged.push(route.request().postDataJSON());
    await route.fulfill({ json: { ok: true } });
  });

  await page.goto("/play/general");
  await page.getByRole("button", { name: "Drop the needle" }).click();
  const input = page.getByPlaceholder("Dig for something rare…");
  await expect(input).toBeVisible();

  // The cover sets the prompt in capitals with CSS, so compare without case.
  const key = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();
  const text = key(await page.locator("h1, h2").first().innerText());
  const prompt = general.prompts.find((p) => key(p.text) === text);
  expect(prompt, `prompt for "${text}"`).toBeTruthy();

  await input.fill("zzqx not a record");
  await input.press("Enter");
  await expect(page.getByText(/isn.t in this crate/)).toBeVisible();

  await input.fill(prompt!.answers[0].name);
  await input.press("Enter");
  await expect.poll(() => logged.length).toBe(1);
  expect(logged[0]).toMatchObject({ promptId: prompt!.id, matched: prompt!.answers[0].name, misses: ["zzqx not a record"] });
  expect(errors).toEqual([]);
});
