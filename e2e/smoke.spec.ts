import { expect, test, type Page } from "@playwright/test";
import fixture from "./prompts.json";

const general = { prompts: fixture.general };

const PAGES = ["/", "/play/general", "/play/hiphop", "/play/pop", "/play/general/practice", "/privacy", "/accessibility"];

/**
 * Console errors on the page, minus network failures from /api (there's no database in this build).
 */
function watchErrors(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text());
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

test("a daily round: a miss, then a landed answer, logged once", async ({ page }) => {
  const errors = watchErrors(page);
  const logged: unknown[] = [];
  await page.route("**/api/guess", async (route) => {
    logged.push(route.request().postDataJSON());
    await route.fulfill({ json: { ok: true } });
  });
  // The back room calls Deezer and a model, which this test doesn't need and can't wait on (the judge
  // has its own tests): a guess off the list is a plain miss here.
  const judged: unknown[] = [];
  await page.route("**/api/judge", async (route) => {
    judged.push(route.request().postDataJSON());
    await route.fulfill({ json: { verdict: "wrong" } });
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
  expect(judged).toEqual([{ promptId: prompt!.id, guess: "zzqx not a record" }]);

  await input.fill(prompt!.answers[0].name);
  await input.press("Enter");
  await expect.poll(() => logged.length).toBe(1);
  expect(logged[0]).toMatchObject({ promptId: prompt!.id, matched: prompt!.answers[0].name, misses: ["zzqx not a record"] });
  expect(errors).toEqual([]);
});

for (const path of ["/privacy", "/accessibility"]) {
  test(`${path} gives a contact address, not a placeholder`, async ({ page }) => {
    await page.goto(path);
    const mail = page.locator('a[href^="mailto:"]').first();
    await expect(mail).toBeVisible();
    expect(await mail.getAttribute("href")).toMatch(/^mailto:[^@\s]+@[^@\s]+\.[a-z]+$/);
    expect(await page.locator("main").innerText()).not.toMatch(/\[[^\]]*\]/);
  });
}
